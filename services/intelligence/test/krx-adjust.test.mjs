import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSplits,
  adjustSeries,
  unexplainedJumps,
} from '../src/trading/krx-adjust.mjs';

const bar = (sessionDate, close, listedShares, changes = {}) => ({
  sessionDate,
  close,
  listedShares,
  open: close,
  high: close,
  low: close,
  volume: 1000,
  ...changes,
});

test('a split is found where the share count rises exactly as the price falls', () => {
  // Samsung's 2018 fifty-for-one split, in miniature.
  const series = [
    bar('2018-04-27', 2_650_000, 128_386_494),
    bar('2018-05-04', 53_000, 6_419_324_700),
    bar('2018-05-08', 52_600, 6_419_324_700),
  ];
  const splits = detectSplits(series);
  assert.equal(splits.length, 1);
  assert.equal(splits[0].sessionDate, '2018-05-04');
  assert.ok(Math.abs(splits[0].ratio - 50) < 0.01);
});

test('a rights issue raises the share count without being treated as a split', () => {
  // Shares up by half, price barely moves: value went up, so it is not a split.
  const series = [
    bar('2022-03-02', 10_000, 1_000_000),
    bar('2022-03-03', 9_600, 1_500_000),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('a price crash on an unchanged share count is left alone', () => {
  const series = [
    bar('2022-03-02', 10_000, 1_000_000),
    bar('2022-03-03', 3_000, 1_000_000),
  ];
  assert.deepEqual(detectSplits(series), []);
});

test('a reverse split is found the same way', () => {
  const series = [
    bar('2023-06-01', 500, 10_000_000),
    bar('2023-06-02', 5_000, 1_000_000),
  ];
  const splits = detectSplits(series);
  assert.equal(splits.length, 1);
  assert.ok(Math.abs(splits[0].ratio - 0.1) < 0.001);
});

test('prices before a split are restated in the share terms of the newest bar', () => {
  const series = [
    bar('2018-04-26', 2_600_000, 128_386_494),
    bar('2018-04-27', 2_650_000, 128_386_494),
    bar('2018-05-04', 53_000, 6_419_324_700),
    bar('2018-05-08', 52_600, 6_419_324_700),
  ];
  const { bars, splits } = adjustSeries(series);
  assert.equal(splits.length, 1);

  // Post-split bars keep the price that actually traded.
  assert.equal(bars[3].adjustmentFactor, 1);
  assert.equal(bars[3].adjustedClose, 52_600);
  // Pre-split bars are divided by the ratio, so the series is continuous.
  assert.ok(Math.abs(bars[1].adjustedClose - 53_000) < 500);
  assert.ok(Math.abs(bars[0].adjustedClose - 52_000) < 500);
  // Turnover moves the other way so the two eras are comparable.
  assert.ok(bars[0].adjustedVolume > bars[3].adjustedVolume);
  // The raw price is never overwritten.
  assert.equal(bars[0].close, 2_600_000);
});

test('two splits compound backwards instead of only the latest applying', () => {
  const series = [
    bar('2020-01-02', 100_000, 1_000_000),
    bar('2020-01-03', 10_000, 10_000_000), // ten for one
    bar('2021-01-04', 9_800, 10_000_000),
    bar('2021-01-05', 1_960, 50_000_000), // five for one
    bar('2021-01-06', 1_950, 50_000_000),
  ];
  const { bars, splits } = adjustSeries(series);
  assert.equal(splits.length, 2);
  // The oldest bar sits behind both splits: 100,000 / (10 x 5) = 2,000.
  assert.ok(Math.abs(bars[0].adjustedClose - 2_000) < 1);
  assert.equal(bars[0].adjustmentFactor, 50);
  assert.equal(bars[4].adjustmentFactor, 1);
});

test('input order does not matter and the input is not mutated', () => {
  const series = [
    bar('2018-05-04', 53_000, 6_419_324_700),
    bar('2018-04-27', 2_650_000, 128_386_494),
  ];
  const copy = structuredClone(series);
  const { bars } = adjustSeries(series);
  assert.deepEqual(series, copy);
  assert.equal(bars[0].sessionDate, '2018-04-27');
  assert.ok(Math.abs(bars[0].adjustedClose - 53_000) < 500);
});

test('a missing or zero share count is skipped rather than read as a ratio', () => {
  const series = [
    bar('2022-03-02', 10_000, null),
    bar('2022-03-03', 200, 0),
    bar('2022-03-04', 200, 1_000_000),
  ];
  assert.deepEqual(detectSplits(series), []);
  const { bars } = adjustSeries(series);
  assert.equal(bars[0].adjustedClose, 10_000);
});

test('a jump the split test cannot explain is reported, not smoothed away', () => {
  const series = [
    bar('2022-03-02', 10_000, 1_000_000),
    bar('2022-03-03', 3_000, 1_000_000),
    bar('2022-03-04', 3_050, 1_000_000),
  ];
  const jumps = unexplainedJumps(series);
  assert.equal(jumps.length, 1);
  assert.equal(jumps[0].sessionDate, '2022-03-03');
  assert.ok(jumps[0].move < -0.5);

  // A real split is explained, so it does not appear here.
  const split = [
    bar('2018-04-27', 2_650_000, 128_386_494),
    bar('2018-05-04', 53_000, 6_419_324_700),
  ];
  assert.deepEqual(unexplainedJumps(split), []);
});
