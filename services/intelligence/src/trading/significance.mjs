/**
 * The t statistic the pre-registration asks for, defined precisely enough that
 * two people computing it get the same number.
 *
 * The criterion is stated in R per completed position, so the primary figure is
 * the t of those R values: mean divided by standard error, n being the number of
 * completed positions. That is the statistic the `t >= 3.0` bar refers to.
 *
 * It has a known weakness and the report says so rather than hiding it.
 * Positions overlap in time - several are open together, in the same market, on
 * the same day - so their outcomes are not independent draws, and a plain
 * standard error is too small when they move together. The secondary figure
 * corrects for that: the t of the daily portfolio return series with a
 * Newey-West standard error, which widens the error bar by however much the
 * series is autocorrelated.
 *
 * A candidate passes on the primary figure. The secondary is reported beside it,
 * and a candidate whose two figures disagree about crossing the bar is treated
 * as not having cleared it, because the disagreement is the overlap showing.
 */

const mean = (values) =>
  values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;

/** Sample standard deviation, n-1, so a single observation has none. */
function deviation(values) {
  if (values.length < 2) return null;
  const m = mean(values);
  return Math.sqrt(
    values.reduce((sum, v) => sum + (v - m) ** 2, 0) / (values.length - 1),
  );
}

/** Mean R per position over its own standard error. The pre-registered figure. */
export function positionTStat(rMultiples) {
  const values = rMultiples.filter((v) => Number.isFinite(v));
  const sd = deviation(values);
  if (!sd || sd === 0) return null;
  return {
    n: values.length,
    mean: mean(values),
    sd,
    standardError: sd / Math.sqrt(values.length),
    t: mean(values) / (sd / Math.sqrt(values.length)),
  };
}

/**
 * Newey-West standard error on a return series: the plain variance plus the
 * autocovariances out to `lag`, each weighted down linearly. With lag 0 it is
 * the ordinary standard error, which makes the two directly comparable.
 */
export function neweyWestTStat(returns, { lag } = {}) {
  const values = returns.filter((v) => Number.isFinite(v));
  const n = values.length;
  if (n < 3) return null;
  // Newey & West's own rule of thumb for how far the correlation can reach.
  const maxLag = Number.isFinite(lag)
    ? Math.max(0, Math.min(Math.floor(lag), n - 2))
    : Math.min(Math.floor(4 * (n / 100) ** (2 / 9)), n - 2);
  const m = mean(values);
  const centred = values.map((v) => v - m);
  let variance = centred.reduce((sum, v) => sum + v * v, 0) / n;
  for (let k = 1; k <= maxLag; k += 1) {
    let covariance = 0;
    for (let i = k; i < n; i += 1) covariance += centred[i] * centred[i - k];
    covariance /= n;
    variance += 2 * (1 - k / (maxLag + 1)) * covariance;
  }
  if (!(variance > 0)) return null;
  const standardError = Math.sqrt(variance / n);
  return { n, mean: m, lag: maxLag, standardError, t: m / standardError };
}

export const T_THRESHOLD = 3.0;

/**
 * Both figures and the verdict the pre-registration draws from them. A candidate
 * clears only when the primary crosses the bar and the overlap-corrected figure
 * does not contradict it.
 */
export function significance(
  rMultiples,
  dailyReturns,
  threshold = T_THRESHOLD,
) {
  const position = positionTStat(rMultiples);
  const daily = dailyReturns?.length ? neweyWestTStat(dailyReturns) : null;
  const primaryPassed = Boolean(position && position.t >= threshold);
  const secondaryContradicts = Boolean(
    primaryPassed && daily && daily.t < threshold,
  );
  return {
    threshold,
    position,
    daily,
    primaryPassed,
    secondaryContradicts,
    passed: primaryPassed && !secondaryContradicts,
    note: secondaryContradicts
      ? '포지션 기준 t는 통과했으나 중첩 보정 t가 기준 미만입니다. 동시 보유가 만든 착시로 보고 불합격 처리합니다.'
      : null,
  };
}
