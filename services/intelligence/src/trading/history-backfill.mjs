import { parseDailyBars } from './market-data.mjs';
import { saveDailyBars, chunkForBind } from './history-store.mjs';

/**
 * One-time deep history fetch, deliberately slow.
 *
 * The live collector and this share a provider that blocks for 15 minutes on a
 * 429, so a fast backfill would starve live quotes. This runs as its own
 * process, spaces every request, and backs off hard when the provider pushes
 * back. Progress lives in the database, so stopping it costs nothing: the next
 * run picks up the symbols still marked pending.
 */

const CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart';
export const BACKFILL_DEFAULTS = Object.freeze({
  range: '5y',
  requestSpacingMs: 1_500,
  rateLimitBackoffMs: 15 * 60_000,
  maxAttempts: 3,
  batchSize: 200,
  maxConsecutiveRateLimits: 5,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dateAt = (ms, timezone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));

/**
 * Exclusions that describe what an instrument *is*, not how it is doing. These
 * never become tradable, so their history is not worth a request. Status-based
 * exclusions are deliberately absent: a name halted today may have traded
 * normally last year, and a backtest must see those bars.
 */
const NEVER_TRADABLE = new Set([
  'ETF 제외',
  '워런트·우선주·유닛·스팩 등 제외',
  '기업인수목적회사 제외',
  '테스트 종목',
  '현재 지원 거래소 밖',
  '종목 코드 매핑 확인 필요',
]);
const NOT_TRADABLE_DETAIL = '매매 대상 아닌 종목 유형';

export const isNeverTradable = (reason) => NEVER_TRADABLE.has(reason);

/**
 * Seed the work list from a listing. Progress already made is never reset: a
 * symbol that has been fetched stays done. Only the structural skip flips, in
 * both directions, so a reclassified symbol is picked up or dropped correctly.
 */
export async function enqueueSymbols(pool, listings) {
  const rows = (listings ?? []).filter((row) => row?.symbol && row?.currency);
  if (!rows.length) return 0;
  let written = 0;
  for (const chunk of chunkForBind(rows, 8)) {
    const values = [];
    const placeholders = chunk.map((row, index) => {
      const base = index * 8;
      const skip = isNeverTradable(row.excludedReason);
      values.push(
        row.symbol,
        row.currency,
        row.market ?? null,
        row.name ?? null,
        row.sector ?? null,
        row.benchmark ?? null,
        skip ? 'skipped' : 'pending',
        skip ? NOT_TRADABLE_DETAIL : null,
      );
      return `(${Array.from({ length: 8 }, (_, i) => `$${base + i + 1}`).join(', ')})`;
    });
    const result = await pool.query(
      `INSERT INTO market_history_backfill
         (symbol, currency, market, name, sector, benchmark, state, detail)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (symbol) DO UPDATE SET
         market = COALESCE(EXCLUDED.market, market_history_backfill.market),
         name = COALESCE(EXCLUDED.name, market_history_backfill.name),
         sector = COALESCE(EXCLUDED.sector, market_history_backfill.sector),
         benchmark = COALESCE(
           EXCLUDED.benchmark, market_history_backfill.benchmark
         ),
         state = CASE
           WHEN EXCLUDED.state = 'skipped'
                AND market_history_backfill.state = 'pending'
             THEN 'skipped'
           WHEN EXCLUDED.state = 'pending'
                AND market_history_backfill.state = 'skipped'
                AND market_history_backfill.detail = '${NOT_TRADABLE_DETAIL}'
             THEN 'pending'
           ELSE market_history_backfill.state
         END,
         detail = CASE
           WHEN EXCLUDED.state = 'skipped'
                AND market_history_backfill.state = 'pending'
             THEN EXCLUDED.detail
           WHEN EXCLUDED.state = 'pending'
                AND market_history_backfill.state = 'skipped'
                AND market_history_backfill.detail = '${NOT_TRADABLE_DETAIL}'
             THEN NULL
           ELSE market_history_backfill.detail
         END`,
      values,
    );
    written += result.rowCount;
  }
  return written;
}

async function claimBatch(pool, { batchSize, maxAttempts }) {
  return (
    await pool.query(
      `SELECT symbol, currency, market FROM market_history_backfill
       WHERE state = 'pending' OR (state = 'failed' AND attempts < $1)
       ORDER BY state DESC, updated_at ASC
       LIMIT $2`,
      [maxAttempts, batchSize],
    )
  ).rows;
}

async function recordOutcome(pool, symbol, outcome) {
  await pool.query(
    `UPDATE market_history_backfill SET
       state = $2,
       bar_count = COALESCE($3, bar_count),
       first_date = COALESCE($4, first_date),
       last_date = COALESCE($5, last_date),
       attempts = attempts + 1,
       detail = $6,
       completed_at = CASE WHEN $2 = 'done' THEN NOW() ELSE completed_at END,
       updated_at = NOW()
     WHERE symbol = $1`,
    [
      symbol,
      outcome.state,
      outcome.barCount ?? null,
      outcome.firstDate ?? null,
      outcome.lastDate ?? null,
      (outcome.detail ?? '').slice(0, 300) || null,
    ],
  );
}

export function createHistoryFetcher({
  fetchImpl = fetch,
  now = Date.now,
  range = BACKFILL_DEFAULTS.range,
  since = null,
} = {}) {
  // `range=max` silently downgrades to monthly bars. A dated window keeps the
  // daily interval, so deep history asks by `since` instead of by range.
  const span = since
    ? `period1=${Math.floor(Date.parse(String(since) + 'T00:00:00Z') / 1000)}&period2=${Math.floor(now() / 1000)}`
    : `range=${range}`;
  return async function fetchHistory(symbol) {
    const url = `${CHART_URL}/${encodeURIComponent(symbol)}?interval=1d&${span}&events=splits&includeAdjustedClose=true`;
    const response = await fetchImpl(url, {
      headers: {
        'User-Agent': 'PersonalWorldObservatory/0.2 (local-paper-research)',
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 429) {
      const error = new Error('공급자 요청 제한');
      error.rateLimited = true;
      throw error;
    }
    if (response.status === 404) {
      const error = new Error('공급자에 없는 종목');
      error.missing = true;
      throw error;
    }
    if (!response.ok)
      throw new Error(`시세 공급자 응답 오류 (${response.status})`);
    const payload = await response.json();
    const result = payload?.chart?.result?.[0];
    const timezone = result?.meta?.exchangeTimezoneName;
    if (!result || !timezone)
      throw new Error('응답에 거래소 시간대가 없어 일봉을 확정할 수 없습니다.');
    // Monthly bars written into the daily table overwrite real sessions, so a
    // coarser answer is refused before anything is saved.
    const granularity = result.meta?.dataGranularity;
    if (granularity && granularity !== '1d')
      throw new Error(`일봉이 아닌 ${granularity} 자료라 저장하지 않습니다.`);
    // An index has no share volume; a stock without volume is not a usable bar.
    const bars = parseDailyBars(result, {
      timezone,
      today: dateAt(now(), timezone),
      requireVolume: !symbol.startsWith('^'),
    });
    if (medianGapDays(bars) > 5)
      throw new Error('날짜 간격이 일봉보다 넓어 저장하지 않습니다.');
    return bars;
  };
}

function medianGapDays(bars) {
  const gaps = bars
    .slice(1)
    .map(
      (bar, i) =>
        (Date.parse(`${bar.date}T00:00:00Z`) -
          Date.parse(`${bars[i].date}T00:00:00Z`)) /
        86_400_000,
    )
    .sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
}

/**
 * Work the queue until it drains or `shouldStop` says otherwise. Returns a
 * summary rather than throwing on a single bad symbol: one delisted ticker must
 * not end a multi-hour run.
 */
export async function runBackfill(
  pool,
  {
    fetchHistory = createHistoryFetcher(),
    onProgress = () => {},
    shouldStop = () => false,
    wait = sleep,
    ...options
  } = {},
) {
  const settings = { ...BACKFILL_DEFAULTS, ...options };
  const totals = {
    done: 0,
    failed: 0,
    missing: 0,
    bars: 0,
    batches: 0,
    stoppedBy: null,
  };
  let consecutiveRateLimits = 0;
  for (;;) {
    if (shouldStop()) {
      totals.stoppedBy = 'signal';
      break;
    }
    const batch = await claimBatch(pool, settings);
    if (!batch.length) break;
    totals.batches += 1;
    for (const row of batch) {
      if (shouldStop()) {
        totals.stoppedBy = 'signal';
        return totals;
      }
      try {
        const bars = await fetchHistory(row.symbol);
        const saved = await saveDailyBars(pool, {
          symbol: row.symbol,
          currency: row.currency,
          bars,
        });
        consecutiveRateLimits = 0;
        totals.done += 1;
        totals.bars += saved;
        await recordOutcome(pool, row.symbol, {
          state: 'done',
          barCount: bars.length,
          firstDate: bars[0]?.date ?? null,
          lastDate: bars.at(-1)?.date ?? null,
          detail: bars.length ? null : '확정 일봉 없음',
        });
        onProgress({ symbol: row.symbol, bars: bars.length, state: 'done' });
      } catch (error) {
        if (error?.rateLimited) {
          // Give the provider room; the live collector shares this quota. The
          // symbol stays pending, so the next run retries it.
          consecutiveRateLimits += 1;
          onProgress({
            symbol: row.symbol,
            state: 'rate-limited',
            waitMs: settings.rateLimitBackoffMs,
            consecutive: consecutiveRateLimits,
          });
          if (consecutiveRateLimits >= settings.maxConsecutiveRateLimits) {
            totals.stoppedBy = 'rate-limit';
            return totals;
          }
          await wait(settings.rateLimitBackoffMs);
          continue;
        }
        const state = error?.missing ? 'skipped' : 'failed';
        totals[error?.missing ? 'missing' : 'failed'] += 1;
        await recordOutcome(pool, row.symbol, {
          state,
          detail: String(error?.message ?? error),
        });
        onProgress({ symbol: row.symbol, state, detail: error?.message });
      }
      await wait(settings.requestSpacingMs);
    }
  }
  return totals;
}
