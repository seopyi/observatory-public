/**
 * Pull the complete OpenDART list for KOSPI and KOSDAQ companies into
 * `dart_disclosures`, month by month.
 *
 *   node dart-backfill.mjs --from 2022-01-01 --to 2026-09-18
 *   node dart-backfill.mjs --status --from 2022-01-01 --to 2026-09-18
 *
 * Needs DART_API_KEY. Progress lives in the database, so stopping costs at most
 * the month in flight.
 */
import { createPool, initializeSchema } from './src/db.mjs';
import {
  pendingWindows,
  runDartBackfill,
} from './src/trading/dart-history.mjs';

const args = process.argv.slice(2);
const value = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const out = (line = '') => process.stdout.write(`${line}\n`);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
    out('\n중단 신호를 받았습니다. 진행 중인 쪽까지 저장하고 멈춥니다.');
  });

const from = value('--from', '2022-01-01');
const to = value('--to', '2026-09-18');
const pool = createPool(process.env.DATABASE_URL);
try {
  await initializeSchema(pool);
  if (args.includes('--status')) {
    const owed = await pendingWindows(pool, { from, to });
    const stored = (
      await pool.query(
        `SELECT COUNT(*)::int AS n, MIN(rcept_dt)::text AS first, MAX(rcept_dt)::text AS last
         FROM dart_disclosures WHERE rcept_dt BETWEEN $1 AND $2`,
        [from, to],
      )
    ).rows[0];
    out(`${from} ~ ${to}: 남은 월·시장 ${owed.length}개`);
    out(
      `저장됨 ${stored.n.toLocaleString()}건 · ${stored.first ?? '-'} ~ ${stored.last ?? '-'}`,
    );
  } else {
    const key = String(process.env.DART_API_KEY ?? '').trim();
    if (!/^[0-9a-f]{40}$/i.test(key)) throw new Error('DART_API_KEY 필요');
    const result = await runDartBackfill(pool, {
      key,
      from,
      to,
      shouldStop: () => stopping,
      log: out,
    });
    out(
      `요청 ${result.requests}회${result.stopped ? ' · 중단' : ''}${result.fatal ? ` · ${result.fatal}` : ''}`,
    );
  }
} finally {
  await pool.end();
}
