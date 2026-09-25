import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSplits,
  adjustSeries,
  unexplainedJumps,
} from '../src/trading/krx-adjust.mjs';

/**
 * `prevChange` is what the exchange reports as the move against its own
 * reference price, so an ordinary day carries `close - previousClose` and an
 * ex-rights day carries the much smaller move from the adjusted reference.
 */
const bar = (sessionDate, close, prevChange, changes = {}) => ({
  sessionDate,
  close,
  prevChange,
  changePct: null,
  open: close,
  high: close,
  low: close,
  volume: 1000,
  listedShares: 1_000_000,
  ...changes,
});

test('an ordinary session, where the reported change matches the raw gap, is not an action', () => {
  const series = [
    bar('2022-01-13', 41_550, 100),
    bar('2022-01-14', 41_700, 150),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('the factor is read off the exchange reference price on the ex-rights day', () => {
  // 058970.KQ: closed 41,700, reopened 20,750, and the exchange called it -100.
  const series = [
    bar('2022-01-14', 41_700, 150),
    bar('2022-01-17', 20_750, -100),
    bar('2022-01-18', 20_600, -150),
  ];
  const splits = detectSplits(series);
  assert.equal(splits.length, 1);
  assert.equal(splits[0].sessionDate, '2022-01-17');
  // 41,700 / 20,850 = 2, a two-for-one, found on the day the price moved.
  assert.ok(Math.abs(splits[0].ratio - 2) < 0.01);
});

test('the share count is not needed and a listing day on its own is ignored', () => {
  // Weeks later the new shares appear. Price sits still, exchange reports a
  // normal change, so nothing is adjusted a second time.
  const series = [
    bar('2022-02-08', 18_150, 50, { listedShares: 5_426_060 }),
    bar('2022-02-09', 16_700, -1_450, { listedShares: 10_852_120 }),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('a reverse split reads as a factor below one', () => {
  // Closed 500, reopened 5,000, exchange calls it a small move from 4,950.
  const series = [bar('2023-06-01', 500, 5), bar('2023-06-02', 5_000, 50)];
  const splits = detectSplits(series);
  assert.equal(splits.length, 1);
  assert.ok(Math.abs(splits[0].ratio - 0.101) < 0.01);
});

test('a genuine crash on an unchanged reference is left alone', () => {
  const series = [
    bar('2022-03-02', 10_000, 100),
    bar('2022-03-03', 3_000, -7_000),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('changePct is used when the absolute change is missing', () => {
  const series = [
    bar('2022-01-14', 41_700, null, { changePct: 0.36 }),
    bar('2022-01-17', 20_750, null, { changePct: -0.48 }),
  ];
  const splits = detectSplits(series);
  assert.equal(splits.length, 1);
  assert.ok(Math.abs(splits[0].ratio - 2) < 0.02);
});

test('prices before an action are restated in the terms of the newest bar', () => {
  const series = [
    bar('2022-01-13', 41_550, 100),
    bar('2022-01-14', 41_700, 150),
    bar('2022-01-17', 20_750, -100),
    bar('2022-01-18', 20_600, -150),
  ];
  const { bars, splits } = adjustSeries(series);
  assert.equal(splits.length, 1);
  assert.equal(bars[3].adjustmentFactor, 1);
  assert.equal(bars[3].adjustedClose, 20_600);
  assert.ok(Math.abs(bars[1].adjustedClose - 20_850) < 10);
  assert.ok(bars[0].adjustedVolume > bars[3].adjustedVolume);
  assert.equal(bars[0].close, 41_550);
});

test('two actions compound backwards instead of only the latest applying', () => {
  const series = [
    bar('2020-01-02', 100_000, 500),
    bar('2020-01-03', 10_000, -50), // ten for one
    bar('2021-01-04', 9_800, -30),
    bar('2021-01-05', 1_960, -10), // five for one
    bar('2021-01-06', 1_950, -10),
  ];
  const { bars, splits } = adjustSeries(series);
  assert.equal(splits.length, 2);
  assert.ok(Math.abs(bars[0].adjustmentFactor - 50) < 1);
  assert.ok(Math.abs(bars[0].adjustedClose - 2_000) < 50);
  assert.equal(bars[4].adjustmentFactor, 1);
});

test('input order does not matter and the input is not mutated', () => {
  const series = [
    bar('2022-01-17', 20_750, -100),
    bar('2022-01-14', 41_700, 150),
  ];
  const copy = structuredClone(series);
  const { bars } = adjustSeries(series);
  assert.deepEqual(series, copy);
  assert.equal(bars[0].sessionDate, '2022-01-14');
  assert.ok(Math.abs(bars[0].adjustedClose - 20_850) < 10);
});

test('a bar with no reported change at all is skipped rather than guessed at', () => {
  const series = [
    bar('2022-03-02', 10_000, null),
    bar('2022-03-03', 200, null),
    bar('2022-03-04', 200, 0),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('a jump the reference price cannot explain is reported, not smoothed away', () => {
  const crash = [
    bar('2022-03-02', 10_000, 100),
    bar('2022-03-03', 3_000, -7_000),
    bar('2022-03-04', 3_050, 50),
  ];
  const jumps = unexplainedJumps(crash);
  assert.equal(jumps.length, 1);
  assert.equal(jumps[0].sessionDate, '2022-03-03');

  const action = [
    bar('2022-01-14', 41_700, 150),
    bar('2022-01-17', 20_750, -100),
  ];
  assert.deepEqual(unexplainedJumps(action), []);
});
