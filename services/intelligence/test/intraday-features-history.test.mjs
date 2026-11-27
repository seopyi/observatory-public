import test from 'node:test';
import assert from 'node:assert/strict';
import {
  additionalIntradayHypotheses,
  intradayFeatures,
} from '../src/trading/intraday-strategies.mjs';

const start = Date.parse('2026-10-06T00:00:00Z');
const pullbackBars = () => {
  const closes = [
    ...Array(40).fill(1100),
    ...Array.from({ length: 21 }, (_, i) => 1000 + i),
  ];
  const bars = closes.map((close, i) => ({
    at: new Date(start + i * 60_000).toISOString(),
    open: close - 1,
    high: close + 1,
    low: close - 2,
    close,
    volume: 100_000,
  }));
  Object.assign(bars.at(-2), {
    open: 1018,
    high: 1020,
    low: 1014,
    close: 1018,
  });
  Object.assign(bars.at(-1), {
    open: 1018,
    high: 1021,
    low: 1018,
    close: 1020,
    volume: 200_000,
  });
  return bars;
};

test('EMA retains session history so a rebound below a falling EMA20 is not an uptrend pullback', () => {
  const bars = pullbackBars();
  const features = intradayFeatures(bars);
  assert.ok(Math.abs(features.fast - 1016.8084540638697) < 1e-9);
  assert.ok(Math.abs(features.slow - 1023.9215726963101) < 1e-9);
  assert.ok(features.fast < features.slow);
  assert.ok(features.slow < features.previousSlow);
  assert.equal(
    additionalIntradayHypotheses(bars).some(
      (row) => row.strategyId === 'intraday-ema-pullback',
    ),
    false,
  );

  // The other indicators keep their documented recent windows.
  const recent = intradayFeatures(bars.slice(-21));
  for (const key of [
    'atr14',
    'rsi14',
    'mean20',
    'deviation20',
    'rvol',
    'support',
    'resistance',
    'return20Pct',
  ])
    assert.equal(features[key], recent[key], key);
});

test('EMA restarts after a historical minute gap instead of carrying a trend across missing bars', () => {
  const bars = pullbackBars().filter((_, i) => i !== 39);
  const features = intradayFeatures(bars);
  const uninterrupted = intradayFeatures(bars.slice(-21));
  for (const key of ['fast', 'previousFast', 'slow', 'previousSlow'])
    assert.equal(features[key], uninterrupted[key], key);
  assert.ok(
    additionalIntradayHypotheses(bars).some(
      (row) => row.strategyId === 'intraday-ema-pullback',
    ),
  );
});

test('invalid historical OHLC breaks EMA continuity and invalid recent OHLC still rejects the signal', () => {
  const bars = pullbackBars();
  bars[39].high = bars[39].low - 1;
  const features = intradayFeatures(bars);
  const uninterrupted = intradayFeatures(bars.slice(-21));
  assert.equal(features.slow, uninterrupted.slow);
  assert.equal(features.fast, uninterrupted.fast);

  bars.at(-1).volume = -1;
  assert.equal(intradayFeatures(bars), null);
});
