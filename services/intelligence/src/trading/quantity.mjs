/**
 * Share quantities. Every account trades whole shares unless its config turns
 * on fractional US shares (as a broker like Toss allows), which then trade in
 * 0.0001-share steps. Korean listings always trade whole shares.
 *
 * With a whole-share step every helper reduces to the integer arithmetic the
 * engine always used, so existing ledgers replay identically.
 */
export const FRACTIONAL_STEP = 0.0001;
const DECIMALS = 4;

export function quantityStep(config, currency) {
  return currency === 'USD' && config?.fractionalUsd ? FRACTIONAL_STEP : 1;
}

/** The largest tradable quantity not above `value`. */
export function floorQuantity(value, step = 1) {
  if (!Number.isFinite(value)) return value;
  if (step === 1) return Math.floor(value);
  // A tolerance keeps 0.3 / 0.0001 from landing a hair under 3000.
  return Number((Math.floor(value / step + 1e-9) * step).toFixed(DECIMALS));
}

/** Clean float noise from quantity arithmetic such as 0.3 - 0.1. */
export function roundQuantity(value, step = 1) {
  if (step === 1) return Math.round(value);
  return Number(value.toFixed(DECIMALS));
}
