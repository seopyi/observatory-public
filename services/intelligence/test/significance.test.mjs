import test from 'node:test';
import assert from 'node:assert/strict';
import {
  positionTStat,
  neweyWestTStat,
  significance,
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

test('the verdict needs the primary to cross and the corrected figure not to contradict', () => {
  // Strong and consistent: both agree.
  const strong = Array.from({ length: 300 }, (_, i) =>
    i % 3 === 0 ? 0.2 : 0.35,
  );
  const clear = significance(strong, null);
  assert.ok(clear.position.t > T_THRESHOLD);
  assert.equal(clear.passed, true);
  assert.equal(clear.secondaryContradicts, false);

  // Below the bar on the primary: fails whatever the daily series says.
  const weak = significance([0.1, -0.1, 0.2, -0.2, 0.05], null);
  assert.equal(weak.primaryPassed, false);
  assert.equal(weak.passed, false);
});

test('a primary pass that the overlap correction contradicts is recorded as a fail', () => {
  const strong = Array.from({ length: 300 }, (_, i) =>
    i % 3 === 0 ? 0.2 : 0.35,
  );
  // A daily series that trends hard, so its corrected t lands under the bar.
  const daily = Array.from({ length: 200 }, (_, i) => Math.sin(i / 12) * 0.02);
  const result = significance(strong, daily);
  assert.equal(result.primaryPassed, true);
  assert.equal(result.secondaryContradicts, true);
  assert.equal(result.passed, false);
  assert.match(result.note, /중첩 보정/);
});
