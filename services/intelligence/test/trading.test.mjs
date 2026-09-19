import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceState,
  applyCommand,
  createState,
  DEFAULT_CONFIG,
  snapshotState,
  validateConfig,
} from '../src/trading/engine.mjs';

const now = Date.parse('2026-09-11T06:00:00Z');
const frame = (at, events = [], price = 100, quoteChanges = {}) => ({
  quotes: [
    {
      symbol: 'TEST',
      name: '가상 테스트',
      currency: 'USD',
      price,
      at: new Date(at).toISOString(),
      receivedAt: new Date(at).toISOString(),
      synthetic: true,
      tradable: true,
      availableQuantity: 1000,
      ...quoteChanges,
    },
  ],
  events,
});
const event = (id = 'test-event', changes = {}) => ({
  id,
  symbol: 'TEST',
  name: '가상 테스트',
  currency: 'USD',
  kind: '실적 개선',
  title: '가상 실적',
  surprisePct: 10,
  confirmed: true,
  synthetic: true,
  firstSeenAt: new Date(now).toISOString(),
  publishedAt: new Date(now).toISOString(),
  ...changes,
});
const buy = () =>
  advanceState(
    advanceState(createState(now), now, frame(now, [event()])),
    now + 5000,
    frame(now + 5000),
  );

test('event receipt cannot fill against the same-time quote; a later quote is required', () => {
  const received = advanceState(createState(now), now, frame(now, [event()]));
  assert.equal(received.orders.length, 0);
  const filled = advanceState(received, now + 5000, frame(now + 5000));
  assert.equal(filled.orders.length, 1);
  assert.equal(filled.orders[0].price, 100.08);
  assert.ok(
    Date.parse(filled.orders[0].filledAt) > Date.parse(event().firstSeenAt),
  );
});

test('cash, fees and realized P&L reconcile through a buy and full exit', () => {
  const bought = buy();
  const order = bought.orders[0];
  assert.equal(
    bought.accounts.USD.cash,
    10000 - order.price * order.quantity - order.fee,
  );
  const sold = advanceState(bought, now + 10000, frame(now + 10000, [], 110));
  assert.equal(sold.positions.length, 0);
  assert.equal(sold.orders[0].side, 'sell');
  assert.ok(
    Math.abs(sold.accounts.USD.cash - 10000 - sold.accounts.USD.realizedPnl) <
      0.001,
  );
  assert.equal(
    snapshotState(sold).accounts.find((account) => account.currency === 'USD')
      .pnl,
    sold.accounts.USD.realizedPnl,
  );
  assert.equal(sold.accounts.KRW.cash, 10000000);
});

test('duplicates do not produce another trade or pending event', () => {
  const state = advanceState(buy(), now + 10000, frame(now + 10000, [event()]));
  assert.equal(state.pending.length, 0);
  assert.equal(state.orders.length, 1);
});

test('stale, future, nontradable and mismatched-currency quotes cannot fill', () => {
  const received = advanceState(createState(now), now, frame(now, [event()]));
  for (const changes of [
    { at: new Date(now - 30000).toISOString() },
    { at: new Date(now + 10000).toISOString() },
    { receivedAt: new Date(now + 10000).toISOString() },
    { tradable: false },
    { synthetic: false },
    { price: NaN },
    { currency: 'KRW' },
    { availableQuantity: 0 },
  ]) {
    assert.equal(
      advanceState(received, now + 5000, frame(now + 5000, [], 100, changes))
        .orders.length,
      0,
    );
  }
});

test('unconfirmed, actual-news and missing-expectation events do not trade', () => {
  for (const changes of [
    { confirmed: false },
    { synthetic: false },
    { surprisePct: undefined },
    { firstSeenAt: new Date(now + 60000).toISOString() },
    { pricedIn: true },
  ]) {
    const received = advanceState(
      createState(now),
      now,
      frame(now, [event('test', changes)]),
    );
    assert.equal(
      advanceState(received, now + 5000, frame(now + 5000)).orders.length,
      0,
    );
  }
});

test('cash and position limits prevent excess allocation; quoted depth caps size', () => {
  const initial = createState(now);
  initial.config.allocationPct = 25;
  const received = advanceState(initial, now, frame(now, [event()]));
  const filled = advanceState(
    received,
    now + 5000,
    frame(now + 5000, [], 100, { availableQuantity: 2 }),
  );
  assert.equal(filled.positions[0].quantity, 2);
  assert.ok(filled.accounts.USD.cash >= 0);
  assert.ok(filled.positions[0].costBasis <= 2500);
});

test('stop loss closes a position and daily loss blocks subsequent new entries', () => {
  const state = buy();
  state.config.dailyLossPct = 0.5;
  const stopped = advanceState(
    state,
    now + 10000,
    frame(now + 10000, [event('new')], 90),
  );
  assert.equal(stopped.positions.length, 0);
  assert.equal(stopped.orders[0].reason, '손절 기준 도달');
  assert.equal(stopped.accounts.USD.blocked, true);
  const following = advanceState(
    stopped,
    now + 15000,
    frame(now + 15000, [], 90),
  );
  assert.equal(following.positions.length, 0);
  assert.match(following.events[0].reason, /손실 한도/);
});

test('a new market day resets the entry stop against the previous marks', () => {
  const initial = createState(now);
  initial.accounts.USD.blocked = true;
  const state = advanceState(initial, now + 86400000, frame(now + 86400000));
  assert.equal(state.accounts.USD.blocked, false);
});

test('exit costs crossing the daily stop prevent a same-step replacement buy', () => {
  let state = createState(now);
  Object.assign(state.config, {
    allocationPct: 25,
    feeBps: 5,
    slippageBps: 100,
    stopLossPct: 1,
    dailyLossPct: 0.5,
  });
  for (let tick = 1; tick <= 11; tick += 1)
    state = advanceState(state, now + tick * 5000);
  assert.equal(state.accounts.USD.blocked, true);
  assert.ok(
    !state.positions.some((position) => position.symbol === 'DEMO-US2'),
  );
  assert.ok(
    !state.orders.some(
      (order) => order.side === 'buy' && order.symbol === 'DEMO-US2',
    ),
  );
});

test('stop and pause retain cash, positions and prior orders', () => {
  const bought = buy();
  for (const action of ['pause', 'stop']) {
    const state = applyCommand(bought, { action }, now + 10000);
    assert.deepEqual(state.positions, bought.positions);
    assert.deepEqual(state.accounts, bought.accounts);
    assert.deepEqual(state.orders, bought.orders);
  }
});

test('settings reject malformed numbers and cannot change while running', () => {
  for (const patch of [
    { feeBps: NaN },
    { allocationPct: 26 },
    { maxPositions: 1.5 },
    { stopLossPct: null },
    { feeBps: '1' },
    { surprise: 5 },
  ])
    assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, ...patch }));
  const state = applyCommand(createState(now), { action: 'start' }, now);
  assert.throws(() =>
    applyCommand(state, { action: 'configure', config: DEFAULT_CONFIG }, now),
  );
  assert.throws(() => applyCommand(state, { action: 'step' }, now));
  assert.throws(() => applyCommand(state, { action: 'live' }, now));
});

test('long scenario run preserves solvency and bounded dashboard history', () => {
  let state = createState(now);
  for (let tick = 1; tick <= 400; tick += 1) {
    state = advanceState(state, now + tick * 5000);
    assert.ok(state.accounts.USD.cash >= 0 && state.accounts.KRW.cash >= 0);
    assert.ok(state.positions.length <= state.config.maxPositions);
    for (const account of snapshotState(state).accounts)
      assert.ok(Number.isFinite(account.equity));
  }
  assert.ok(state.orderCount > 10);
  assert.ok(state.orders.length <= 100);
  assert.ok(state.events.length <= 100);
  assert.ok(state.equityHistory.length <= 300);
});
