/**
 * Express the exchange's as-traded prices in today's share terms.
 *
 * KRX reports what actually changed hands, so Samsung closes at 809,000 in 2010
 * and 261,000 today with no split in between as far as the numbers go. A moving
 * average over that boundary is meaningless, and a replay would read a 98% crash
 * on the morning of the split.
 *
 * The share count is what separates a split from every other reason a price
 * jumps. On a split the company issues no value: the number of shares rises by
 * the same factor the price falls by, so shares x price is unchanged across the
 * boundary. A rights issue also raises the share count, but it raises it while
 * the price moves for its own reasons, so the product moves too and this leaves
 * it alone. That joint test is the whole idea; a share count on its own would
 * "adjust" every convertible bond conversion into a fake price crash.
 *
 * Dividends are not adjusted for. The exchange does not publish them here, and
 * inventing them would be worse than leaving a known, stated gap.
 */

/** A split worth adjusting for changes the share count by at least half again. */
const MIN_RATIO = 1.5;
/** How far shares x price may drift across the boundary and still be a split. */
const VALUE_TOLERANCE = 0.08;

const ratioOf = (after, before) =>
  before > 0 && after > 0 ? after / before : null;

/**
 * Corporate actions found in one symbol's series, oldest first. Each entry says
 * "on this session the share count changed by `ratio` and the price moved the
 * opposite way by the same amount".
 */
export function detectSplits(bars) {
  const out = [];
  for (let i = 1; i < bars.length; i += 1) {
    const previous = bars[i - 1];
    const current = bars[i];
    const shareRatio = ratioOf(current.listedShares, previous.listedShares);
    const priceRatio = ratioOf(current.close, previous.close);
    if (!shareRatio || !priceRatio) continue;
    if (shareRatio < MIN_RATIO && shareRatio > 1 / MIN_RATIO) continue;
    // Value per share times share count: unchanged by a split, moved by anything
    // that actually raises or returns capital.
    const valueDrift = Math.abs(shareRatio * priceRatio - 1);
    if (valueDrift > VALUE_TOLERANCE) continue;
    out.push({
      sessionDate: current.sessionDate,
      ratio: shareRatio,
      priceRatio,
      valueDrift,
    });
  }
  return out;
}

/**
 * The same bars with `adjustedClose` (and adjusted open/high/low) stated in the
 * share terms of the newest bar, plus the factor each one carries. Bars after
 * the last split keep their traded price; every bar before a split is divided by
 * that split's ratio, compounding backwards through earlier splits.
 *
 * Volume is scaled the opposite way, so a pre-split day's turnover is comparable
 * with a post-split day's. Trading value is left alone: it is already a currency
 * amount and a split does not change it.
 */
export function adjustSeries(bars) {
  const ordered = [...bars].sort((a, b) =>
    a.sessionDate.localeCompare(b.sessionDate),
  );
  const splits = detectSplits(ordered);
  const bySession = new Map(splits.map((split) => [split.sessionDate, split]));
  // Walk backwards so each bar carries the product of every split that happens
  // after it; the newest bars carry 1 and are untouched.
  let factor = 1;
  const out = new Array(ordered.length);
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const bar = ordered[i];
    const scale = factor;
    out[i] = {
      ...bar,
      adjustmentFactor: scale,
      adjustedClose: bar.close / scale,
      adjustedOpen: bar.open === null ? null : bar.open / scale,
      adjustedHigh: bar.high === null ? null : bar.high / scale,
      adjustedLow: bar.low === null ? null : bar.low / scale,
      adjustedVolume: bar.volume === null ? null : bar.volume * scale,
    };
    // A split recorded on session i applies to everything strictly before it.
    const split = bySession.get(bar.sessionDate);
    if (split) factor *= split.ratio;
  }
  return { bars: out, splits };
}

/**
 * A quick check that a series is usable: a jump that the split test did not
 * explain is left for a human rather than silently smoothed. These are the days
 * where a replay would otherwise book a return that never happened.
 */
export function unexplainedJumps(bars, { threshold = 0.5 } = {}) {
  const { bars: adjusted } = adjustSeries(bars);
  const out = [];
  for (let i = 1; i < adjusted.length; i += 1) {
    const before = adjusted[i - 1].adjustedClose;
    const after = adjusted[i].adjustedClose;
    if (!(before > 0) || !(after > 0)) continue;
    const move = after / before - 1;
    if (Math.abs(move) >= threshold)
      out.push({
        sessionDate: adjusted[i].sessionDate,
        move,
        before,
        after,
      });
  }
  return out;
}
