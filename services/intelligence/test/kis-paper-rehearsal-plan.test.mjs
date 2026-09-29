import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertFreshDomesticTradingMinute,
  assertOneShareRehearsalWindow,
  planOneSharePaperRehearsal,
} from '../src/trading/kis-paper-rehearsal-plan.mjs';

const buy = {
  accountId: 'paper-krw',
  strategyId: 'broker-paper-rehearsal',
  symbol: '005930.KS',
  side: 'buy',
  filledQuantity: 1,
  sourceTradeId: 'rehearsal-owned-position',
  brokerOrderId: 'paper-buy-1',
};
const matched = { status: 'matched' };

test('an identified one-share holding resumes only the exit path', () => {
  const plan = planOneSharePaperRehearsal({
    positions: [{ symbol: '005930', quantity: 1 }],
    openOrders: [],
    reconciliation: matched,
    orders: [buy],
  });
  assert.equal(plan.mode, 'recover_exit');
  assert.equal(plan.sourceTradeId, buy.sourceTradeId);
  assert.equal(plan.existingBuy.brokerOrderId, buy.brokerOrderId);
});

test('a completed rehearsal cannot start a second buy', () => {
  const plan = planOneSharePaperRehearsal({
    positions: [],
    openOrders: [],
    reconciliation: matched,
    orders: [buy],
  });
  assert.equal(plan.mode, 'completed');
  assert.equal(plan.sourceTradeId, buy.sourceTradeId);
});

test('only a clean matched account without rehearsal history can start', () => {
  const plan = planOneSharePaperRehearsal({
    positions: [],
    openOrders: [],
    reconciliation: matched,
    orders: [],
  });
  assert.equal(plan.mode, 'start');
  assert.equal(plan.existingBuy, null);
});

test('unrelated exposure, open orders, excess quantity and mismatches fail closed', () => {
  const cases = [
    {
      positions: [{ symbol: '000660', quantity: 1 }],
      openOrders: [],
      reconciliation: matched,
      orders: [buy],
    },
    {
      positions: [],
      openOrders: [{ brokerOrderId: 'external' }],
      reconciliation: matched,
      orders: [buy],
    },
    {
      positions: [{ symbol: '005930', quantity: 2 }],
      openOrders: [],
      reconciliation: matched,
      orders: [buy],
    },
    {
      positions: [{ symbol: '005930', quantity: 1 }],
      openOrders: [],
      reconciliation: { status: 'mismatch' },
      orders: [buy],
    },
  ];
  for (const state of cases)
    assert.throws(() => planOneSharePaperRehearsal(state), /정확히 식별된 1주/);
});

test('the one-share rehearsal is limited to the Korean weekday safety window', () => {
  assert.doesNotThrow(() =>
    assertOneShareRehearsalWindow(Date.parse('2026-09-28T00:05:00Z')),
  );
  assert.doesNotThrow(() =>
    assertOneShareRehearsalWindow(Date.parse('2026-09-28T06:20:59Z')),
  );
  assert.throws(
    () => assertOneShareRehearsalWindow(Date.parse('2026-09-28T00:04:59Z')),
    /09:05~15:20/,
  );
  assert.throws(
    () => assertOneShareRehearsalWindow(Date.parse('2026-09-28T06:21:00Z')),
    /09:05~15:20/,
  );
  assert.throws(
    () => assertOneShareRehearsalWindow(Date.parse('2026-09-27T03:00:00Z')),
    /주말/,
  );
});

test('only a current KIS domestic minute can authorize the rehearsal', () => {
  const now = Date.parse('2026-09-28T05:00:00Z');
  assert.doesNotThrow(() =>
    assertFreshDomesticTradingMinute(
      new Date(now - 180_000).toISOString(),
      now,
    ),
  );
  assert.doesNotThrow(() =>
    assertFreshDomesticTradingMinute(new Date(now + 30_000).toISOString(), now),
  );
  assert.throws(
    () =>
      assertFreshDomesticTradingMinute(
        new Date(now - 180_001).toISOString(),
        now,
      ),
    /최근 3분/,
  );
  assert.throws(
    () =>
      assertFreshDomesticTradingMinute(
        new Date(now + 30_001).toISOString(),
        now,
      ),
    /최근 3분/,
  );
  assert.throws(
    () => assertFreshDomesticTradingMinute('not-a-date', now),
    /최근 3분/,
  );
});
