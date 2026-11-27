// Frozen hypotheses for small paper trials. These modes are not profit claims.
export const INTRADAY_STRATEGIES = Object.freeze(
  [
    {
      id: 'intraday-vwap-reclaim',
      name: 'VWAP 재돌파',
      mode: 'paper',
      holdingMinutes: 20,
      requiresExactVwap: true,
    },
    {
      id: 'intraday-orb',
      name: '개장 범위 돌파',
      mode: 'paper',
      holdingMinutes: 30,
      requiresExactVwap: false,
    },
    {
      id: 'intraday-ema-pullback',
      name: '추세 눌림목',
      mode: 'paper',
      holdingMinutes: 15,
      requiresExactVwap: false,
    },
    {
      id: 'intraday-range-reversion',
      name: '횡보 반등',
      mode: 'research',
      holdingMinutes: 15,
      requiresExactVwap: false,
    },
    {
      id: 'intraday-panic-rebound',
      name: '급락 후 반등',
      mode: 'research',
      holdingMinutes: 10,
      requiresExactVwap: false,
    },
    {
      id: 'intraday-news-reaction',
      name: '호재 반응',
      mode: 'awaiting-feed',
      holdingMinutes: 15,
      requiresExactVwap: false,
    },
  ].map(Object.freeze),
);
export const intradayStrategy = (id) =>
  INTRADAY_STRATEGIES.find((s) => s.id === id);

function ema(values, period) {
  const result = Array(values.length).fill(null);
  if (values.length < period) return result;
  let value = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  result[period - 1] = value;
  for (let i = period; i < values.length; i++) {
    value += (2 / (period + 1)) * (values[i] - value);
    result[i] = value;
  }
  return result;
}

const validMinuteBar = (b) =>
  [b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite) &&
  b.low > 0 &&
  b.high >= Math.max(b.open, b.close) &&
  b.low <= Math.min(b.open, b.close) &&
  b.volume >= 0;

export function intradayFeatures(bars) {
  if (bars.length < 21) return null;
  const recent = bars.slice(-21);
  if (
    recent.some(
      (b, i) =>
        Date.parse(b.at) !== Date.parse(recent[0].at) + i * 60000 ||
        !validMinuteBar(b),
    )
  )
    return null;
  // EMA carries trend history forward. Re-seeding on every 21-bar window
  // turns EMA20 into a single update from a moving SMA and can reverse the
  // trend classification. Never bridge missing or invalid historical bars.
  let historyStart = bars.length - recent.length;
  while (
    historyStart > 0 &&
    validMinuteBar(bars[historyStart - 1]) &&
    Date.parse(bars[historyStart - 1].at) + 60000 ===
      Date.parse(bars[historyStart].at)
  )
    historyStart--;
  const historyClose = bars.slice(historyStart).map((b) => b.close);
  const close = recent.map((b) => b.close),
    fast = ema(historyClose, 9),
    slow = ema(historyClose, 20);
  const last = recent.at(-1),
    prev = recent.at(-2),
    range = last.high - last.low;
  const mean = close.slice(-20).reduce((s, v) => s + v, 0) / 20;
  const deviation = Math.sqrt(
    close.slice(-20).reduce((s, v) => s + (v - mean) ** 2, 0) / 20,
  );
  const changes = close
    .slice(-15)
    .map((v, i, a) => (i ? v - a[i - 1] : 0))
    .slice(1);
  const gains = changes.reduce((s, v) => s + Math.max(0, v), 0),
    losses = changes.reduce((s, v) => s + Math.max(0, -v), 0);
  const volume = recent.slice(-6, -1).reduce((s, b) => s + b.volume, 0) / 5;
  const tr = recent
    .slice(-14)
    .map((b, i) =>
      Math.max(
        b.high - b.low,
        Math.abs(b.high - recent[i + 6].close),
        Math.abs(b.low - recent[i + 6].close),
      ),
    );
  return {
    fast: fast.at(-1),
    previousFast: fast.at(-2),
    slow: slow.at(-1),
    previousSlow: slow.at(-2),
    atr14: tr.reduce((s, v) => s + v, 0) / 14,
    rsi14:
      losses === 0
        ? gains === 0
          ? 50
          : 100
        : 100 - 100 / (1 + gains / losses),
    mean20: mean,
    deviation20: deviation,
    zScore: deviation > 0 ? (last.close - mean) / deviation : 0,
    rvol: volume > 0 ? last.volume / volume : 0,
    bodyRatio: range > 0 ? Math.abs(last.close - last.open) / range : 0,
    lowerWickRatio:
      range > 0 ? (Math.min(last.open, last.close) - last.low) / range : 0,
    support: Math.min(...recent.slice(-12, -1).map((b) => b.low)),
    resistance: Math.max(...recent.slice(-12, -1).map((b) => b.high)),
    return20Pct: (last.close / recent[0].close - 1) * 100,
    last,
    prev,
  };
}

export function additionalIntradayHypotheses(bars) {
  const f = intradayFeatures(bars);
  if (!f) return [];
  const rows = [],
    rising = f.fast > f.slow && f.slow > f.previousSlow;
  if (
    rising &&
    f.prev.low <= f.previousFast &&
    f.prev.close >= f.previousSlow &&
    f.last.close > f.fast &&
    f.last.close > f.last.open &&
    f.rvol >= 1.2
  )
    rows.push({
      strategyId: 'intraday-ema-pullback',
      score: 70,
      stopPrice: Math.min(f.prev.low, f.last.low) - f.atr14 * 0.15,
      features: f,
    });
  const sideways = Math.abs(f.fast / f.slow - 1) <= 0.003;
  if (
    sideways &&
    f.prev.close < f.mean20 - 1.5 * f.deviation20 &&
    f.last.close > f.prev.close &&
    f.lowerWickRatio >= 0.3
  )
    rows.push({
      strategyId: 'intraday-range-reversion',
      score: 65,
      stopPrice: Math.min(f.prev.low, f.last.low) - f.atr14 * 0.15,
      features: f,
    });
  if (
    f.return20Pct <= -2 &&
    f.last.close > f.last.open &&
    f.last.low >= f.prev.low &&
    f.lowerWickRatio >= 0.35 &&
    f.rvol >= 1.5
  )
    rows.push({
      strategyId: 'intraday-panic-rebound',
      score: 65,
      stopPrice: Math.min(f.prev.low, f.last.low) - f.atr14 * 0.15,
      features: f,
    });
  return rows;
}
