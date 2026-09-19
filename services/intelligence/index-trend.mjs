/**
 * Round-two check of the 200-day index trend rule against buy-and-hold.
 *
 *   node index-trend.mjs
 *
 * Fetches each index's full daily history from the public chart endpoint (four
 * requests at most), evaluates the pre-registered windows and prints the
 * verdict. It reads no database and places no orders.
 */
import { createHistoryFetcher } from './src/trading/history-backfill.mjs';
import { trendFollowing, judgeTrendRule } from './src/trading/index-trend.mjs';

// Pre-registered in docs/strategy-validation-2026-09-20.md (round two).
const INDEXES = [
  { symbol: '^GSPC', name: 'S&P 500' },
  { symbol: '^KS11', name: 'KOSPI' },
];
const FULL = { from: '2007-01-02', to: '2026-09-17' };
const HALVES = [
  { from: '2007-01-02', to: '2016-12-30' },
  { from: '2017-01-02', to: '2026-09-17' },
];
const BASE_COST_BPS = 10;

const out = (line = '') => process.stdout.write(`${line}\n`);
const pct = (value) =>
  Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
const num = (value) => (Number.isFinite(value) ? value.toFixed(2) : '—');

function describe(label, run) {
  out(
    `  ${label.padEnd(14)} 전략 연 ${pct(run.strategy.cagr)} · 낙폭 ${pct(run.strategy.maxDrawdown)} · Calmar ${num(run.strategy.calmar)} · 전환 ${run.strategy.switches}회 · 보유 비중 ${pct(run.strategy.exposure)}`,
  );
  out(
    `  ${''.padEnd(14)} 보유 연 ${pct(run.buyAndHold.cagr)} · 낙폭 ${pct(run.buyAndHold.maxDrawdown)} · Calmar ${num(run.buyAndHold.calmar)}`,
  );
}

// A dated window keeps daily bars; `range=max` would return monthly ones.
const fetchHistory = createHistoryFetcher({ since: '2005-01-01' });
let failed = false;
for (const index of INDEXES) {
  const bars = await fetchHistory(index.symbol);
  const gaps = bars
    .slice(1)
    .map(
      (bar, i) =>
        (Date.parse(`${bar.date}T00:00:00Z`) -
          Date.parse(`${bars[i].date}T00:00:00Z`)) /
        86_400_000,
    )
    .sort((a, b) => a - b);
  const medianGap = gaps[Math.floor(gaps.length / 2)];
  out('');
  out(
    `${index.name} (${index.symbol}) · 일봉 ${bars.length.toLocaleString()}개 · ${bars[0]?.date} ~ ${bars.at(-1)?.date} · 날짜 간격 중앙값 ${medianGap}일`,
  );
  if (medianGap > 3) {
    out('  일봉이 아닌 자료가 섞여 판정하지 않습니다.');
    failed = true;
    continue;
  }
  const full = trendFollowing(bars, { ...FULL, costBps: BASE_COST_BPS });
  const fullDoubleCost = trendFollowing(bars, {
    ...FULL,
    costBps: BASE_COST_BPS * 2,
  });
  const halves = HALVES.map((window) =>
    trendFollowing(bars, { ...window, costBps: BASE_COST_BPS }),
  );
  describe(`${FULL.from.slice(0, 4)}~${FULL.to.slice(0, 4)}`, full);
  describe('비용 2배', fullDoubleCost);
  halves.forEach((run, i) =>
    describe(`${HALVES[i].from.slice(0, 4)}~${HALVES[i].to.slice(0, 4)}`, run),
  );
  const verdict = judgeTrendRule({ full, fullDoubleCost, halves });
  for (const check of verdict.checks)
    out(`  ${check.passed ? '합격' : '불합격'}  ${check.label}`);
  out(`  판정: ${verdict.passed ? '잠정 통과' : '탈락'}`);
}
out('');
out('한계');
out('  · 지수 가격에는 배당이 없고, 현금 구간의 이자도 0으로 둡니다.');
out(
  '  · 지수는 직접 매매할 수 없어 ETF로 따라갈 때의 추적 오차·보수를 빼지 않았습니다.',
);
out('  · 종가 판단 뒤 다음 거래일 종가에 매매한다고 가정합니다.');
if (failed) process.exitCode = 1;
