// The forward record and the automated ledger must be filled the same way, or
// the evidence that promotes a strategy was measured on a better fill than the
// trades it then authorizes. Both revalidate on new completed-minute data,
// enter at the price observed at that decision, and watch only later minutes.

const finitePositive = (value) => Number.isFinite(value) && value > 0;

// An index level older than this is not "the index at that time".
const MAX_INDEX_AGE_MS = 15 * 60_000;

export function validRiskPlan(plan) {
  return Boolean(
    plan &&
    [plan.entryPrice, plan.stopPrice, plan.targetPrice, plan.initialRisk].every(
      finitePositive,
    ) &&
    plan.stopPrice < plan.entryPrice &&
    plan.targetPrice > plan.entryPrice &&
    (plan.entryMarketPrice == null || finitePositive(plan.entryMarketPrice)) &&
    Math.abs(plan.entryPrice - plan.stopPrice - plan.initialRisk) <=
      Math.max(1e-8, plan.entryPrice * 1e-10) &&
    ['feeBps', 'sellTaxBps', 'slippageBps'].every((key) => {
      const value = plan.cost?.[key] ?? 0;
      return Number.isFinite(value) && value >= 0 && value < 10_000;
    }),
  );
}

/** Never accept a partial, malformed, or future minute from a persisted frame. */
export function completedMinute(bar, now) {
  const at = Date.parse(bar?.at ?? '');
  return Boolean(
    Number.isFinite(at) &&
    at + 60_000 <= now &&
    [bar.open, bar.high, bar.low, bar.close].every(finitePositive) &&
    bar.high >= Math.max(bar.open, bar.close, bar.low) &&
    bar.low <= Math.min(bar.open, bar.close, bar.high),
  );
}

/** A delayed quote cannot move an actual decision back in time. */
export function firstEntryMinute(row, instrument, now) {
  const times = [row.createdAt, row.marketAt].map((at) => Date.parse(at ?? ''));
  if (!times.every(Number.isFinite)) return null;
  const decidedAt = Math.max(...times);
  return (
    (instrument?.intraday?.oneMinute ?? [])
      .filter(
        (bar) => completedMinute(bar, now) && Date.parse(bar.at) > decidedAt,
      )
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] ?? null
  );
}

/** Revalidation happens now, so it cannot fill at an earlier minute's open. */
export function entryObservation(row, instrument, now) {
  const minute = firstEntryMinute(row, instrument, now);
  const quoteAt = Date.parse(instrument?.at ?? '');
  const signalAt = Date.parse(row.marketAt ?? '');
  if (
    !minute ||
    instrument?.state !== 'ready' ||
    instrument.synthetic === true ||
    !finitePositive(instrument.price) ||
    !(Number.isFinite(quoteAt) && quoteAt > signalAt && quoteAt <= now) ||
    !finitePositive(instrument.maxAgeSeconds ?? 180) ||
    now - quoteAt > (instrument.maxAgeSeconds ?? 180) * 1000
  )
    return null;
  return {
    price: instrument.price,
    at: new Date(now).toISOString(),
    marketAt: instrument.at,
  };
}

/**
 * Move a plan decided on the signal quote onto the price actually available
 * next. The stop distance and reward multiple keep their proportions; only the
 * level they hang from changes.
 */
export function planFromMarketPrice(source, marketPrice, currency) {
  if (!(finitePositive(marketPrice) && validRiskPlan(source))) return null;
  const scale = currency === 'KRW' ? 1 : 100;
  const rounded = (value) => Math.round(value * scale) / scale;
  const entryPrice = rounded(
    marketPrice * (1 + (source.cost?.slippageBps ?? 0) / 10_000),
  );
  const riskRatio = source.initialRisk / source.entryPrice;
  const initialRisk = rounded(entryPrice * riskRatio);
  const rewardRisk =
    (source.targetPrice - source.entryPrice) / source.initialRisk;
  if (!(finitePositive(entryPrice) && finitePositive(initialRisk))) return null;
  const plan = {
    ...source,
    entryMarketPrice: marketPrice,
    entryPrice,
    stopPrice: rounded(entryPrice - initialRisk),
    invalidationPrice: rounded(entryPrice - initialRisk),
    targetPrice: rounded(entryPrice + initialRisk * rewardRisk),
    initialRisk,
  };
  return validRiskPlan(plan) ? plan : null;
}

/**
 * The last index level known at `at`: the open of the minute starting then, or
 * the close of the latest earlier minute, or the index quote itself. Anything
 * older than fifteen minutes is refused rather than stretched.
 */
export function benchmarkLevelAt(benchmark, at) {
  const target = Date.parse(at ?? '');
  if (!benchmark || !Number.isFinite(target)) return null;
  let latest = null;
  for (const bar of benchmark.intraday?.oneMinute ?? []) {
    const barAt = Date.parse(bar.at);
    if (!Number.isFinite(barAt) || barAt > target) continue;
    // A bar's close is not known until the minute has ended. Inside that
    // minute only its open can be used, never the future close.
    const at = barAt + 60_000 <= target ? barAt + 60_000 : barAt;
    const level = at === barAt ? bar.open : bar.close;
    if (
      finitePositive(level) &&
      (!latest || at > latest.at || (at === latest.at && barAt > latest.barAt))
    )
      latest = { at, level, barAt };
  }
  const quoteAt = Date.parse(benchmark.at ?? '');
  if (
    finitePositive(benchmark.price) &&
    Number.isFinite(quoteAt) &&
    quoteAt <= target &&
    (!latest || quoteAt > latest.at)
  )
    latest = { at: quoteAt, level: benchmark.price };
  if (latest && target - latest.at <= MAX_INDEX_AGE_MS) {
    return { level: latest.level, at: new Date(latest.at).toISOString() };
  }
  return null;
}
