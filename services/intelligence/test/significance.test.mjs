import test from 'node:test';
import assert from 'node:assert/strict';
import {
  positionTStat,
  neweyWestTStat,
  significance,
  concentration,
  T_THRESHOLD,
} from '../src/trading/significance.mjs';

test('the position statistic is the mean over its own standard error', () => {
  // Mean 1, sample sd 1, n 4 -> se 0.5 -> t 2.
  const result = positionTStat([0, 1, 1, 2]);
  assert.equal(result.n, 4);
  assert.equal(result.mean, 1);
  assert.ok(Math.abs(result.sd - 0.8165) < 0.001);
  assert.ok(Math.abs(result.t - 2.449) < 0.01);
});

test('a series with no spread, or a single observation, has no statistic', () => {
  assert.equal(positionTStat([1, 1, 1, 1]), null);
  assert.equal(positionTStat([0.5]), null);
  assert.equal(positionTStat([]), null);
  // Values that are not numbers are dropped rather than read as zero.
  const result = positionTStat([1, 2, null, undefined, NaN, 3]);
  assert.equal(result.n, 3);
});

test('at lag zero Newey-West is the ordinary standard error', () => {
  const values = [0.01, -0.02, 0.03, 0.005, -0.01, 0.02, 0.0, -0.005];
  const plain = neweyWestTStat(values, { lag: 0 });
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  const population = Math.sqrt(
    values.reduce((s, v) => s + (v - m) ** 2, 0) / values.length,
  );
  assert.ok(
    Math.abs(plain.standardError - population / Math.sqrt(values.length)) <
      1e-12,
  );
  assert.equal(plain.lag, 0);
});

test('positive autocorrelation widens the error bar and lowers t', () => {
  // A series that trends: each value close to the last, so the plain error is
  // too small and the correction has something to find.
  const values = Array.from({ length: 120 }, (_, i) =>
    i < 60 ? 0.01 + i * 0.0001 : 0.016 - (i - 60) * 0.00005,
  );
  const plain = neweyWestTStat(values, { lag: 0 });
  const corrected = neweyWestTStat(values);
  assert.ok(corrected.lag > 0);
  assert.ok(corrected.standardError > plain.standardError);
  assert.ok(corrected.t < plain.t);
});

test('a short series returns nothing rather than a statistic from two points', () => {
  assert.equal(neweyWestTStat([0.01, 0.02]), null);
  assert.equal(neweyWestTStat([]), null);
});

test('no daily series means no verdict, never a pass on the position figure alone', () => {
  const strong = Array.from({ length: 300 }, (_, i) =>
    i % 3 === 0 ? 0.2 : 0.35,
  );
  const result = significance(strong, null);
  assert.ok(result.position.t > T_THRESHOLD);
  assert.equal(result.undecidable, true);
  assert.equal(result.passed, false);
  assert.match(result.note, /판정하지 않습니다/);
});

test('the overlap-corrected figure is the binding one', () => {
  const strong = Array.from({ length: 300 }, (_, i) =>
    i % 3 === 0 ? 0.2 : 0.35,
  );
  // A daily series that trends, so its corrected t lands under the bar.
  const trending = Array.from(
    { length: 200 },
    (_, i) => Math.sin(i / 12) * 0.02,
  );
  const blocked = significance(strong, trending);
  assert.equal(blocked.positionPassed, true);
  assert.equal(blocked.dailyPassed, false);
  assert.equal(blocked.passed, false);
  assert.match(blocked.note, /동시 보유가 만든 착시/);

  // Both clearing is the only way through.
  const steady = Array.from({ length: 400 }, (_, i) =>
    i % 2 === 0 ? 0.004 : 0.003,
  );
  const clear = significance(strong, steady);
  assert.equal(clear.dailyPassed, true);
  assert.equal(clear.positionPassed, true);
  assert.equal(clear.passed, true);
});

test('a weak position figure fails even when the daily series is clean', () => {
  const weak = [0.1, -0.1, 0.2, -0.2, 0.05];
  const steady = Array.from({ length: 400 }, (_, i) =>
    i % 2 === 0 ? 0.004 : 0.003,
  );
  const result = significance(weak, steady);
  assert.equal(result.positionPassed, false);
  assert.equal(result.passed, false);
});

test('profit concentrated in one name is reported rather than hidden by the average', () => {
  const spread = Array.from({ length: 20 }, (_, i) => ({
    symbol: `S${i}`,
    r: 1,
  }));
  const even = concentration(spread);
  assert.equal(even.symbols, 20);
  assert.ok(Math.abs(even.topSymbolShare - 0.05) < 1e-9);

  // One holding carries almost everything: same average R, different strategy.
  const lucky = [
    { symbol: 'LUCKY', r: 40 },
    ...Array.from({ length: 19 }, (_, i) => ({ symbol: `S${i}`, r: 0.1 })),
  ];
  const skewed = concentration(lucky);
  assert.equal(skewed.topSymbol, 'LUCKY');
  assert.ok(skewed.topSymbolShare > 0.9);

  // Losses only, and an empty ledger, answer without dividing by zero.
  assert.equal(concentration([{ symbol: 'A', r: -1 }]).topSymbolShare, null);
  assert.equal(concentration([]).topSymbolShare, null);
});
