import test from 'node:test';
import assert from 'node:assert/strict';
import { marketFeatures } from '../src/trading/features.mjs';

test('the literature factors are computed on the definitions they were published with', () => {
  // 300 sessions rising 0.1% a day, so every horizon has a known answer.
  const bars = Array.from({ length: 300 }, (_, i) => {
    const close = 1000 * 1.001 ** i;
    return {
      date: `2022-${String((i % 12) + 1).padStart(2, '0')}-01`,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      adjustedClose: close,
      volume: 100_000,
      tradingValue: close * 100_000,
    };
  });
  const price = bars.at(-1).close;
  const f = marketFeatures(bars, price);

  // Twelve months ending one month ago: closes[-252] to closes[-22], 230 steps.
  assert.ok(Math.abs(f.momentum12m1 - (1.001 ** 230 - 1) * 100) < 0.01);
  // The excluded month is a separate number, not folded into the one above.
  assert.ok(Math.abs(f.reversal1m - (1.001 ** 21 - 1) * 100) < 0.01);
  assert.notEqual(f.momentum12m1, f.reversal1m);

  // A series that only rises sits near the top of its yearly range - not at 1,
  // because the range runs to the highest intraday high, which is above today's
  // close.
  assert.ok(f.high252Position > 0.9 && f.high252Position < 1);
  assert.ok(f.low252 < price);

  // A steady series has near-zero volatility on both windows.
  assert.ok(f.realizedVol60 >= 0 && f.realizedVol60 < 1);
  assert.notEqual(f.realizedVol60, f.realizedVol20);
});

test('a series too short for a yearly factor reports null rather than a partial window', () => {
  const bars = Array.from({ length: 80 }, (_, i) => {
    const close = 1000 + i;
    return {
      date: `2022-01-${String((i % 28) + 1).padStart(2, '0')}`,
      open: close,
      high: close,
      low: close,
      close,
      adjustedClose: close,
      volume: 1000,
      tradingValue: close * 1000,
    };
  });
  const f = marketFeatures(bars, bars.at(-1).close);
  assert.equal(f.momentum12m1, null);
  assert.equal(f.high252Position, null);
  assert.equal(f.low252, null);
  // Sixty sessions are available, so this one is not null.
  assert.ok(Number.isFinite(f.realizedVol60));
});
