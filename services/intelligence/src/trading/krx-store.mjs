import { withTransaction } from '../db.mjs';
import { chunkForBind } from './history-store.mjs';
import { MARKETS, sessionDatesBetween } from './krx-daily.mjs';

/**
 * Writing a session and marking it done happen in one transaction, so a run
 * that dies mid-day is either fully written or not written at all. The next run
 * asks the progress table what is still missing rather than refetching a range.
 */
export async function saveSession(pool, { sessionDate, market, bars }) {
  return withTransaction(pool, async (client) => {
    for (const chunk of chunkForBind(bars, 17)) {
      const values = [];
      const params = [];
      chunk.forEach((bar, i) => {
        const at = i * 17;
        values.push(
          `($${at + 1},$${at + 2},$${at + 3},$${at + 4},$${at + 5},$${at + 6},$${at + 7},$${at + 8},$${at + 9},$${at + 10},$${at + 11},$${at + 12},$${at + 13},$${at + 14},$${at + 15},$${at + 16},$${at + 17})`,
        );
        params.push(
          bar.symbol,
          bar.sessionDate,
          bar.issueCode,
          bar.market,
          bar.name,
          bar.board,
          bar.kind,
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.prevChange,
          bar.changePct,
          bar.volume,
          bar.tradingValue,
          bar.marketCap,
          bar.listedShares,
        );
      });
      await client.query(
        `INSERT INTO krx_daily_bars
           (symbol, session_date, issue_code, market, name, board, kind,
            open, high, low, close, prev_change, change_pct,
            volume, trading_value, market_cap, listed_shares)
         VALUES ${values.join(',')}
         ON CONFLICT (symbol, session_date) DO UPDATE SET
           name = EXCLUDED.name, board = EXCLUDED.board, kind = EXCLUDED.kind,
           open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
           close = EXCLUDED.close, prev_change = EXCLUDED.prev_change,
           change_pct = EXCLUDED.change_pct, volume = EXCLUDED.volume,
           trading_value = EXCLUDED.trading_value, market_cap = EXCLUDED.market_cap,
           listed_shares = EXCLUDED.listed_shares, fetched_at = NOW()`,
        params,
      );
    }
    await client.query(
      `INSERT INTO krx_daily_progress (session_date, market, state, row_count, attempts)
       VALUES ($1,$2,$3,$4,1)
       ON CONFLICT (session_date, market) DO UPDATE SET
         state = EXCLUDED.state, row_count = EXCLUDED.row_count,
         attempts = krx_daily_progress.attempts + 1, detail = NULL, updated_at = NOW()`,
      [sessionDate, market, bars.length ? 'done' : 'empty', bars.length],
    );
    return bars.length;
  });
}

export async function recordFailure(pool, { sessionDate, market, detail }) {
  return withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO krx_daily_progress (session_date, market, state, detail, attempts)
       VALUES ($1,$2,'failed',$3,1)
       ON CONFLICT (session_date, market) DO UPDATE SET
         state = 'failed', detail = EXCLUDED.detail,
         attempts = krx_daily_progress.attempts + 1, updated_at = NOW()`,
      [sessionDate, market, String(detail ?? '').slice(0, 300)],
    );
  });
}

/**
 * The sessions still owed, in order. A day already recorded as done or empty is
 * never asked for again; a failed day returns until it has burned its attempts.
 */
export async function pendingSessions(pool, { from, to, maxAttempts = 3 }) {
  const settled = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(
          `SELECT session_date::text AS session_date, market, state, attempts
         FROM krx_daily_progress WHERE session_date BETWEEN $1 AND $2`,
          [from, to],
        )
      ).rows,
  );
  const done = new Set(
    settled
      .filter(
        (row) =>
          row.state === 'done' ||
          row.state === 'empty' ||
          (row.state === 'failed' && row.attempts >= maxAttempts),
      )
      .map((row) => `${row.session_date}:${row.market}`),
  );
  const out = [];
  for (const sessionDate of sessionDatesBetween(from, to))
    for (const market of Object.keys(MARKETS))
      if (!done.has(`${sessionDate}:${market}`))
        out.push({ sessionDate, market });
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Deliberately slow. The daily cap is ten thousand calls on one key and the
 * live paper engine shares nothing with it, but a burst still reads as abuse;
 * spacing costs an hour and risks nothing.
 */
export async function runKrxBackfill(
  pool,
  {
    fetchDay,
    from,
    to,
    spacingMs = 400,
    limit = Infinity,
    onProgress = () => {},
    shouldStop = () => false,
    wait = sleep,
  },
) {
  const queue = await pendingSessions(pool, { from, to });
  const totals = { done: 0, empty: 0, failed: 0, bars: 0, calls: 0 };
  for (const job of queue.slice(0, limit === Infinity ? undefined : limit)) {
    if (shouldStop()) break;
    totals.calls += 1;
    try {
      const bars = await fetchDay(job.sessionDate, job.market);
      const saved = await saveSession(pool, { ...job, bars });
      totals.bars += saved;
      totals[saved ? 'done' : 'empty'] += 1;
      onProgress({ ...job, rows: saved, state: saved ? 'done' : 'empty' });
    } catch (error) {
      if (error?.rateLimited) {
        onProgress({ ...job, state: 'rate-limited' });
        break;
      }
      totals.failed += 1;
      await recordFailure(pool, { ...job, detail: error?.message });
      onProgress({ ...job, state: 'failed', detail: error?.message });
    }
    await wait(spacingMs);
  }
  return totals;
}
