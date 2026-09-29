/**
 * Run the pre-registered allocation study.
 *
 *   node allocation-backtest.mjs --period evaluation --out result.json
 *   node allocation-backtest.mjs --period evaluation --cash 0
 *   node allocation-backtest.mjs --period holdout --rule A4
 *
 * The holdout runs only the one rule named on the command line, which must be
 * the rule the evaluation chose. See docs/allocation-preregistration-2026-09-29.md.
 */
import { writeFile } from 'node:fs/promises';
import { createPool } from './src/db.mjs';
import {
  ALLOCATION_POLICY,
  RULES,
  buildMarket,
  choose,
  measure,
  simulate,
} from './src/trading/allocation.mjs';

const args = process.argv.slice(2);
const value = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const out = (line = '') => process.stdout.write(`${line}\n`);
const pct = (x, digits = 1) =>
  x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(digits)}%`;
const num = (x) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(2));

const period = value('--period');
const window = ALLOCATION_POLICY[period];
if (!window) throw new Error('--period evaluation|holdout');
const only = value('--rule');
if (period === 'holdout' && !RULES[only])
  throw new Error('미개봉 구간은 평가에서 선택된 규칙 하나만 --rule로 연다.');
const cashRate =
  value('--cash') == null
    ? ALLOCATION_POLICY.cashRate
    : Number(value('--cash'));

const pool = createPool(process.env.DATABASE_URL);
try {
  // Nothing past the window end is read.
  const rows = (
    await pool.query(
      `SELECT symbol, session_date::text AS date, adjusted_close AS "adjustedClose"
         FROM research_daily_prices WHERE session_date <= $1`,
      [window.to],
    )
  ).rows;
  const market = buildMarket(rows);
  const ids = period === 'holdout' ? [only] : Object.keys(RULES);
  const results = {};
  for (const id of ids)
    results[id] = measure(
      simulate(RULES[id], market, {
        from: window.from,
        to: window.to,
        cashRate,
      }),
      { split: window.split },
    );
  out(`${period} ${window.from} ~ ${window.to} · 현금 연 ${pct(cashRate)}`);
  out(
    '규칙  CAGR    변동성  샤프   최대낙폭  CAGR/낙폭  최악의 해      최장회복  전반    후반    현금   회전/년  비용/년',
  );
  for (const [id, r] of Object.entries(results))
    out(
      [
        id.padEnd(4),
        pct(r.cagr).padStart(6),
        pct(r.vol).padStart(7),
        num(r.sharpe).padStart(6),
        pct(r.maxDrawdown).padStart(8),
        num(r.mar).padStart(9),
        `${r.worstYear.year} ${pct(r.worstYear.change)}`.padStart(13),
        `${r.longestRecoveryDays}일`.padStart(8),
        pct(r.halves?.[0]).padStart(6),
        pct(r.halves?.[1]).padStart(6),
        pct(r.cashShare, 0).padStart(6),
        pct(r.turnoverPerYear, 0).padStart(7),
        pct(r.costPerYear, 2).padStart(7),
        `  ${RULES[id].name}`,
      ].join(' '),
    );
  const verdict = period === 'evaluation' ? choose(results) : null;
  if (verdict) {
    for (const candidate of verdict.candidates)
      out(
        `${candidate.id} 자격 ${candidate.eligible ? '있음' : '없음'} ${JSON.stringify(candidate.checks)}`,
      );
    out(
      `선택: ${verdict.chosen}${verdict.fallback ? ' (자격 있는 후보가 없어 60/40 기본값)' : ''} · ${RULES[verdict.chosen].name}`,
    );
  }
  const file = value('--out');
  if (file)
    await writeFile(
      file,
      JSON.stringify(
        { period, ...window, cashRate, results, verdict },
        null,
        2,
      ),
    );
} finally {
  await pool.end();
}
