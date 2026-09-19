/**
 * Deep daily-history backfill. Free, local, and safe to interrupt.
 *
 *   node backfill.mjs --enqueue          seed the work list from the live listing
 *   node backfill.mjs                    work the queue until it drains
 *   node backfill.mjs --limit 500        work at most 500 symbols this run
 *   node backfill.mjs --status           coverage report only, no requests
 *   node backfill.mjs --spacing 3000     slow it down further
 *   node backfill.mjs --universe DATE    rebuild that day's candidates, no requests
 *   node backfill.mjs --index-history 2019-01-01   index bars since DATE, max range
 *
 * Run it apart from the collector: both share one provider quota, and a fast
 * backfill would block live quotes for 15 minutes at a time.
 */
import { loadConfig } from './src/config.mjs';
import { createPool, initializeSchema, waitForDatabase } from './src/db.mjs';
import { createUniverseCollector } from './src/trading/universe.mjs';
import { BENCHMARKS } from './src/trading/market-data.mjs';
import {
  enqueueSymbols,
  runBackfill,
  createHistoryFetcher,
  BACKFILL_DEFAULTS,
} from './src/trading/history-backfill.mjs';
import {
  historyCoverage,
  saveDailyBars,
  saveListingStatus,
  listingStatusDates,
} from './src/trading/history-store.mjs';
import { reconstructUniverse } from './src/trading/backtest-universe.mjs';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag, fallback) => {
  const index = args.indexOf(flag);
  if (index < 0 || index + 1 >= args.length) return fallback;
  const parsed = Number(args[index + 1]);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const text = (flag, fallback) => {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const out = (line) => process.stdout.write(`${line}\n`);

const config = loadConfig();
const pool = createPool(config.databaseUrl);
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (stopping) process.exit(130);
    stopping = true;
    out('\n중단 요청. 진행 중인 종목까지 마치고 저장한 뒤 종료합니다.');
  });

async function report() {
  const coverage = await historyCoverage(pool);
  out('');
  out('저장된 일봉');
  if (!coverage.markets.length) out('  (없음)');
  for (const row of coverage.markets)
    out(
      `  ${row.currency}  종목 ${row.symbols.toLocaleString()}  일봉 ${row.bars.toLocaleString()}  ${row.first_date} ~ ${row.last_date}`,
    );
  out('백필 진행');
  if (!coverage.backfill.length) out('  (대기열 없음 · --enqueue 먼저 실행)');
  for (const row of coverage.backfill)
    out(`  ${row.state.padEnd(8)} ${row.count.toLocaleString()}`);
  const listing = await listingStatusDates(pool);
  out(
    `상장 상태 기록  ${listing?.days ? `${listing.days}일 (${listing.first_date} ~ ${listing.last_date})` : '아직 없음 · 오늘부터 누적됩니다'}`,
  );
}

async function showUniverse(sessionDate) {
  const view = await reconstructUniverse(pool, sessionDate);
  out('');
  out(
    `${sessionDate} 재구성 · 일봉 보유 ${view.listedCount.toLocaleString()}종목 · 제외 ${view.excludedCount.toLocaleString()}`,
  );
  if (!view.listedCount) {
    out('  이 날짜의 일봉이 없습니다. 백필이 더 진행돼야 합니다.');
    return;
  }
  out('  후보:');
  for (const row of view.candidates.slice(0, 20))
    out(
      `    ${row.symbol.padEnd(12)} ${row.market} ${String(Math.round(row.price)).padStart(10)} ` +
        `${(row.changePct ?? 0) >= 0 ? '+' : ''}${row.changePct?.toFixed(2)}%  ` +
        `거래대금 ${(row.tradingValue / 1e8).toFixed(1)}억  ${row.selectionReason}`,
    );
  out('  한계:');
  for (const line of view.limitations) out(`    · ${line}`);
}

async function enqueue() {
  out('상장 목록을 수집합니다. 몇 분 걸릴 수 있습니다...');
  const universe = await createUniverseCollector()();
  const rows = universe.rows ?? [];
  if (!rows.length)
    throw new Error('상장 목록이 비어 있어 대기열을 만들 수 없습니다.');
  // Regime classification needs index history too, and an index never appears
  // in a stock listing, so it is queued alongside.
  const queued = await enqueueSymbols(pool, [
    ...rows,
    ...BENCHMARKS.map((index) => ({
      symbol: index.symbol,
      currency: index.currency,
      market: index.market,
      name: index.name,
      sector: '지수',
    })),
  ]);
  // The exclusion flags are point-in-time: no later backfill can recover them.
  const sessionDate = new Date().toISOString().slice(0, 10);
  const stamped = await saveListingStatus(pool, sessionDate, rows);
  out(
    `대기열 ${queued.toLocaleString()}종목 · ${sessionDate} 상장 상태 ${stamped.toLocaleString()}건 기록 (제외 ${universe.excludedCount ?? 0}건)`,
  );
}

/**
 * Index-only deep history. Long trend filters (a 200-day average) need years of
 * index bars before the first replayed session, far more than the stock
 * backfill keeps. Bars before `since` are dropped so a replay without --from
 * does not start decades before any stock bar exists.
 */
async function indexHistory(since) {
  const fetchHistory = createHistoryFetcher({ since });
  for (const index of BENCHMARKS) {
    // Only prepend. Rows already stored are what earlier replays read, so they
    // are never rewritten here.
    const earliest = (
      await pool.query(
        `SELECT min(session_date)::text AS first FROM market_daily_bars WHERE symbol = $1`,
        [index.symbol],
      )
    ).rows[0]?.first;
    const bars = (await fetchHistory(index.symbol)).filter(
      (bar) => bar.date >= since && (!earliest || bar.date < earliest),
    );
    const written = await saveDailyBars(pool, {
      symbol: index.symbol,
      currency: index.currency,
      bars,
    });
    out(
      `  ${index.symbol.padEnd(6)} ${bars[0]?.date ?? '—'} ~ ${bars.at(-1)?.date ?? '—'} · 일봉 ${written.toLocaleString()}`,
    );
    await new Promise((resolve) =>
      setTimeout(resolve, BACKFILL_DEFAULTS.requestSpacingMs),
    );
  }
}

async function work() {
  const spacing = value('--spacing', BACKFILL_DEFAULTS.requestSpacingMs);
  const limit = value('--limit', Infinity);
  const range = text('--range', BACKFILL_DEFAULTS.range);
  let handled = 0;
  out(
    `백필 시작 · 범위 ${range} · 요청 간격 ${spacing}ms · Ctrl+C로 언제든 중단(진행 상황 보존)`,
  );
  const started = Date.now();
  const totals = await runBackfill(pool, {
    fetchHistory: createHistoryFetcher({ range }),
    requestSpacingMs: spacing,
    shouldStop: () => stopping || handled >= limit,
    onProgress: (event) => {
      handled += 1;
      if (event.state === 'rate-limited')
        out(
          `  [제한] ${event.symbol} · ${Math.round(event.waitMs / 60000)}분 대기 (연속 ${event.consecutive})`,
        );
      else if (handled % 25 === 0 || event.state === 'failed')
        out(
          `  [${handled}] ${event.symbol} ${event.state}${event.bars ? ` · 일봉 ${event.bars}` : ''}${event.detail ? ` · ${event.detail}` : ''}`,
        );
    },
  });
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  out(
    `완료 ${totals.done} · 없음 ${totals.missing} · 실패 ${totals.failed} · 저장 일봉 ${totals.bars.toLocaleString()} · ${minutes}분` +
      (totals.stoppedBy ? ` · 중단 사유 ${String(totals.stoppedBy)}` : ''),
  );
  if (totals.stoppedBy === 'rate-limit')
    out(
      '공급자가 연속으로 요청을 제한했습니다. 시간을 두고 --spacing 을 늘려 다시 실행하세요.',
    );
}

try {
  await waitForDatabase(pool);
  await initializeSchema(pool);
  const universeDate = text('--universe', null);
  const indexSince = text('--index-history', null);
  if (universeDate) {
    await showUniverse(universeDate);
  } else if (indexSince) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(indexSince))
      throw new Error('--index-history 는 YYYY-MM-DD 날짜가 필요합니다.');
    await indexHistory(indexSince);
  } else {
    if (has('--enqueue')) await enqueue();
    if (!has('--status') && !has('--enqueue-only')) await work();
    await report();
  }
} catch (error) {
  process.stderr.write(`[backfill] ${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
