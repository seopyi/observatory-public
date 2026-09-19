/**
 * Long-trend index timing, the rule from the moving-average literature: hold
 * the index while it closes above its 200-day average, otherwise hold cash.
 *
 * Timing is deliberately a day late. The signal is read on close i and traded
 * on close i + 1, so it earns the return from close i + 1 onward and never the
 * move that produced it. Each switch pays `costBps`; cash earns nothing.
 *
 * Inputs are completed daily bars, ascending and unique by date. Index levels
 * exclude dividends, for the strategy and for buy-and-hold alike.
 */
function signals(closes, window) {
  const out = Array.from({ length: closes.length }, () => null);
  let sum = 0;
  for (let i = 0; i < closes.length; i += 1) {
    sum += closes[i];
    if (i >= window) sum -= closes[i - window];
    if (i >= window - 1) out[i] = closes[i] > sum / window;
  }
  return out;
}

function drawdown(path) {
  let peak = -Infinity,
    worst = 0;
  for (const value of path) {
    peak = Math.max(peak, value);
    worst = Math.min(worst, value / peak - 1);
  }
  return worst;
}

function summarize(path, dates) {
  const days =
    (Date.parse(`${dates.at(-1)}T00:00:00Z`) -
      Date.parse(`${dates[0]}T00:00:00Z`)) /
    86_400_000;
  const total = path.at(-1) / path[0] - 1;
  const cagr = days > 0 ? (path.at(-1) / path[0]) ** (365.25 / days) - 1 : 0;
  const maxDrawdown = drawdown(path);
  return {
    from: dates[0],
    to: dates.at(-1),
    totalReturn: total,
    cagr,
    maxDrawdown,
    calmar: maxDrawdown < 0 ? cagr / -maxDrawdown : null,
  };
}

export function trendFollowing(
  bars,
  { window = 200, costBps = 10, from, to } = {},
) {
  const closes = bars.map((bar) => bar.close);
  const dates = bars.map((bar) => bar.date);
  const start = dates.findIndex((date) => date >= from);
  let end = dates.length - 1;
  while (end >= 0 && dates[end] > to) end -= 1;
  // The first held day needs a signal two closes earlier.
  if (start < window + 1 || end <= start)
    throw new Error(
      `${from}~${to} 평가에는 시작 전 ${window + 1}개 이상의 일봉이 필요합니다.`,
    );
  const signal = signals(closes, window);
  const cost = costBps / 10_000;
  const strategy = [1],
    hold = [1],
    pathDates = [dates[start - 1]];
  let held = false,
    switches = 0,
    investedDays = 0;
  for (let i = start; i <= end; i += 1) {
    // Decided on close i - 2, traded on close i - 1, held over (i - 1, i].
    const target = signal[i - 2] === true;
    let value = strategy.at(-1);
    if (target !== held) {
      value *= 1 - cost;
      switches += 1;
      held = target;
    }
    const move = closes[i] / closes[i - 1];
    if (held) {
      value *= move;
      investedDays += 1;
    }
    strategy.push(value);
    // Buy-and-hold pays one entry on the same close the strategy could.
    hold.push(hold.at(-1) * move * (i === start ? 1 - cost : 1));
    pathDates.push(dates[i]);
  }
  return {
    strategy: {
      ...summarize(strategy, pathDates),
      switches,
      exposure: investedDays / (end - start + 1),
    },
    buyAndHold: summarize(hold, pathDates),
    sessions: end - start + 1,
  };
}

/**
 * The pre-registered pass rule (docs/strategy-validation-2026-09-20.md, round
 * two). Written down before the first run; do not tune it to a result.
 */
export function judgeTrendRule({ full, fullDoubleCost, halves }) {
  const smallerDrawdown = (run) =>
    run.strategy.maxDrawdown >= 0.6 * run.buyAndHold.maxDrawdown;
  const keepsReturn = (run) => run.strategy.cagr >= run.buyAndHold.cagr - 0.02;
  const checks = [
    {
      label: '최대 낙폭이 보유 대비 40% 이상 작음',
      passed: smallerDrawdown(full),
    },
    {
      label: '연 수익률이 보유보다 2%p 넘게 낮지 않음',
      passed: keepsReturn(full),
    },
    {
      label: '비용 2배에서도 위 두 조건 유지',
      passed: smallerDrawdown(fullDoubleCost) && keepsReturn(fullDoubleCost),
    },
    {
      label: '두 절반 구간 모두 수익÷낙폭(Calmar)이 보유보다 높음',
      passed: halves.every(
        (run) =>
          Number.isFinite(run.strategy.calmar) &&
          Number.isFinite(run.buyAndHold.calmar) &&
          run.strategy.calmar > run.buyAndHold.calmar,
      ),
    },
  ];
  return { checks, passed: checks.every((check) => check.passed) };
}

export const _test = { signals, drawdown };
