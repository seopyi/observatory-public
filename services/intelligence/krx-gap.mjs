/**
 * How much of the Korean candidate list the older replay never saw.
 *
 *   node krx-gap.mjs                    every collected session
 *   node krx-gap.mjs --from 2022-01-01 --to 2022-06-30
 *
 * The data-level gap (symbols with no bars at all) says what was absent. This
 * says what it cost: the candidate list is what the engine actually looks at, so
 * a missing name only mattered on the days it would have been ranked into that
 * list. A name that died in 2023 after two years of heavy turnover is a
 * different problem from one nobody would ever have traded.
 */
import { createPool, withTransaction } from './src/db.mjs';
import { loadConfig } from './src/config.mjs';
import {
  reconstructKrxUniverse,
  compareCandidates,
} from './src/trading/krx-universe.mjs';

const args = process.argv.slice(2);
const value = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const out = (line = '') => process.stdout.write(`${line}\n`);

async function main() {
  const pool = createPool(loadConfig().databaseUrl);
  try {
    const bounds = await withTransaction(
      pool,
      async (client) =>
        (
          await client.query(
            `SELECT MIN(session_date)::text AS lo, MAX(session_date)::text AS hi
             FROM krx_daily_bars`,
          )
        ).rows[0],
    );
    const from = value('--from', bounds.lo);
    const to = value('--to', bounds.hi);
    if (!from) throw new Error('수집된 KRX 일봉이 없습니다.');

    // Everything the quote provider holds for Korea, at any date: a symbol it
    // never carried is one the replay could not have traded on any session.
    const known = new Set(
      (
        await withTransaction(
          pool,
          async (client) =>
            (
              await client.query(
                `SELECT DISTINCT symbol FROM market_daily_bars WHERE currency = 'KRW'`,
              )
            ).rows,
        )
      ).map((row) => row.symbol),
    );

    const sessions = (
      await withTransaction(
        pool,
        async (client) =>
          (
            await client.query(
              `SELECT DISTINCT session_date::text AS session_date
               FROM krx_daily_bars WHERE session_date BETWEEN $1 AND $2
               ORDER BY 1`,
              [from, to],
            )
          ).rows,
      )
    ).map((row) => row.session_date);

    let slotsTaken = 0;
    let slotsTotal = 0;
    let sessionsAffected = 0;
    const byName = new Map();
    for (const sessionDate of sessions) {
      const universe = await withTransaction(pool, async (client) =>
        reconstructKrxUniverse(client, sessionDate),
      );
      const result = compareCandidates(universe.candidates, known);
      slotsTotal += result.total;
      slotsTaken += result.missing.length;
      if (result.missing.length) sessionsAffected += 1;
      for (const row of result.missing) {
        const seen = byName.get(row.symbol) ?? { name: row.name, days: 0 };
        seen.days += 1;
        byName.set(row.symbol, seen);
      }
    }

    out(`${from} ~ ${to} · 거래일 ${sessions.length}일`);
    out('');
    out(
      `후보 자리 ${slotsTotal.toLocaleString()}개 중 ` +
        `${slotsTaken.toLocaleString()}개를 기존 자료원에 없는 종목이 차지했습니다 ` +
        `(${slotsTotal ? ((slotsTaken / slotsTotal) * 100).toFixed(1) : 0}%).`,
    );
    out(
      `그런 종목이 하나라도 후보에 든 날: ${sessionsAffected}일 / ${sessions.length}일 ` +
        `(${sessions.length ? ((sessionsAffected / sessions.length) * 100).toFixed(1) : 0}%)`,
    );
    out(`서로 다른 종목 수: ${byName.size}개`);
    out('');
    out('후보에 가장 자주 들었던 누락 종목:');
    for (const [symbol, seen] of [...byName]
      .sort((a, b) => b[1].days - a[1].days)
      .slice(0, 15))
      out(
        `  ${symbol.padEnd(12)} ${String(seen.days).padStart(4)}일  ${seen.name}`,
      );
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  process.stderr.write(`${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
});
