import test from 'node:test';
import assert from 'node:assert/strict';
import {
  trendFollowing,
  judgeTrendRule,
  _test,
} from '../src/trading/index-trend.mjs';

const dateOf = (i) =>
  new Date(Date.parse('2020-01-01T00:00:00Z') + i * 86_400_000)
    .toISOString()
    .slice(0, 10);
const barsFrom = (closes) =>
  closes.map((close, i) => ({ date: dateOf(i), close }));

test('the rule never earns the move that produced its own signal', () => {
  // Flat at 100, a jump to 120 on day 205, a later rise to 130 on day 208.
  const closes = Array.from({ length: 210 }, (_, i) =>
    i < 205 ? 100 : i < 208 ? 120 : 130,
  );
  const run = trendFollowing(barsFrom(closes), {
    window: 200,
    costBps: 10,
    from: dateOf(202),
    to: dateOf(209),
  });
  const cost = 0.001;
  // Signal on close 205, traded on close 206: the 100 -> 120 jump is missed,
  // the 120 -> 130 rise afterwards is kept.
  assert.ok(
    Math.abs(run.strategy.totalReturn - ((1 - cost) * (130 / 120) - 1)) < 1e-12,
  );
  assert.ok(
    Math.abs(run.buyAndHold.totalReturn - ((1 - cost) * 1.3 - 1)) < 1e-12,
  );
  assert.equal(run.strategy.switches, 1);
  assert.equal(run.sessions, 8);
});

test('every switch pays its cost and a slow decline is left early', () => {
  // Up, then a steady slide below the average: one entry and one exit. A
  // one-day crash would hit the lagged rule in full; a slow bear market is the
  // case the rule exists for.
  const closes = [
    ...Array.from({ length: 201 }, (_, i) => 100 + i * 0.15),
    ...Array.from({ length: 60 }, (_, i) => 130 - i),
  ];
  const run = trendFollowing(barsFrom(closes), {
    window: 200,
    costBps: 50,
    from: dateOf(202),
    to: dateOf(closes.length - 1),
  });
  assert.equal(run.strategy.switches, 2);
  assert.ok(run.strategy.exposure > 0 && run.strategy.exposure < 1);
  assert.ok(run.strategy.maxDrawdown > run.buyAndHold.maxDrawdown);
});

test('a window without enough warm-up history is refused', () => {
  const closes = Array.from({ length: 150 }, () => 100);
  assert.throws(
    () =>
      trendFollowing(barsFrom(closes), {
        window: 200,
        from: dateOf(10),
        to: dateOf(149),
      }),
    /201개 이상/,
  );
});

test('drawdown is measured from the running peak', () => {
  assert.ok(Math.abs(_test.drawdown([1, 1.2, 0.9, 1.3]) + 0.25) < 1e-12);
  assert.equal(_test.drawdown([1, 1.1, 1.2]), 0);
});

test('the pass rule needs every pre-registered check', () => {
  const run = (strategy, hold) => ({
    strategy: {
      cagr: strategy[0],
      maxDrawdown: strategy[1],
      calmar: strategy[0] / -strategy[1],
    },
    buyAndHold: {
      cagr: hold[0],
      maxDrawdown: hold[1],
      calmar: hold[0] / -hold[1],
    },
  });
  const good = run([0.07, -0.2], [0.08, -0.5]);
  assert.equal(
    judgeTrendRule({ full: good, fullDoubleCost: good, halves: [good, good] })
      .passed,
    true,
  );
  const tooCostly = run([0.05, -0.2], [0.08, -0.5]);
  const verdict = judgeTrendRule({
    full: tooCostly,
    fullDoubleCost: tooCostly,
    halves: [good, good],
  });
  assert.equal(verdict.passed, false);
  assert.equal(verdict.checks[1].passed, false);
  const shallowHold = run([0.07, -0.2], [0.08, -0.25]);
  assert.equal(
    judgeTrendRule({
      full: shallowHold,
      fullDoubleCost: good,
      halves: [good, good],
    }).checks[0].passed,
    false,
  );
});

test('market features carry a 200-day average only with 200 closes', async () => {
  const { marketFeatures } = await import('../src/trading/features.mjs');
  const bars = (count) =>
    Array.from({ length: count }, (_, i) => ({
      date: dateOf(i),
      open: 100 + i,
      high: 101 + i,
      low: 99 + i,
      close: 100 + i,
      adjustedClose: 100 + i,
      volume: 1000,
    }));
  const long = marketFeatures(bars(250), 400);
  assert.ok(Math.abs(long.sma200 - (150 + 349) / 2) < 1e-9);
  assert.equal(marketFeatures(bars(120), 250).sma200, null);
});
