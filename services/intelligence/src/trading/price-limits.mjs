/**
 * KRX daily price limits (가격제한폭).
 *
 * A KOSPI/KOSDAQ share cannot trade more than 30% away from its reference
 * price, the previous session's close. The band is the reference times 0.3,
 * truncated to the tick size that applies at the reference price:
 *
 *   reference 6,350 · tick 10 · 1,905 → 1,900 · band 4,450 ~ 8,250
 *
 * A model without the band fills orders the exchange would never print (a buy
 * above the upper limit) and misreads a locked limit as ordinary thin volume.
 * US listings have no daily band, so only KRW quotes carry one.
 */
const LIMIT_RATE = 0.3;

// Unified KOSPI/KOSDAQ ladder in force since 2023-01-25.
const KRX_TICKS = [
  [2_000, 1],
  [5_000, 5],
  [20_000, 10],
  [50_000, 50],
  [200_000, 100],
  [500_000, 500],
  [Infinity, 1_000],
];

export function krxTickSize(price) {
  return KRX_TICKS.find(([below]) => price < below)[1];
}

/** A broker limit derived from the fresh quote, without raising a buy price. */
export function brokerPaperLimitPrice(quote, side = 'buy') {
  const price =
    quote?.executionPolicy === 'intraday-book'
      ? side === 'sell'
        ? quote.bid
        : quote.ask
      : quote?.price;
  if (!(Number.isFinite(price) && price > 0)) return null;
  if (quote.market === 'US') return Math.floor(price * 100 + 1e-9) / 100;
  if (quote.market !== 'KR') return price;
  const tick =
    Number.isSafeInteger(quote.tickSize) && quote.tickSize > 0
      ? quote.tickSize
      : krxTickSize(price);
  return Math.floor(price / tick + 1e-9) * tick;
}

/**
 * The band for one session, or null when it cannot be trusted. A quote outside
 * the band it was measured against means the reference is wrong (a missing
 * bar, a split, a base-price reset), not that the exchange broke its own rule,
 * so no band is better than a wrong one.
 */
export function krxPriceLimits(referencePrice, price = null) {
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) return null;
  const tick = krxTickSize(referencePrice);
  const width = Math.floor((referencePrice * LIMIT_RATE + 1e-9) / tick) * tick;
  const limits = {
    referencePrice,
    upper: referencePrice + width,
    lower: referencePrice - width,
    tick,
  };
  if (
    Number.isFinite(price) &&
    (price > limits.upper + tick || price < limits.lower - tick)
  )
    return null;
  return limits;
}

/** 'upper' or 'lower' when the quote sits on its band, otherwise null. */
export function priceLimitState(quote) {
  const limits = quote?.priceLimits;
  if (!limits || !(quote.price > 0)) return null;
  if (quote.price >= limits.upper) return 'upper';
  if (quote.price <= limits.lower) return 'lower';
  return null;
}

/** A fill price after slippage still cannot leave the day's band. */
export function boundToPriceLimits(quote, price) {
  const limits = quote?.priceLimits;
  if (!limits) return price;
  return Math.min(limits.upper, Math.max(limits.lower, price));
}
