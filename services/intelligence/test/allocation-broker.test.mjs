import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOCATION_BROKER,
  allocationHoldings,
  allocationLimitPrice,
  planAllocationRebalance,
} from '../src/trading/allocation-broker.mjs';

// Prices seen on 2026-09-30 for the four sleeves.
const quotes = {
  360750: { price: 25_825 },
  476760: { price: 8_355 },
  411060: { price: 25_570 },
  357870: { price: 58_130 },
};
const empty = () => allocationHoldings({ orders: [], executions: [] });

const order = (symbol, side, clientOrderId, state = 'filled') => ({
  clientOrderId,
  strategyId: ALLOCATION_BROKER.strategyId,
  symbol,
  side,
  state,
  remainingQuantity: 0,
});
const fill = (clientOrderId, quantity, price, fee = 0) => ({
  executionId: `x-${clientOrderId}-${quantity}`,
  clientOrderId,
  quantity,
  price,
  fee,
});

test('the four sleeves are unhedged Korean ETFs that add up to the whole book', () => {
  const codes = ALLOCATION_BROKER.sleeves.map((sleeve) => sleeve.symbol);
  assert.deepEqual(codes, ['360750.KS', '476760.KS', '411060.KS', '357870.KS']);
  assert.ok(ALLOCATION_BROKER.sleeves.every((sleeve) => !/\(H\)/.test(sleeve.name)));
  assert.equal(
    ALLOCATION_BROKER.sleeves.reduce((sum, sleeve) => sum + sleeve.weight, 0),
    1,
  );
  assert.equal(ALLOCATION_BROKER.budgetKrw, 1_000_000);
});

test('limit prices land on a valid KRX tick on the marketable side', () => {
  assert.equal(allocationLimitPrice('buy', 25_825), 25_850);
  assert.equal(allocationLimitPrice('sell', 25_825), 25_800);
  assert.equal(allocationLimitPrice('buy', 8_355), 8_360);
  assert.equal(allocationLimitPrice('sell', 8_355), 8_350);
  assert.equal(allocationLimitPrice('buy', 58_100), 58_100);
  assert.equal(allocationLimitPrice('buy', 0), null);
});

test('the first funding buys every sleeve within the budget and near target', () => {
  const plan = planAllocationRebalance({ holdings: empty(), quotes });
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.orders.every((item) => item.side === 'buy'));
  assert.equal(plan.orders.length, 4);
  assert.ok(plan.spend <= ALLOCATION_BROKER.budgetKrw);
  assert.ok(plan.cashAfter >= 0);
  // Whole shares of 8k-58k won in a 1M book: every sleeve within 6%p of 25%.
  for (const item of plan.orders) {
    const weight = (item.quantity * item.limitPrice) / ALLOCATION_BROKER.budgetKrw;
    assert.ok(Math.abs(weight - 0.25) < 0.06, `${item.name} ${weight}`);
    assert.equal(item.reason, '첫 매수');
  }
  // Leftover cash is smaller than the cheapest share that would still help.
  assert.ok(plan.cashAfter < 58_130);
});

test('holdings are rebuilt only from the allocation\'s own fills', () => {
  const book = {
    orders: [
      order('360750.KS', 'buy', 'a'),
      order('476760.KS', 'buy', 'b'),
      order('476760.KS', 'sell', 'c'),
      { ...order('005930.KS', 'buy', 'other'), strategyId: 'broker-paper-rehearsal' },
    ],
    executions: [
      fill('a', 9, 25_850, 30),
      fill('b', 30, 8_360),
      fill('c', 2, 8_400),
      fill('other', 1, 272_500),
    ],
  };
  const holdings = allocationHoldings(book);
  assert.deepEqual(holdings.positions, { 360750: 9, 476760: 28 });
  assert.equal(
    holdings.cash,
    1_000_000 - 9 * 25_850 - 30 - 30 * 8_360 + 2 * 8_400,
  );
  assert.equal(holdings.openOrders.length, 0);
});

test('an unfinished allocation order blocks any new plan', () => {
  const book = {
    orders: [order('360750.KS', 'buy', 'a', 'accepted')],
    executions: [],
  };
  const plan = planAllocationRebalance({
    holdings: allocationHoldings(book),
    quotes,
  });
  assert.equal(plan.orders.length, 0);
  assert.match(plan.blockers[0], /끝나지 않은 주문/);
});

test('a missing quote or a foreign holding blocks the plan instead of guessing', () => {
  const missing = planAllocationRebalance({
    holdings: empty(),
    quotes: { ...quotes, 411060: undefined },
  });
  assert.equal(missing.orders.length, 0);
  assert.match(missing.blockers.join(' '), /ACE KRX금현물/);

  const foreign = empty();
  foreign.positions = { '005930': 1 };
  const blocked = planAllocationRebalance({ holdings: foreign, quotes });
  assert.match(blocked.blockers.join(' '), /005930/);
});

test('drift inside the band is left alone; outside it, sells come before buys', () => {
  const balanced = {
    ...empty(),
    orderCount: 4,
    positions: { 360750: 9, 476760: 29, 411060: 9, 357870: 4 },
  };
  balanced.cash =
    1_000_000 - (9 * 25_825 + 29 * 8_355 + 9 * 25_570 + 4 * 58_130);
  const still = planAllocationRebalance({ holdings: balanced, quotes });
  assert.deepEqual(still.blockers, []);
  assert.equal(still.orders.length, 0);

  // S&P doubles: it is now far over target and the others are under.
  const moved = planAllocationRebalance({
    holdings: balanced,
    quotes: { ...quotes, 360750: { price: 51_650 } },
  });
  assert.equal(moved.orders[0].side, 'sell');
  assert.equal(moved.orders[0].symbol, '360750.KS');
  assert.ok(moved.orders.slice(1).every((item) => item.side === 'buy'));
  assert.ok(moved.cashAfter >= 0);

  const sellOnly = planAllocationRebalance({
    holdings: balanced,
    quotes: { ...quotes, 360750: { price: 51_650 } },
    phase: 'sell',
  });
  assert.ok(sellOnly.orders.every((item) => item.side === 'sell'));
});

test('buys never spend more than the allocation\'s own cash', () => {
  const poor = { ...empty(), cash: 30_000 };
  const plan = planAllocationRebalance({ holdings: poor, quotes });
  assert.ok(plan.spend <= 30_000);
  assert.ok(plan.orders.every((item) => item.limitPrice * item.quantity <= 30_000));
});
