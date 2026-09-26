import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateFiveMinuteBars,
  parseIntradayBars,
} from '../src/trading/market-data.mjs';

const start = Date.parse('2026-09-26T00:00:00Z');
const regular = { start: start / 1000, end: (start + 3600_000) / 1000 };
const quote = (length = 6) => ({
  timestamp: Array.from({ length }, (_, index) => start / 1000 + index * 60),
  indicators: {
    quote: [
      {
        open: Array.from({ length }, (_, index) => 100 + index),
        high: Array.from({ length }, (_, index) => 102 + index),
        low: Array.from({ length }, (_, index) => 99 + index),
        close: Array.from({ length }, (_, index) => 101 + index),
        volume: Array.from({ length }, (_, index) => 10 + index),
      },
    ],
  },
});

test('intraday parser keeps only completed, valid regular-session minutes', () => {
  const bars = parseIntradayBars(quote(), regular, start + 5 * 60_000 + 30_000);
  assert.equal(bars.length, 5);
  assert.equal(bars[0].close, 101);
  assert.equal(bars.at(-1).close, 105);
});

test('five-minute aggregation requires every minute and preserves OHLCV', () => {
  const bars = parseIntradayBars(quote(), regular, start + 6 * 60_000);
  const five = aggregateFiveMinuteBars(
    bars,
    new Date(start).toISOString(),
  );
  assert.deepEqual(five, [
    {
      at: new Date(start).toISOString(),
      open: 100,
      high: 106,
      low: 99,
      close: 105,
      volume: 60,
    },
  ]);
  const missing = aggregateFiveMinuteBars(
    bars.filter((_, index) => index !== 2),
    new Date(start).toISOString(),
  );
  assert.deepEqual(missing, []);
});

test('invalid OHLC and negative volume are rejected rather than repaired', () => {
  const payload = quote(2);
  payload.indicators.quote[0].high[0] = 98;
  payload.indicators.quote[0].volume[1] = -1;
  assert.deepEqual(
    parseIntradayBars(payload, regular, start + 3 * 60_000),
    [],
  );
});
