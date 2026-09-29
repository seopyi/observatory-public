import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMarket } from '../src/trading/allocation.mjs';
import {
  ALLOCATION_PAPER,
  allocationPaperView,
  confirmedMonthEnds,
} from '../src/trading/allocation-paper.mjs';

const weekdays = (from, to) => {
  const dates = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000) {
    const day = new Date(at).getUTCDay();
    if (day !== 0 && day !== 6)
      dates.push(new Date(at).toISOString().slice(0, 10));
  }
  return dates;
};
const marketTo = (to, spy = () => 500) => {
  const dates = weekdays('2024-06-03', to);
  const series = (symbol, price) =>
    dates.map((date, index) => ({
      symbol,
      date,
      adjustedClose: price(index, date),
    }));
  return buildMarket([
    ...series('SPY', spy),
    ...series('IEF', () => 95),
    ...series('TLT', () => 90),
    ...series('GLD', () => 250),
    ...series('^KS11', () => 3000),
    ...series('KRW=X', () => 1400),
  ]);
};

void test('the newest price date is not a month-end until the month is over', () => {
  const market = marketTo('2026-09-29');
  assert.equal(market.monthEnds.at(-1), '2026-09-29');
  assert.equal(confirmedMonthEnds(market, '2026-09-29').at(-1), '2026-08-31');
  assert.equal(confirmedMonthEnds(market, '2026-10-01').at(-1), '2026-09-29');
});

void test('before the start every account waits and the order sheet still prices the target', () => {
  const view = allocationPaperView(marketTo('2026-09-29'), {
    amount: 1_000_000,
    today: '2026-09-29',
  });
  assert.equal(view.chosen, 'A4');
  assert.deepEqual(
    view.accounts.map((item) => [item.id, item.status]),
    [
      ['A4', 'waiting'],
      ['B3', 'waiting'],
      ['B1', 'waiting'],
    ],
  );
  assert.deepEqual(view.target, { SPY: 0.25, TLT: 0.25, GLD: 0.25 });
  const spy = view.orders.lines.find((line) => line.symbol === 'SPY');
  assert.equal(spy.won, 250_000);
  assert.ok(Math.abs(spy.usd - 250_000 / 1400) < 1e-9);
  assert.ok(Math.abs(spy.shares - 250_000 / 1400 / 500) < 1e-12);
  assert.equal(view.orders.cash, 250_000);
});

void test('after the start the accounts replay from the first fill and report drift', () => {
  // SPY rises 10% from the second tracked session on.
  const market = marketTo('2026-10-15', (index, date) =>
    date > '2026-10-01' ? 550 : 500,
  );
  const view = allocationPaperView(market, { today: '2026-10-15' });
  const [chosen, sixtyForty, spy] = view.accounts;
  assert.equal(chosen.status, 'tracking');
  assert.equal(chosen.since, '2026-10-01');
  assert.equal(chosen.asOf, '2026-10-15');
  assert.ok(
    Math.abs(chosen.returnPct - (0.25 * 10 - 0.75 * 0.35 + 0.25 * 0.08)) < 0.05,
  );
  assert.ok(chosen.weights.SPY > 0.25);
  assert.ok(spy.returnPct > sixtyForty.returnPct);
  assert.equal(view.lastSignal, '2026-09-30');
});

void test('the order amount is clamped to a sane range', () => {
  const market = marketTo('2026-09-29');
  assert.equal(
    allocationPaperView(market, { amount: 5, today: '2026-09-29' }).orders
      .amount,
    ALLOCATION_PAPER.minAmount,
  );
  assert.equal(
    allocationPaperView(market, { amount: Number.NaN, today: '2026-09-29' })
      .orders.amount,
    ALLOCATION_PAPER.minAmount,
  );
});
