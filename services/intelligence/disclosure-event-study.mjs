/**
 * Run the pre-registered disclosure event study on one period.
 *
 *   node disclosure-event-study.mjs --period design
 *   node disclosure-event-study.mjs --period test --out results.json
 *   node disclosure-event-study.mjs --period unopened --categories buyback
 *
 * The design period prints counts only, never returns: it exists to show the
 * pipeline reads the data it should. The unopened period prints only the
 * categories named on the command line, which must be the ones that passed.
 * See docs/disclosure-event-study-preregistration-2026-09-29.md.
 */
import { writeFile } from 'node:fs/promises';
import { createPool } from './src/db.mjs';
import {
  EVENT_STUDY,
  INDEX_FOR_MARKET,
  measureEvents,
  summarizeCategory,
} from './src/trading/disclosure-event-study.mjs';

const PERIODS = Object.freeze({
  design: { from: '2022-01-01', to: '2023-12-31', years: ['2022', '2023'] },
  test: { from: '2024-01-01', to: '2025-12-31', years: ['2024', '2025'] },
  unopened: { from: '2026-01-01', to: '2026-09-18', years: ['2026'] },
});

const args = process.argv.slice(2);
const value = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};
const out = (line = '') => process.stdout.write(`${line}\n`);
const pct = (x, digits = 2) =>
  x == null || !Number.isFinite(x) ? '—' : `${(x * 100).toFixed(digits)}%`;
const num = (x, digits = 2) =>
  x == null || !Number.isFinite(x) ? '—' : x.toFixed(digits);

const periodName = value('--period');
const period = PERIODS[periodName];
if (!period) throw new Error('--period design|test|unopened');
const named = (value('--categories') ?? '').split(',').filter(Boolean);
if (periodName === 'unopened' && !named.length)
  throw new Error(
    '미개봉 구간은 통과한 범주만 --categories로 지정해 한 번 연다.',
  );

// History for the 20-session liquidity window reaches back before the period;
// nothing after the period end is read at all.
const historyFrom = new Date(Date.parse(period.from) - 60 * 86_400_000)
  .toISOString()
  .slice(0, 10);

const pool = createPool(process.env.DATABASE_URL);
try {
  const disclosures = (
    await pool.query(
      `SELECT rcept_no AS "rceptNo", rcept_dt::text AS "rceptDt", stock_code AS "stockCode",
              corp_name AS "corpName", corp_cls AS "corpCls", report_nm AS "reportNm"
         FROM dart_disclosures
        WHERE rcept_dt BETWEEN $1 AND $2 AND stock_code IS NOT NULL`,
      [period.from, period.to],
    )
  ).rows;
  const barRows = (
    await pool.query(
      `SELECT issue_code, session_date::text AS date, market, open,
              adjusted_open, adjusted_close, trading_value
         FROM krx_daily_bars
        WHERE kind = 'common' AND session_date BETWEEN $1 AND $2
        ORDER BY issue_code, session_date`,
      [historyFrom, period.to],
    )
  ).rows;
  const bars = new Map();
  for (const row of barRows) {
    if (!bars.has(row.issue_code)) bars.set(row.issue_code, []);
    bars.get(row.issue_code).push({
      date: row.date,
      market: row.market,
      open: row.open,
      adjustedOpen: row.adjusted_open,
      adjustedClose: row.adjusted_close,
      tradingValue: row.trading_value,
    });
  }
  // The exchange's own calendar, with the index price on each session or null.
  const calendar = (
    await pool.query(
      `SELECT DISTINCT session_date::text AS date FROM krx_daily_bars
        WHERE session_date BETWEEN $1 AND $2 ORDER BY 1`,
      [historyFrom, period.to],
    )
  ).rows.map((row) => row.date);
  const indexRows = (
    await pool.query(
      `SELECT symbol, session_date::text AS date, open, close FROM market_daily_bars
        WHERE symbol = ANY($1) AND session_date BETWEEN $2 AND $3`,
      [Object.values(INDEX_FOR_MARKET), historyFrom, period.to],
    )
  ).rows;
  const indexBars = new Map(
    Object.values(INDEX_FOR_MARKET).map((symbol) => {
      const byDate = new Map(
        indexRows
          .filter((row) => row.symbol === symbol)
          .map((row) => [row.date, row]),
      );
      return [
        symbol,
        calendar.map((date) => ({
          date,
          open: byDate.get(date)?.open ?? null,
          close: byDate.get(date)?.close ?? null,
        })),
      ];
    }),
  );

  const { events, excluded } = measureEvents(disclosures, {
    bars,
    indexBars,
    periodEnd: period.to,
  });
  out(`${periodName} ${period.from} ~ ${period.to}`);
  out(
    `공시 ${disclosures.length.toLocaleString()}건 · 사건 ${events.length.toLocaleString()}건 · 제외 ${JSON.stringify(excluded)}`,
  );

  const categories = [...EVENT_STUDY.tested, ...EVENT_STUDY.controls].filter(
    (category) => !named.length || named.includes(category),
  );
  if (periodName === 'design') {
    for (const category of categories) {
      const rows = events.filter((event) => event.category === category);
      out(
        `${category.padEnd(15)} 사건 ${String(rows.length).padStart(6)} · 진입 불가 ${rows.filter((event) => event.untradable).length}`,
      );
    }
  } else {
    const summaries = categories.map((category) =>
      summarizeCategory(events, category, { years: period.years }),
    );
    out(
      '범주            진입  불가  5일초과  비용후   t(후)   ' +
        period.years.map((year) => `${year}  `).join('') +
        ' 1일     20일    최대비중 매수 위험',
    );
    for (const s of summaries)
      out(
        [
          `${s.category}${s.control ? '*' : ''}`.padEnd(15),
          String(s.entered).padStart(5),
          String(s.untradable).padStart(5),
          pct(s.gross.mean).padStart(8),
          pct(s.net.mean).padStart(8),
          num(s.net.t).padStart(7),
          ...period.years.map((year) => pct(s.byYear[year]).padStart(7)),
          pct(s.horizons[1].mean).padStart(7),
          pct(s.horizons[20].mean).padStart(7),
          pct(s.topShare, 0).padStart(6),
          s.buyPass ? '  통과' : '  —',
          s.riskPass ? ' 통과' : ' —',
        ].join(' '),
      );
    out('* 대조군. 판정 대상이 아니다.');
    const file = value('--out');
    if (file)
      await writeFile(
        file,
        JSON.stringify(
          { period: periodName, ...period, excluded, summaries },
          null,
          2,
        ),
      );
  }
} finally {
  await pool.end();
}
