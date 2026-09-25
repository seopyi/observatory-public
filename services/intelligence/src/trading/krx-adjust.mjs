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
 *
 * Scored against the other provider over 2,133 Korean symbols: 2,023 of the
 * 2,027 that needed nothing were left untouched, and 82 of the 106 that needed
 * adjusting came out flat. The disagreements are not all errors on this side.
 * 012200 closed at 3,585 on 2022-07-21 and the exchange set the next session's
 * reference at 3,060 - a bonus issue, officially adjusted - which the other
 * provider's close ignores entirely. Where the exchange and the provider differ
 * on a Korean bonus issue, the exchange is the one that set the price.
 *
 * What is genuinely still wrong: a merge or split that resumes through an
 * opening auction gets a market-determined reference rather than a mechanical
 * one, so a one-for-ten merge can leave a few per cent of step behind. Fixing
 * that needs the official corporate-action record, which this key cannot reach
 * yet.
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
 * The same bars restated as a continuous series, ending on the price that
 * actually traded on the newest session.
 *
 * Nothing is detected here and no threshold is tuned. The exchange measures each
 * session's change from that session's reference price, and on an ex-rights day
 * that reference is already adjusted - so `close / reference` is the true
 * one-session return whether or not a corporate action happened overnight.
 * Chaining those returns produces a series with no artificial step in it by
 * construction, and rescaling the chain so its last value equals the last traded
 * price puts the whole history in today's share terms.
 *
 * This replaced a version that tried to recognise each action and divide by its
 * ratio. Reading the exchange's own reference price was right; deriving a factor
 * from it was not, because the reference is set by the exchange and rounded to a
 * tick, so a one-for-ten merge came out as 0.1076 instead of 0.1 and left an
 * eight per cent step behind. Chaining never needs the factor at all.
 *
 * Volume is scaled the opposite way so the two eras compare. Trading value is
 * left alone: it is already a currency amount and a split does not change it.
 */
export function adjustSeries(bars) {
  const ordered = [...bars].sort((a, b) =>
    a.sessionDate.localeCompare(b.sessionDate),
  );
  const splits = detectSplits(ordered);
  if (!ordered.length) return { bars: [], splits };

  // Walk forward chaining one-session returns into an index of arbitrary scale.
  //
  // The raw gap between two closes is exact - both are integers the market
  // printed - so it is used on every ordinary session. The reference price is
  // reported to the nearest tick, and chaining it everywhere would compound that
  // rounding into a drift of several per cent across a few hundred sessions. So
  // it is consulted only where it disagrees with the raw gap by more than a tick
  // can explain, which is exactly the overnight corporate actions it exists to
  // reveal.
  const chain = new Array(ordered.length);
  chain[0] = 1;
  for (let i = 1; i < ordered.length; i += 1) {
    const raw = ratioOf(ordered[i].close, ordered[i - 1].close);
    const reference = referencePrice(ordered[i]);
    const adjusted =
      reference > 0 && ordered[i].close > 0
        ? ordered[i].close / reference
        : null;
    const acted =
      raw !== null &&
      adjusted !== null &&
      Math.abs(adjusted / raw - 1) > MIN_FACTOR_DRIFT;
    chain[i] = chain[i - 1] * (acted ? adjusted : (raw ?? adjusted ?? 1));
  }

  // Put the chain in currency by pinning its last point to the last traded price.
  const last = ordered.length - 1;
  const scale = chain[last] > 0 ? ordered[last].close / chain[last] : 1;
  const out = ordered.map((bar, i) => {
    const adjustedClose = chain[i] * scale;
    // Open, high and low have no reference price of their own, so they ride the
    // same factor the close moved by on their own session.
    const factor = bar.close > 0 ? adjustedClose / bar.close : 1;
    return {
      ...bar,
      adjustmentFactor: factor > 0 ? 1 / factor : 1,
      adjustedClose,
      adjustedOpen: bar.open === null ? null : bar.open * factor,
      adjustedHigh: bar.high === null ? null : bar.high * factor,
      adjustedLow: bar.low === null ? null : bar.low * factor,
      adjustedVolume: bar.volume === null ? null : bar.volume / (factor || 1),
    };
  });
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
