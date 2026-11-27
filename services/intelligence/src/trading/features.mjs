const mean = (values) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const deviation = (values) =>
  Math.sqrt(mean(values.map((v) => (v - mean(values)) ** 2)));
const positive = (value) => Number.isFinite(value) && value > 0;

// Inputs must already be time-filtered, completed daily bars, ascending and unique.
export function marketFeatures(bars, price) {
  if (bars.length < 65 || !positive(price)) return null;
  const adjusted = bars.map((bar) => {
    const factor = bar.adjustedClose / bar.close;
    return {
      ...bar,
      close: bar.adjustedClose,
      high: bar.high * factor,
      low: bar.low * factor,
    };
  });
  const closes = adjusted.map((bar) => bar.close);
  const latest = adjusted.at(-1);
  const sma20 = mean(closes.slice(-20));
  const returns = closes
    .slice(-21)
    .slice(1)
    .map((v, i) => Math.log(v / closes.slice(-21)[i]));
  const trueRanges = adjusted
    .slice(1)
    .map((bar, i) =>
      Math.max(
        bar.high - bar.low,
        Math.abs(bar.high - adjusted[i].close),
        Math.abs(bar.low - adjusted[i].close),
      ),
    );
  let atr14 = trueRanges.slice(0, 14).every(positive)
    ? mean(trueRanges.slice(0, 14))
    : null;
  for (const range of trueRanges.slice(14))
    atr14 = atr14 && Number.isFinite(range) ? (atr14 * 13 + range) / 14 : null;
  const validOhlc = adjusted.every(
    (bar) => positive(bar.high) && positive(bar.low) && bar.high >= bar.low,
  );
  if (!validOhlc) atr14 = null;
  const high = (count) =>
    validOhlc && bars.length >= count
      ? Math.max(...adjusted.slice(-count).map((bar) => bar.high))
      : null;
  const low = (count) =>
    validOhlc && bars.length >= count
      ? Math.min(...adjusted.slice(-count).map((bar) => bar.low))
      : null;
  const sigma = deviation(closes.slice(-20));
  return {
    asOf: bars.at(-1).date,
    sma20,
    sma60: mean(closes.slice(-60)),
    // The long trend line needs its full window; a short history is unknown,
    // not a trend.
    sma200: closes.length >= 200 ? mean(closes.slice(-200)) : null,
    previousSma200: closes.length >= 201 ? mean(closes.slice(-201, -1)) : null,
    previousClose: closes.at(-2),
    priorSma20: mean(closes.slice(-25, -5)),
    atr14,
    atrPct: atr14 ? (atr14 / price) * 100 : null,
    return5: (latest.close / closes.at(-6) - 1) * 100,
    return20: (latest.close / closes.at(-21) - 1) * 100,
    return60: (latest.close / closes.at(-61) - 1) * 100,
    dayChangePct: (price / latest.close - 1) * 100,
    high20: high(20),
    high60: high(60),
    high252: high(252),
    distanceHigh252Pct: high(252) ? (price / high(252) - 1) * 100 : null,
    realizedVol20: deviation(returns) * Math.sqrt(252) * 100,
    zScore20: sigma > 0 ? (price - sma20) / sigma : null,
    averageTradingValue20: mean(
      bars
        .slice(-20)
        .map((bar) =>
          Number.isFinite(bar.tradingValue)
            ? bar.tradingValue
            : bar.close * bar.volume,
        ),
    ),
    extensionAtr: atr14 ? (price - sma20) / atr14 : null,
    // Twelve months of return with the most recent month cut out. The gap is
    // the point of the measure, not an oversight: the last month runs the other
    // way, so leaving it in mixes a reversal into a momentum signal. Standard
    // since Jegadeesh & Titman (1993); the engine has only ever had 20- and
    // 60-day returns, which are neither one horizon nor the other.
    momentum12m1:
      closes.length >= 252
        ? (closes.at(-22) / closes.at(-252) - 1) * 100
        : null,
    // Where the price sits inside its own yearly range. Already computed as
    // distanceHigh252Pct for display; this is the same quantity as a 0-1
    // position so it can be ranked directly (George & Hwang 2004).
    high252Position:
      closes.length >= 252 && high(252) > 0 && high(252) > low(252)
        ? (price - low(252)) / (high(252) - low(252))
        : null,
    low252: closes.length >= 252 ? low(252) : null,
    // One month of return, for the short-horizon reversal that runs against
    // momentum (Jegadeesh 1990, Lehmann 1990).
    reversal1m: (latest.close / closes.at(-22) - 1) * 100,
    // Sixty sessions of realised volatility, annualised. realizedVol20 already
    // exists on a twenty-session window; the low-volatility literature works at
    // a longer one (Haugen & Baker 1991).
    realizedVol60:
      closes.length >= 61
        ? deviation(
            closes
              .slice(-61)
              .slice(1)
              .map((v, i) => Math.log(v / closes.slice(-61)[i])),
          ) *
          Math.sqrt(252) *
          100
        : null,
  };
}

export function classifyRegime(benchmark, now = Date.now()) {
  const f = benchmark?.features;
  const valid =
    f &&
    benchmark.synthetic === false &&
    ['ready', 'closed'].includes(benchmark.state) &&
    Date.parse(benchmark.at) <= now &&
    Date.parse(benchmark.receivedAt) <= now &&
    now - Date.parse(benchmark.receivedAt) <= 120_000 &&
    (benchmark.state === 'closed' ||
      (now - Date.parse(benchmark.at) <= benchmark.maxAgeSeconds * 1000 &&
        now < Date.parse(benchmark.sessionEnd)));
  if (!valid)
    return {
      code: 'UNAVAILABLE',
      label: '시장 자료 확인 필요',
      allowsEntry: false,
      benchmark: benchmark?.name ?? '미연결',
    };
  const code =
    f.dayChangePct <= -3
      ? 'PANIC'
      : f.realizedVol20 > 35
        ? 'HIGH_VOLATILITY'
        : benchmark.price > f.sma20 && f.sma20 > f.sma60 && f.return20 > 0
          ? 'TREND_UP'
          : benchmark.price < f.sma20 && f.sma20 < f.sma60
            ? 'TREND_DOWN'
            : 'SIDEWAYS';
  const labels = {
    PANIC: '급락 · 진입 제한',
    HIGH_VOLATILITY: '고변동 · 진입 제한',
    TREND_UP: '상승 추세',
    TREND_DOWN: '하락 추세',
    SIDEWAYS: '방향 혼재',
  };
  return {
    code,
    label: labels[code],
    allowsEntry: code === 'TREND_UP' && benchmark.state === 'ready',
    benchmark: benchmark.name,
    symbol: benchmark.symbol,
    at: benchmark.at,
    receivedAt: benchmark.receivedAt,
    sourceUrl: benchmark.sourceUrl,
    return20: f.return20,
    dayChangePct: f.dayChangePct,
    volatility: f.realizedVol20,
    sma20: f.sma20,
    sma60: f.sma60,
  };
}

/**
 * Per-currency trading value that counts as a large, liquid name. Costs sit at
 * the configured baseline here and scale up as a name gets thinner. The floor
 * is the universe's own liquidity minimum, so the range spans exactly the names
 * the engine is allowed to touch.
 */
const LIQUIDITY_REFERENCE = Object.freeze({
  KRW: { floor: 1e9, liquid: 1e11 },
  USD: { floor: 1e7, liquid: 1e9 },
});
const CALM_ATR_PCT = 3;
const WILD_ATR_PCT = 10;

const between = (value, low, high) =>
  Math.min(1, Math.max(0, (value - low) / (high - low)));

/**
 * One flat slippage number cannot describe both a mega-cap swing and a thin
 * runaway small cap. The configured slippageBps stays the baseline for a large,
 * calm name; thinness and volatility each scale it up, and the worse of the two
 * wins rather than compounding. Fees are a broker rate, so they never scale.
 */
export function costModel(instrument, config) {
  const baseline = config.slippageBps,
    ceiling = config.slippageIlliquidMultiple ?? 1,
    reference = LIQUIDITY_REFERENCE[instrument.currency],
    tradingValue = instrument.features?.averageTradingValue20,
    atrPct = instrument.features?.atrPct;
  // Without the inputs, assume the expensive end rather than the cheap one.
  const liquidityFactor =
    reference && Number.isFinite(tradingValue) && tradingValue > 0
      ? 1 +
        (ceiling - 1) *
          (1 -
            between(
              Math.log(tradingValue),
              Math.log(reference.floor),
              Math.log(reference.liquid),
            ))
      : ceiling;
  const volatilityFactor = Number.isFinite(atrPct)
    ? 1 + (ceiling - 1) * between(atrPct, CALM_ATR_PCT, WILD_ATR_PCT)
    : ceiling;
  const clamp = (value) => Math.min(ceiling, Math.max(1, value));
  const liquidity = clamp(liquidityFactor),
    volatility = clamp(volatilityFactor),
    worst = Math.max(liquidity, volatility);
  // Brokers charge by market, and a Korean sale also pays transaction tax. A
  // config without the per-market keys keeps the single flat rate.
  const feeBps =
    instrument.currency === 'KRW'
      ? (config.krwFeeBps ?? config.feeBps)
      : (config.usdFeeBps ?? config.feeBps);
  const sellTaxBps =
    instrument.currency === 'KRW' ? (config.sellTaxBps ?? 0) : 0;
  return {
    feeBps,
    sellTaxBps,
    roundTripCostBps: feeBps * 2 + sellTaxBps,
    baselineSlippageBps: baseline,
    slippageBps: baseline * worst,
    multiple: worst,
    liquidityFactor: liquidity,
    volatilityFactor: volatility,
    averageTradingValue20: Number.isFinite(tradingValue) ? tradingValue : null,
    atrPct: Number.isFinite(atrPct) ? atrPct : null,
    basis: volatility > liquidity ? 'volatility' : 'liquidity',
  };
}

/**
 * Pearson correlation of daily log returns over the dates the two names share.
 * Sector codes miss pairs that move together anyway, so exposure limits need a
 * measured relationship rather than a label. Returns null when the overlap is
 * too short to mean anything; callers must treat that as unknown, not as zero.
 */
export function returnCorrelation(barsA, barsB, minimumDays = 40) {
  if (!Array.isArray(barsA) || !Array.isArray(barsB)) return null;
  const seriesB = new Map(
    barsB.map((bar) => [bar.date, bar.adjustedClose ?? bar.close]),
  );
  const paired = [];
  for (const bar of barsA) {
    const value = seriesB.get(bar.date);
    const own = bar.adjustedClose ?? bar.close;
    if (positive(value) && positive(own)) paired.push([own, value]);
  }
  if (paired.length < minimumDays + 1) return null;
  const returns = paired
    .slice(1)
    .map(([a, b], i) => [
      Math.log(a / paired[i][0]),
      Math.log(b / paired[i][1]),
    ])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (returns.length < minimumDays) return null;
  const left = returns.map(([a]) => a),
    right = returns.map(([, b]) => b),
    meanLeft = mean(left),
    meanRight = mean(right),
    covariance = mean(
      returns.map(([a, b]) => (a - meanLeft) * (b - meanRight)),
    ),
    spread = deviation(left) * deviation(right);
  if (!(spread > 0)) return null;
  return Math.max(-1, Math.min(1, covariance / spread));
}

/**
 * Where each instrument sits against the rest of the market on the same day.
 *
 * The factor literature is cross-sectional. Jegadeesh & Titman sort past winners
 * against past losers; they do not ask whether a return was above zero. A rule
 * written as "12-month return > 0" is a different strategy from "top decile of
 * 12-month return": in a rising market the first buys almost everything and in a
 * falling one it buys nothing, while the second always holds the same count and
 * is neutral to the market's own level. Scoring the absolute form and reporting
 * it as the published factor would be testing something nobody published.
 *
 * Ranks are fractional, 0 for the lowest value and 1 for the highest, computed
 * over the instruments that have the measure at all. Ties share the midpoint, so
 * a day where half the market is flat does not hand an arbitrary edge to whoever
 * sorted first.
 */
export const RANKED_FEATURES = Object.freeze([
  'momentum12m1',
  'high252Position',
  'reversal1m',
  'realizedVol60',
]);

export function crossSectionRanks(instruments, keys = RANKED_FEATURES) {
  const ranks = new Map(instruments.map((item) => [item.symbol, {}]));
  for (const key of keys) {
    const scored = instruments
      .filter((item) => Number.isFinite(item.features?.[key]))
      .map((item) => ({ symbol: item.symbol, value: item.features[key] }))
      .sort((a, b) => a.value - b.value);
    if (scored.length < 2) continue;
    let i = 0;
    while (i < scored.length) {
      let j = i;
      while (j + 1 < scored.length && scored[j + 1].value === scored[i].value)
        j += 1;
      // Everyone in a tie gets the midpoint of the block they occupy.
      const rank = (i + j) / 2 / (scored.length - 1);
      for (let k = i; k <= j; k += 1) ranks.get(scored[k].symbol)[key] = rank;
      i = j + 1;
    }
  }
  return ranks;
}

/** Attach the day's ranks to each instrument, leaving everything else alone. */
export function withCrossSectionRanks(instruments, keys = RANKED_FEATURES) {
  const ranks = crossSectionRanks(instruments, keys);
  return instruments.map((item) => ({
    ...item,
    features: item.features
      ? { ...item.features, ranks: ranks.get(item.symbol) ?? {} }
      : item.features,
  }));
}
