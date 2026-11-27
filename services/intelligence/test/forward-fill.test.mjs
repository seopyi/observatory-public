import test from 'node:test';
import assert from 'node:assert/strict';
import {
  benchmarkLevelAt,
  completedMinute,
  firstEntryMinute,
  entryObservation,
  planFromMarketPrice,
} from '../src/trading/forward-fill.mjs';

const now = Date.parse('2026-09-30T01:03:00Z');
const iso = (at) => new Date(at).toISOString();
const bar = (at, patch = {}) => ({
  at: iso(at),
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  ...patch,
});
const plan = {
  entryPrice: 100,
  stopPrice: 95,
  initialRisk: 5,
  targetPrice: 110,
  cost: { slippageBps: 0 },
};

test('a delayed source quote never permits an entry before the actual decision', () => {
  const row = { marketAt: iso(now - 180_000), createdAt: iso(now - 90_000) };
  const early = bar(now - 120_000);
  const later = bar(now - 60_000);
  assert.equal(
    firstEntryMinute(row, { intraday: { oneMinute: [later, early] } }, now),
    later,
  );
  assert.equal(
    firstEntryMinute(
      { ...row, createdAt: null },
      { intraday: { oneMinute: [later] } },
      now,
    ),
    null,
  );
});

test('only completed and internally consistent minutes can authorize a fill', () => {
  assert.equal(completedMinute(bar(now - 60_000), now), true);
  for (const invalid of [
    bar(now - 59_999),
    bar(now + 60_000),
    bar(now - 60_000, { high: 98 }),
    bar(now - 60_000, { low: 103 }),
    bar(now - 60_000, { close: Infinity }),
  ])
    assert.equal(completedMinute(invalid, now), false);
});

test('invalid or inverted risk plans and costs cannot be repriced into trades', () => {
  for (const patch of [
    { stopPrice: 105 },
    { targetPrice: 90 },
    { initialRisk: 0 },
    { initialRisk: Infinity },
    { initialRisk: 6 },
    { entryMarketPrice: -100 },
    { cost: { slippageBps: -10 } },
    { cost: { feeBps: NaN } },
  ])
    assert.equal(planFromMarketPrice({ ...plan, ...patch }, 102, 'USD'), null);
  const filled = planFromMarketPrice(plan, 102, 'USD');
  assert.equal(filled.entryMarketPrice, 102);
  assert.ok(Math.abs(filled.initialRisk - 5.1) < 1e-9);
});

test('a benchmark close is unavailable inside its unfinished minute', () => {
  const index = {
    intraday: { oneMinute: [bar(now - 60_000, { open: 1000, close: 1100 })] },
  };
  assert.deepEqual(benchmarkLevelAt(index, iso(now - 30_000)), {
    level: 1000,
    at: iso(now - 60_000),
  });
  assert.deepEqual(benchmarkLevelAt(index, iso(now)), {
    level: 1100,
    at: iso(now),
  });
});

test('the benchmark prefers the newest known observation, including the new minute open', () => {
  const index = {
    at: iso(now - 30_000),
    price: 1050,
    intraday: {
      oneMinute: [
        bar(now - 120_000, { close: 1010 }),
        bar(now, { open: 1060, close: 1200 }),
      ],
    },
  };
  assert.equal(benchmarkLevelAt(index, iso(now - 20_000)).level, 1050);
  assert.equal(benchmarkLevelAt(index, iso(now)).level, 1060);
  assert.equal(benchmarkLevelAt(index, iso(now + 16 * 60_000 + 1)), null);
});

test('entry observation uses the current price and decision time, not a historical open', () => {
  const row = { createdAt: iso(now - 180_000), marketAt: iso(now - 240_000) };
  const stock = {
    state: 'ready',
    price: 108,
    at: iso(now - 1000),
    intraday: { oneMinute: [bar(now - 120_000, { open: 100 })] },
  };
  assert.deepEqual(entryObservation(row, stock, now), {
    price: 108,
    at: iso(now),
    marketAt: stock.at,
  });
  for (const patch of [
    { state: 'stale' },
    { at: iso(now + 1) },
    { at: iso(now - 181_000) },
    { price: Infinity },
  ])
    assert.equal(entryObservation(row, { ...stock, ...patch }, now), null);
});
