import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  brokerPaperStatus,
  clientOrderId,
  configureBrokerPaper,
  confirmBrokerCancel,
  createBrokerPaperBook,
  engageKillSwitch,
  loadBrokerPaperBook,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  reconcileBrokerAccount,
  recordBrokerFill,
  releaseKillSwitch,
  requestBrokerCancel,
  validateBrokerPaperAdapter,
} from '../src/trading/broker-paper.mjs';

const now = Date.parse('2026-09-26T01:00:00Z');
const intent = {
  session: '2026-09-26',
  accountId: 'paper-krw',
  strategyId: 'breakout',
  symbol: '005930.KS',
  side: 'buy',
  signalAt: '2026-09-26T00:59:00.000Z',
  quoteAt: '2026-09-26T00:59:01.000Z',
  quantity: 10,
  orderType: 'limit',
  limitPrice: 80_000,
};

const readyBook = () => {
  const book = createBrokerPaperBook({ now });
  configureBrokerPaper(
    book,
    {
      adapterId: 'fake-paper',
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
    },
    now,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: { cash: 1_000_000, positions: [], openOrders: [] },
      broker: { cash: 1_000_000, positions: [], openOrders: [] },
    },
    now,
  );
  return book;
};

test('clientOrderId is deterministic and duplicate planning is idempotent', () => {
  const book = createBrokerPaperBook({ now });
  assert.equal(clientOrderId(intent), clientOrderId({ ...intent }));
  const first = planBrokerPaperOrder(book, intent, now);
  const second = planBrokerPaperOrder(book, intent, now + 1_000);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(book.orders.length, 1);
});

test('submission fails closed until adapter, paper credentials, feed and reconciliation are ready', () => {
  const book = createBrokerPaperBook({ now });
  const { order } = planBrokerPaperOrder(book, intent, now);
  const result = beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  assert.equal(result.action, 'blocked');
  assert.ok(result.blockers.length >= 5);
  assert.equal(order.state, 'planned');
  assert.equal(book.liveExecution, false);
});

test('response loss requires lookup and engages a durable account kill switch', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  assert.equal(
    beginBrokerSubmission(book, order.clientOrderId, now + 1_000).action,
    'submit',
  );
  markBrokerOrderUnknown(book, order.clientOrderId, 'timeout', now + 2_000);
  assert.equal(order.state, 'unknown');
  assert.equal(
    beginBrokerSubmission(book, order.clientOrderId, now + 3_000).action,
    'lookup_required',
  );
  const restored = loadBrokerPaperBook(JSON.parse(JSON.stringify(book)));
  assert.equal(restored.killSwitches.accounts[intent.accountId].active, true);
  assert.equal(restored.liveExecution, false);
});

test('partial fills, a fill during cancel and duplicate executions reconcile exactly', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-1', now + 2_000);
  const first = recordBrokerFill(
    book,
    order.clientOrderId,
    { executionId: 'fill-1', quantity: 4, price: 79_900, fee: 10 },
    now + 3_000,
  );
  assert.equal(first.order.state, 'partially_filled');
  assert.equal(first.order.remainingQuantity, 6);
  assert.equal(
    recordBrokerFill(
      book,
      order.clientOrderId,
      { executionId: 'fill-1', quantity: 4, price: 79_900, fee: 10 },
      now + 3_500,
    ).created,
    false,
  );
  requestBrokerCancel(book, order.clientOrderId, now + 4_000);
  recordBrokerFill(
    book,
    order.clientOrderId,
    { executionId: 'fill-2', quantity: 2, price: 80_000, fee: 5 },
    now + 5_000,
  );
  assert.equal(order.state, 'cancel_pending');
  confirmBrokerCancel(book, order.clientOrderId, now + 6_000);
  assert.equal(order.state, 'cancelled');
  assert.equal(order.filledQuantity, 6);
  assert.equal(order.remainingQuantity, 4);
  assert.equal(order.fees, 15);
});

test('an overfill blocks the account before raising the invariant error', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-overfill', now + 2_000);
  assert.throws(
    () =>
      recordBrokerFill(
        book,
        order.clientOrderId,
        { executionId: 'too-much', quantity: 11, price: 80_000 },
        now + 3_000,
      ),
    /신규 주문을 차단/,
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
});

test('a connection loss engages a system switch that reconnecting cannot clear', () => {
  const book = readyBook();
  configureBrokerPaper(book, { brokerConnected: false }, now + 1_000);
  assert.equal(book.killSwitches.system.active, true);
  configureBrokerPaper(book, { brokerConnected: true }, now + 2_000);
  assert.equal(book.killSwitches.system.active, true);
});

test('reconciliation mismatch blocks the account and never auto-releases it', () => {
  const book = readyBook();
  const result = reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: { cash: 1_000_000, positions: [], openOrders: [] },
      broker: {
        cash: 999_000,
        positions: [{ symbol: 'UNEXPECTED', quantity: 1 }],
        openOrders: [],
      },
    },
    now + 1_000,
  );
  assert.equal(result.status, 'blocked');
  assert.equal(result.differences.length, 2);
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
  reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: { cash: 1_000_000, positions: [], openOrders: [] },
      broker: { cash: 1_000_000, positions: [], openOrders: [] },
    },
    now + 2_000,
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
  releaseKillSwitch(
    book,
    {
      scope: 'account',
      id: intent.accountId,
      actor: 'operator-1',
      reason: '대사 일치와 외부 주문 부재를 직접 확인함',
    },
    now + 3_000,
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, false);
});

test('reconciliation includes executions, not only cash, positions and open orders', () => {
  const book = readyBook();
  const result = reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: {
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [
          {
            executionId: 'fill-1',
            clientOrderId: 'order-1',
            quantity: 2,
            price: 80_000,
            fee: 5,
          },
        ],
      },
      broker: {
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [
          {
            executionId: 'fill-1',
            clientOrderId: 'order-1',
            quantity: 1,
            price: 80_000,
            fee: 5,
          },
          {
            executionId: 'broker-only',
            clientOrderId: 'outside-order',
            quantity: 1,
            price: 79_000,
            fee: 2,
          },
        ],
      },
    },
    now + 1_000,
  );
  assert.equal(result.status, 'blocked');
  assert.deepEqual(
    result.differences
      .filter((item) => item.kind === 'execution')
      .map((item) => item.executionId)
      .sort(),
    ['broker-only', 'fill-1'],
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
});

test('strategy, account and system kill switches all block new submissions', () => {
  const book = readyBook();
  engageKillSwitch(
    book,
    { scope: 'strategy', id: intent.strategyId, reason: '손실 한도' },
    now,
  );
  const { order } = planBrokerPaperOrder(book, intent, now);
  const result = beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  assert.equal(result.action, 'blocked');
  assert.match(result.blockers.join(' '), /전략 비상정지/);
  assert.equal(brokerPaperStatus(book).activeKillSwitches, 1);
});

test('adapter contract refuses live environment and missing recovery methods', () => {
  assert.throws(
    () => validateBrokerPaperAdapter({ environment: 'live' }),
    /실계좌/,
  );
  assert.throws(
    () => validateBrokerPaperAdapter({ environment: 'paper' }),
    /기능 누락/,
  );
});
