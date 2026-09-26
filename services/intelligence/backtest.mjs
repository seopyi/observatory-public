/**
 * Replay stored daily history through the live trading engine.
 *
 *   node backtest.mjs --from 2024-01-01 --to 2024-12-31
 *   node backtest.mjs --from 2024-01-01 --to 2024-12-31 --risk 0.25
 *   node backtest.mjs --from 2024-01-01 --to 2024-12-31 --partial 0 --trail-r 0
 *   node backtest.mjs --from 2024-01-01 --to 2024-12-31 --sideways 0.5
 *   node backtest.mjs --strategy swing-position --signals 4 --structure-exit 0
 *   node backtest.mjs --source krx --strategy c3-reversal-1m   거래소 자료, 한국 전용
 *   node backtest.mjs --from 2025-01-02 --to 2026-09-17 --fee 10 --slippage 30
 *   node backtest.mjs --krw-fee 1.5 --usd-fee 10 --sell-tax 15   broker rates
 *
 * Reads only the database; it makes no network requests and places no orders.
 * Every run prints the caveats that apply to its own numbers.
 */
import { loadConfig } from './src/config.mjs';
import { createPool, initializeSchema, waitForDatabase } from './src/db.mjs';
import {
  runBacktest,
  summarizeEquity,
  summarizeTrades,
} from './src/trading/backtest.mjs';
import {
  MARKET_CONFIG,
  OBSERVATION_CONFIG,
  SWING_CONFIG,
} from './src/trading/market-engine.mjs';
import {
  OBSERVATION_STRATEGY,
  SWING_STRATEGY,
} from './src/trading/strategies.mjs';

const args = process.argv.slice(2);
const text = (flag, fallback = null) => {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const number = (flag, fallback) => {
  const raw = text(flag, null);
  const parsed = Number(raw);
  return raw !== null && Number.isFinite(parsed) ? parsed : fallback;
};
const out = (line = '') => process.stdout.write(`${line}\n`);
const pct = (value, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : `${(value * 100).toFixed(digits)}%`;
const num = (value, digits = 2) =>
  Number.isFinite(value) ? value.toFixed(digits) : '—';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stopping = true;
  });

function reportSettings(settings, preset = MARKET_CONFIG) {
  const changed = Object.entries(settings).filter(
    ([key, value]) => preset[key] !== value,
  );
  out(
    changed.length
      ? `설정 변경: ${changed.map(([key, value]) => `${key}=${value}`).join(', ')}`
      : '설정: 기본값',
  );
}

function reportResult(result) {
  const summary = summarizeTrades(result.state, result.ledger);
  const equity = summarizeEquity(result.equityCurve, result.state.accounts);
  out('');
  out(`재생 구간 ${result.from} ~ ${result.to} · ${result.sessions}거래일`);
  out('');
  out('계좌');
  for (const account of Object.values(result.state.accounts)) {
    const last = result.equityCurve.at(-1)?.[account.currency];
    const ret = last ? last / account.initialCash - 1 : 0;
    out(
      `  ${account.currency}  시작 ${account.initialCash.toLocaleString()}  종료 ${Math.round(last ?? account.initialCash).toLocaleString()}  ${ret >= 0 ? '+' : ''}${pct(ret)}  수수료 ${num(account.fees)}`,
    );
  }
  out('');
  out('월별 안정성 · 첫 달과 마지막 달은 부분 구간일 수 있음');
  for (const account of equity)
    out(
      `  ${account.currency}  월평균 ${pct(account.averageMonthlyReturn)} · 중앙값 ${pct(account.medianMonthlyReturn)} · 상승월 ${account.positiveMonths}/${account.months.length} · 최악월 ${pct(account.worstMonthlyReturn)} · 최대낙폭 ${pct(account.maxDrawdown)}`,
    );
  out('');
  if (result.buyAndHold?.length) {
    out('같은 구간의 지수 매수 후 보유 (비용 전)');
    for (const index of result.buyAndHold)
      out(
        `  ${index.symbol.padEnd(8)} ${index.returnPct >= 0 ? '+' : ''}${index.returnPct.toFixed(2)}%`,
      );
    out('  전략이 이 값을 넘지 못하면 지수를 사는 편이 낫습니다.');
    out('');
  }
  out('매매');
  out(
    `  체결 ${result.state.orderCount}건 (전량 집계 ${result.ledger.length}건) · 청산 주문 ${summary.exitCount}건 · 완결 포지션 ${summary.count}개`,
  );
  if (!summary.measuredCount) {
    out('  R 단위로 측정된 매매가 없습니다.');
  } else {
    out(
      `  승률        ${pct(summary.winRate, 1)}  (포지션 ${summary.count}개 중 부분 익절 ${summary.scaledOut}개)`,
    );
    out(`  평균 이익   ${num(summary.averageWinR)} R`);
    out(`  평균 손실   ${num(summary.averageLossR)} R`);
    out(`  평균 손익   ${num(summary.averageR)} R  <- 0보다 커야 우위`);
    out(`  누적        ${num(summary.totalR)} R`);
    out(`  수익 팩터   ${num(summary.profitFactor)}  (이긴 R 합 ÷ 진 R 합)`);
    out(
      `  연도별      ${summary.byYear.map((bucket) => `${bucket.year} ${bucket.positions}개 ${num(bucket.totalR)} R`).join(' · ')}`,
    );
    out(
      '  (모두 포지션 단위·위험예산 기준. 부분 익절과 잔량은 한 포지션입니다.)',
    );
    for (const bucket of summary.byCurrency)
      out(
        `    ${bucket.currency}  포지션 ${bucket.positions}개 · 승 ${bucket.wins}개 · ${num(bucket.totalR)} R · 손익 ${num(bucket.pnl)}`,
      );
    // Descriptive, not a prior: this break-even comes from the same sample.
    const win = summary.averageWinR;
    const loss = Math.abs(summary.averageLossR ?? 0);
    if (win > 0 && loss > 0) {
      const breakEven = loss / (win + loss);
      out(
        `  이 표본의 손익비가 유지된다면 손익분기 승률 ${pct(breakEven, 1)} · 실제 ${pct(summary.winRate, 1)} → ${summary.winRate > breakEven ? '상회' : '미달'}`,
      );
    }
    out(
      summary.totalR > 0
        ? `  결론: 이 구간에서는 위험예산 대비 +${num(summary.totalR)} R`
        : `  결론: 이 구간에서는 위험예산 대비 ${num(summary.totalR)} R · 우위 없음`,
    );
    if (summary.openPositions)
      out(
        `  종료 시점 미청산 ${summary.openPositions}종목은 위 손익에 포함되지 않습니다.`,
      );
    if (summary.openAfterScaleOut)
      out(
        `  부분 익절 후 잔량이 남은 ${summary.openAfterScaleOut}개(실현 ${num(summary.openAfterScaleOutR)} R)는 완결 전이라 통계에서 제외했습니다.`,
      );
  }
  if (summary.byExit?.length) {
    out('');
    out('손익 기여도 — 포지션을 닫은 사유별 (손실이 큰 순서)');
    out('  통화  포지션  승   누적 R   사유');
    for (const bucket of summary.byExit)
      out(
        `  ${bucket.currency}  ${String(bucket.positions).padStart(5)}  ${String(bucket.wins).padStart(2)}  ${num(bucket.totalR).padStart(7)}   ${bucket.reason}`,
      );
  }
  out('');
  out('이 숫자를 읽을 때의 한계');
  for (const line of result.limitations) out(`  · ${line}`);
  if (summary.measuredCount && summary.measuredCount < 200)
    out(
      `  · 표본 ${summary.measuredCount}건은 우위를 판단하기에 부족합니다. 승률 42%를 손익분기와 구분하려면 약 464건이 필요합니다.`,
    );
}

try {
  await waitForDatabase(pool);
  await initializeSchema(pool);
  const strategy = text('--strategy');
  const preset =
    strategy === OBSERVATION_STRATEGY
      ? OBSERVATION_CONFIG
      : strategy === SWING_STRATEGY
        ? SWING_CONFIG
        : MARKET_CONFIG;
  const settings = {
    ...preset,
    riskPerTradePct: number('--risk', preset.riskPerTradePct),
    partialExitPct: number('--partial', preset.partialExitPct),
    trailActivateR: number('--trail-r', preset.trailActivateR),
    atrStopMultiple: number('--stop-atr', preset.atrStopMultiple),
    atrTrailMultiple: number('--trail-atr', preset.atrTrailMultiple),
    rewardRiskMultiple: number('--target-r', preset.rewardRiskMultiple),
    minVolumeRatio: number('--volume', preset.minVolumeRatio),
    maxPositions: number('--positions', preset.maxPositions),
    sidewaysRiskMultiple: number('--sideways', preset.sidewaysRiskMultiple),
    feeBps: number('--fee', preset.feeBps),
    slippageBps: number('--slippage', preset.slippageBps),
  };
  // Research-only switches. Absent flags leave the keys out entirely so the
  // replay runs exactly the rules the live accounts run.
  if (text('--structure-exit') !== null)
    settings.structureExit = number('--structure-exit', 1);
  if (text('--signals') !== null)
    settings.swingMinSignals = number('--signals', 3);
  for (const [flag, key] of [
    ['--krw-fee', 'krwFeeBps'],
    ['--usd-fee', 'usdFeeBps'],
    ['--sell-tax', 'sellTaxBps'],
  ])
    if (text(flag) !== null) settings[key] = number(flag, 0);
  if (text('--fresh-marks') !== null)
    settings.requireFreshMarks = number('--fresh-marks', 1);
  if (text('--trend-only') !== null)
    settings.swingTrendOnly = number('--trend-only', 0);
  if (text('--index-sma200') !== null)
    settings.swingIndexSma200 = number('--index-sma200', 0);
  reportSettings(settings, preset);
  let lastLogged = 0;
  const result = await runBacktest(pool, {
    from: text('--from'),
    to: text('--to'),
    config: settings,
    strategy,
    source: text('--source', 'provider'),
    onSession: (event) => {
      if (stopping) throw new Error('중단 요청으로 재생을 멈췄습니다.');
      if (event.index - lastLogged < 20 && event.index !== event.total - 1)
        return;
      lastLogged = event.index;
      out(
        `  ${event.sessionDate}  [${event.index + 1}/${event.total}] 후보 ${event.candidates} · 체결 ${event.orders} · 보유 ${event.positions}`,
      );
    },
  });
  reportResult(result);
} catch (error) {
  process.stderr.write(`[backtest] ${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
