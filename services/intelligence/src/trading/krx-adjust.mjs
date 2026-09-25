/**
 * Express the exchange's as-traded prices in today's share terms.
 *
 * KRX reports what actually changed hands, so Samsung closes at 809,000 in 2010
 * and 261,000 today with no split in between as far as the numbers go. A moving
 * average over that boundary is meaningless, and a replay would read a 98% crash
 * on the morning of the split.
 *
 * The exchange states the factor itself, if you read the right field. Its
 * reported change for a session is measured from that session's reference price,
 * and on an ex-rights day the reference price is the adjusted one. So when the
 * close divided by the previous close disagrees with the change the exchange
 * reported, the disagreement is exactly the corporate action - and it lands on
 * the day the price moved.
 *
 * That day matters. A first attempt here compared the share count with the price
 * on the same session, which cannot work in this market: new shares are listed
 * weeks after the ex-rights date, so on the listing day the count doubles while
 * the price sits still, and on the ex-rights day the price halves while the count
 * sits still. Neither day passes a same-session test. Checked against the other
 * source over 105 symbols, that approach missed 60 of them.
 *
 * Dividends are not adjusted for. The exchange does not publish them here, and
 * inventing them would be worse than leaving a known, stated gap.
 */

/** Below this the disagreement is rounding in the reported change, not an event. */
const MIN_FACTOR_DRIFT = 0.02;
/** A reported change this large is a limit move, where rounding is worth more. */
const ROUNDING_GUARD = 0.005;

const ratioOf = (after, before) =>
  before > 0 && after > 0 ? after / before : null;

/**
 * The reference price the exchange measured this session's change from. The
 * reported change is `close - prevChange`, which on an ordinary day equals the
 * previous close and on an ex-rights day is the adjusted one.
 */
function referencePrice(bar) {
  if (Number.isFinite(bar?.prevChange)) return bar.close - bar.prevChange;
  if (Number.isFinite(bar?.changePct) && bar.changePct !== -100)
    return bar.close / (1 + bar.changePct / 100);
  return null;
}

export function detectSplits(bars) {
  const out = [];
  for (let i = 1; i < bars.length; i += 1) {
    const previous = bars[i - 1];
    const current = bars[i];
    const reference = referencePrice(current);
    if (!(reference > 0) || !(previous.close > 0)) continue;
    // What the previous close became overnight, in this session's terms. One on
    // an ordinary day; one half after a two-for-one; two after a one-for-two.
    const factor = previous.close / reference;
    if (Math.abs(factor - 1) < MIN_FACTOR_DRIFT) continue;
    // A one-tick rounding in a reported change on a cheap share can look like a
    // small action. Require the move to be bigger than that rounding can explain.
    const tick = Math.abs(current.close) * ROUNDING_GUARD;
    if (Math.abs(previous.close - reference) < tick) continue;
    out.push({
      sessionDate: current.sessionDate,
      ratio: factor,
      reference,
      priceRatio: ratioOf(current.close, previous.close),
      shareRatio: ratioOf(current.listedShares, previous.listedShares),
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
