/**
 * How often would the strategy have been allowed to trade at all?
 *
 * The main account only enters in TREND_UP, so the regime gate is a hard ceiling
 * on trade frequency no matter how good the stock filters are. This replays the
 * live `classifyRegime` over stored index history and reports the distribution,
 * so the ceiling is a measured number rather than an impression.
 *
 * Reads only the database. No network, no orders.
 */
import { loadConfig } from './src/config.mjs';
import { createPool, waitForDatabase } from './src/db.mjs';
import { marketFeatures, classifyRegime } from './src/trading/features.mjs';
import { readDailyBars } from './src/trading/history-store.mjs';
import { BENCHMARKS } from './src/trading/market-data.mjs';

const out = (line = '') => process.stdout.write(`${line}\n`);
const pct = (part, whole) =>
  whole ? `${((part / whole) * 100).toFixed(1)}%` : '—';

const config = loadConfig();
const pool = createPool(config.databaseUrl);

/** Classify one past session using only bars that closed before it. */
function regimeOn(bars, index, symbol, name) {
  const history = bars.slice(0, index);
  if (history.length < 65) return null;
  const price = bars[index].close;
  const features = marketFeatures(history, price);
  if (!features) return null;
  const at = `${bars[index].date}T00:00:00.000Z`;
  return classifyRegime(
    {
      symbol,
      name,
      price,
      features,
      synthetic: false,
      state: 'closed',
      at,
      receivedAt: at,
      maxAgeSeconds: 1800,
      sessionEnd: at,
    },
    Date.parse(at),
  );
}

try {
  await waitForDatabase(pool);
  out('지수별 시장 상태 분포 (저장된 확정 일봉 재생)');
  out('');
  const perIndex = [];
  for (const index of BENCHMARKS) {
    const bars = await readDailyBars(pool, index.symbol);
    if (bars.length < 130) {
      out(`  ${index.symbol}: 일봉 ${bars.length}개 · 자료 부족`);
      continue;
    }
    const counts = new Map();
    const days = [];
    for (let i = 65; i < bars.length; i += 1) {
      const regime = regimeOn(bars, i, index.symbol, index.name);
      if (!regime) continue;
      counts.set(regime.code, (counts.get(regime.code) ?? 0) + 1);
      days.push({ date: bars[i].date, code: regime.code });
    }
    perIndex.push({ index, days });
    const total = days.length;
    out(
      `  ${index.symbol.padEnd(7)} ${index.name.padEnd(9)} ${bars[65].date} ~ ${bars.at(-1).date} · ${total}거래일`,
    );
    for (const [code, count] of [...counts].sort((a, b) => b[1] - a[1]))
      out(
        `      ${code.padEnd(16)} ${String(count).padStart(5)}일  ${pct(count, total).padStart(6)}${code === 'TREND_UP' ? '   <- 주 계좌 진입 허용' : ''}`,
      );
    out('');
  }

  // The main account needs its own market in TREND_UP; Korea and the US are
  // separate books, so each is measured against its own pair of indexes.
  const marketDays = (symbols) => {
    const sets = perIndex.filter((row) => symbols.includes(row.index.symbol));
    if (sets.length < 1) return null;
    const byDate = new Map();
    for (const set of sets)
      for (const day of set.days) {
        const list = byDate.get(day.date) ?? [];
        list.push(day.code);
        byDate.set(day.date, list);
      }
    const dates = [...byDate.keys()].sort();
    const any = dates.filter((date) =>
      byDate.get(date).includes('TREND_UP'),
    ).length;
    return { total: dates.length, any, dates, byDate };
  };

  // Compare the current binary gate with the obvious relaxation: SIDEWAYS is
  // not a downtrend, it is the absence of a clear one, and it is the single
  // largest bucket. This measures only the opportunity, never whether taking it
  // is profitable; that question belongs to the backtest.
  const gateReport = (label, symbols, allowed) => {
    const stats = marketDays(symbols);
    if (!stats) return;
    const open = stats.dates.filter((date) =>
      stats.byDate.get(date).some((code) => allowed.includes(code)),
    );
    let longestGap = 0;
    let gap = 0;
    for (const date of stats.dates) {
      if (stats.byDate.get(date).some((code) => allowed.includes(code))) gap = 0;
      else {
        gap += 1;
        longestGap = Math.max(longestGap, gap);
      }
    }
    out(
      `  ${label.padEnd(24)} ${String(open.length).padStart(5)}일 / ${stats.total}일 = ${pct(open.length, stats.total).padStart(6)}   최장 공백 ${String(longestGap).padStart(3)}거래일`,
    );
  };
  for (const [market, symbols] of [
    ['한국', ['^KS11', '^KQ11']],
    ['미국', ['^GSPC', '^IXIC']],
  ]) {
    out(`${market} 시장`);
    gateReport('  현재: 상승 추세만', symbols, ['TREND_UP']);
    gateReport('  완화: +방향 혼재', symbols, ['TREND_UP', 'SIDEWAYS']);
    gateReport('  최대: 하락·급락만 제외', symbols, [
      'TREND_UP',
      'SIDEWAYS',
      'HIGH_VOLATILITY',
    ]);
    out('');
  }
  out('');
  out(
    '주의: 이 수치는 시장 조건만 본 것입니다. 개별 종목 조건은 여기서 더 걸러냅니다.',
  );
} catch (error) {
  process.stderr.write(`[regime] ${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
