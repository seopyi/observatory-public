/**
 * Pull the exchange's own daily board into `krx_daily_bars`.
 *
 *   node krx-backfill.mjs --from 2022-01-01 --to 2026-09-18
 *   node krx-backfill.mjs --from 2022-01-01 --to 2026-09-18 --limit 50
 *   node krx-backfill.mjs --status --from 2022-01-01 --to 2026-09-18
 *   node krx-backfill.mjs --adjust                   restate prices, once per symbol
 *   node krx-backfill.mjs --gap                      what the other source misses
 *
 * Progress lives in the database, so stopping costs nothing: the next run asks
 * for the sessions still owed rather than the whole range again.
 */
import { createPool, initializeSchema, withTransaction } from './src/db.mjs';
import { loadConfig } from './src/config.mjs';
import { createKrxFetcher } from './src/trading/krx-daily.mjs';
import {
  runKrxBackfill,
  pendingSessions,
  adjustSymbol,
  symbolsNeedingAdjustment,
} from './src/trading/krx-store.mjs';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const out = (line = '') => process.stdout.write(`${line}\n`);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
    out('\n중단 신호를 받았습니다. 진행 중인 날짜까지 저장하고 멈춥니다.');
  });

async function status(pool, from, to) {
  const rows = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(
          `SELECT state, COUNT(*)::int AS n, SUM(row_count)::bigint AS bars
         FROM krx_daily_progress WHERE session_date BETWEEN $1 AND $2
         GROUP BY state ORDER BY n DESC`,
          [from, to],
        )
      ).rows,
  );
  const owed = await pendingSessions(pool, { from, to });
  out(`${from} ~ ${to}`);
  for (const row of rows)
    out(
      `  ${row.state.padEnd(8)} ${String(row.n).padStart(5)}회  일봉 ${Number(row.bars).toLocaleString()}`,
    );
  out(`  남은 요청 ${owed.length}회`);
  const span = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(
          `SELECT COUNT(*)::bigint AS bars, COUNT(DISTINCT symbol)::int AS symbols,
                MIN(session_date)::text AS first, MAX(session_date)::text AS last
         FROM krx_daily_bars`,
        )
      ).rows[0],
  );
  out(
    `  저장됨: 일봉 ${Number(span.bars).toLocaleString()} · 종목 ${span.symbols} · ${span.first ?? '-'} ~ ${span.last ?? '-'}`,
  );
}

/**
 * The number this whole exercise exists to produce: how much of the market the
 * other source never showed the replay.
 */
async function gap(pool) {
  const rows = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(`
        WITH krx AS (
          SELECT symbol, COUNT(*)::int AS days, MIN(session_date) AS first,
                 MAX(session_date) AS last, MAX(name) AS name
          FROM krx_daily_bars WHERE kind = 'common' GROUP BY symbol
        ), yahoo AS (
          SELECT DISTINCT symbol FROM market_daily_bars WHERE currency = 'KRW'
        )
        SELECT
          (SELECT COUNT(*)::int FROM krx) AS krx_symbols,
          (SELECT COUNT(*)::int FROM krx k WHERE NOT EXISTS
             (SELECT 1 FROM yahoo y WHERE y.symbol = k.symbol)) AS missing_symbols,
          (SELECT COALESCE(SUM(days),0)::bigint FROM krx k WHERE NOT EXISTS
             (SELECT 1 FROM yahoo y WHERE y.symbol = k.symbol)) AS missing_days,
          (SELECT COUNT(*)::bigint FROM krx_daily_bars WHERE kind = 'common') AS krx_days
      `)
      ).rows[0],
  );
  out('기존 자료원(야후)이 놓친 부분 — 보통주 기준');
  out(
    `  KRX 보통주 종목 ${rows.krx_symbols} · 일봉 ${Number(rows.krx_days).toLocaleString()}`,
  );
  out(
    `  야후에 아예 없는 종목 ${rows.missing_symbols}개 · 그 종목들의 일봉 ${Number(rows.missing_days).toLocaleString()}개`,
  );
  if (rows.krx_symbols)
    out(
      `  → 과거 재생에서 빠져 있던 종목 비율 ${((rows.missing_symbols / rows.krx_symbols) * 100).toFixed(1)}%`,
    );
  const sample = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(`
        SELECT k.symbol, MAX(k.name) AS name, COUNT(*)::int AS days,
               MAX(k.session_date)::text AS last
        FROM krx_daily_bars k
        WHERE k.kind = 'common' AND NOT EXISTS
          (SELECT 1 FROM market_daily_bars y WHERE y.symbol = k.symbol AND y.currency='KRW')
        GROUP BY k.symbol ORDER BY days DESC LIMIT 12
      `)
      ).rows,
  );
  if (sample.length) {
    out('  빠져 있던 종목 (거래일 많은 순):');
    for (const row of sample)
      out(
        `    ${row.symbol.padEnd(12)} ${String(row.days).padStart(5)}일  ~${row.last}  ${row.name}`,
      );
  }
}

/**
 * Restate every symbol whose stored adjustment is stale. Cheap to repeat: a
 * symbol already current is not touched, so this runs after each collection pass
 * rather than being a separate thing to remember.
 */
async function adjust(pool) {
  const symbols = await symbolsNeedingAdjustment(pool);
  out(`보정이 필요한 종목 ${symbols.length}개`);
  const started = Date.now();
  let done = 0;
  let bars = 0;
  for (const symbol of symbols) {
    if (stopping) break;
    bars += await adjustSymbol(pool, symbol);
    done += 1;
    if (done % 200 === 0)
      out(
        `  [${done}/${symbols.length}] ${((Date.now() - started) / 60000).toFixed(1)}분`,
      );
  }
  out(
    `보정 완료 ${done}종목 · 일봉 ${bars.toLocaleString()} · ${((Date.now() - started) / 60000).toFixed(1)}분`,
  );
}

async function main() {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  try {
    await initializeSchema(pool);
    const from = value('--from', '2022-01-01');
    const to = value('--to', new Date().toISOString().slice(0, 10));
    if (has('--adjust')) return await adjust(pool);
    if (has('--gap')) return await gap(pool);
    if (has('--status')) return await status(pool, from, to);

    const fetchDay = createKrxFetcher({ authKey: process.env.KRX_AUTH_KEY });
    const started = Date.now();
    let seen = 0;
    const totals = await runKrxBackfill(pool, {
      fetchDay,
      from,
      to,
      spacingMs: Number(value('--spacing', 400)),
      limit: Number(value('--limit', Infinity)),
      shouldStop: () => stopping,
      onProgress: (event) => {
        seen += 1;
        if (event.state === 'failed')
          out(
            `  [${seen}] ${event.sessionDate} ${event.market} 실패 · ${event.detail}`,
          );
        else if (event.state === 'rate-limited')
          out(`  [${seen}] 호출 한도 도달 · 중단합니다.`);
        else if (seen % 50 === 0)
          out(
            `  [${seen}] ${event.sessionDate} ${event.market} ${event.rows}종목 · ${((Date.now() - started) / 60000).toFixed(1)}분 경과`,
          );
      },
    });
    out('');
    out(
      `완료 ${totals.done} · 휴장 ${totals.empty} · 실패 ${totals.failed} · ` +
        `일봉 ${totals.bars.toLocaleString()} · ${((Date.now() - started) / 60000).toFixed(1)}분`,
    );
    out('');
    if (!stopping) await adjust(pool);
    out('');
    await status(pool, from, to);
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  process.stderr.write(`${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
});
