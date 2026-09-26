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
 * How much of the gross profit came from one name. A strategy whose entire
 * result is one lucky holding is not a strategy, and the average R will not say
 * so: it reads the same whether the profit was spread over two hundred trades or
 * delivered by one.
 */
export function concentration(positions) {
  const wins = positions.filter((p) => Number.isFinite(p.r) && p.r > 0);
  const gross = wins.reduce((sum, p) => sum + p.r, 0);
  if (!(gross > 0)) return { gross: 0, topSymbolShare: null, topSymbol: null };
  const bySymbol = new Map();
  for (const position of wins)
    bySymbol.set(
      position.symbol,
      (bySymbol.get(position.symbol) ?? 0) + position.r,
    );
  const [topSymbol, topR] = [...bySymbol].sort((a, b) => b[1] - a[1])[0];
  return {
    gross,
    symbols: bySymbol.size,
    topSymbol,
    topSymbolShare: topR / gross,
  };
}

/**
 * The verdict the pre-registration draws, with the overlap-corrected figure as
 * the binding one.
 *
 * The criterion is written in R per position, so that t is reported - but it is
 * not what decides. Positions overlap: several are open at once, in the same
 * market, on the same day, so their outcomes are not independent draws and their
 * plain standard error is too small. The daily portfolio series with a
 * Newey-West error is the honest test of the same question, and it is the one
 * that has to clear the bar.
 *
 * A run with no daily series produces no verdict at all. Falling back to the
 * position figure alone would quietly restore the anti-conservative test this
 * exists to replace.
 */
export function significance(
  rMultiples,
  dailyReturns,
  threshold = T_THRESHOLD,
) {
  const position = positionTStat(rMultiples);
  const daily = dailyReturns?.length ? neweyWestTStat(dailyReturns) : null;
  if (!daily)
    return {
      threshold,
      position,
      daily: null,
      passed: false,
      undecidable: true,
      note: '일별 수익률 시계열이 없어 자기상관 보정 t를 계산할 수 없습니다. 판정하지 않습니다.',
    };
  const positionPassed = Boolean(position && position.t >= threshold);
  const dailyPassed = daily.t >= threshold;
  return {
    threshold,
    position,
    daily,
    positionPassed,
    dailyPassed,
    passed: dailyPassed && positionPassed,
    undecidable: false,
    note:
      dailyPassed && !positionPassed
        ? '보정 t는 통과했으나 포지션 t가 기준 미만입니다. 두 기준을 모두 넘어야 합격입니다.'
        : !dailyPassed && positionPassed
          ? '포지션 t는 통과했으나 자기상관 보정 t가 기준 미만입니다. 동시 보유가 만든 착시로 보고 불합격입니다.'
          : null,
  };
}
