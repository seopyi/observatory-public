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
  establishBrokerPaperBaseline,
  expectedBrokerAccount,
  killSwitchReleaseBlockers,
  loadBrokerPaperBook,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  reconcileBrokerAccount,
  recordBrokerFill,
  recordBrokerPaperObservation,
  releaseKillSwitch,
  resolveUnknownBrokerCancellation,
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
      accountReadReady: true,
    },
    now,
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: intent.accountId,
      market: 'KR',
      currency: 'KRW',
      cash: 1_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    book,
    {
      accountId: intent.accountId,
      actor: 'test-operator',
      reason: 'clean test account',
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

void test('accepted orders retain KIS cancellation metadata', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-with-org', now + 2_000, {
    brokerOrgNo: '91234',
    market: 'KR',
    exchange: 'KRX',
  });
  assert.equal(order.brokerOrgNo, '91234');
  assert.equal(order.market, 'KR');
  assert.equal(order.exchange, 'KRX');
});

void test('domestic provisional settlement costs reconcile exact broker cash', () => {
  const book = readyBook();
  const oneShare = { ...intent, quantity: 1 };
  const { order } = planBrokerPaperOrder(book, oneShare, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-costed', now + 2_000);
  recordBrokerFill(
    book,
    order.clientOrderId,
    {
      executionId: 'broker-costed-fill',
      quantity: 1,
      price: 80_000,
      fee: 0,
      at: now + 3_000,
    },
    now + 3_000,
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: oneShare.accountId,
      market: 'KR',
      currency: 'KRW',
      cash: 919_970,
      settlementCostsToday: 30,
      positions: [{ symbol: oneShare.symbol, quantity: 1 }],
      openOrders: [],
      executions: [],
      observedAt: now + 4_000,
    },
    now + 4_000,
  );

  assert.equal(book.accountCosts['paper-krw'].cumulative, 30);
  assert.equal(expectedBrokerAccount(book, 'paper-krw').cash, 919_970);
});

void test('clientOrderId is deterministic and duplicate planning is idempotent', () => {
  const book = createBrokerPaperBook({ now });
  assert.equal(clientOrderId(intent), clientOrderId({ ...intent }));
  const first = planBrokerPaperOrder(book, intent, now);
  const second = planBrokerPaperOrder(book, intent, now + 1_000);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(book.orders.length, 1);
});

void test('submission fails closed until adapter, paper credentials, feed and reconciliation are ready', () => {
  const book = createBrokerPaperBook({ now });
  const { order } = planBrokerPaperOrder(book, intent, now);
  const result = beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  assert.equal(result.action, 'blocked');
  assert.ok(result.blockers.length >= 5);
  assert.equal(order.state, 'planned');
  assert.equal(book.liveExecution, false);
});

void test('response loss requires lookup and engages a durable account kill switch', () => {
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
  assert.match(
    killSwitchReleaseBlockers(
      restored,
      { scope: 'account', id: intent.accountId },
      now + 3_000,
    ).join(' '),
    /원인 불명 주문/,
  );
  assert.throws(
    () =>
      releaseKillSwitch(
        restored,
        {
          scope: 'account',
          id: intent.accountId,
          actor: 'operator-1',
          reason: '아직 확인하지 않고 해제 시도',
        },
        now + 3_000,
      ),
    /원인 불명 주문/,
  );
});

void test('server-side kill switch release requires fresh matching reconciliation', () => {
  const book = readyBook();
  engageKillSwitch(
    book,
    {
      scope: 'account',
      id: intent.accountId,
      reason: '대사 점검',
      actor: 'system',
    },
    now,
  );
  book.reconciliation[intent.accountId] = {
    accountId: intent.accountId,
    status: 'blocked',
    at: new Date(now).toISOString(),
    differences: [{ kind: 'cash' }],
  };
  assert.throws(
    () =>
      releaseKillSwitch(
        book,
        {
          scope: 'account',
          id: intent.accountId,
          actor: 'operator-1',
          reason: '화면을 우회한 해제 시도',
        },
        now + 1_000,
      ),
    /대사가 일치하지 않습니다/,
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
});

void test('strategy kill switch release requires recovered broker accounts', () => {
  const book = readyBook();
  engageKillSwitch(
    book,
    {
      scope: 'strategy',
      id: intent.strategyId,
      reason: '전략 손실 점검',
      actor: 'system',
    },
    now,
  );
  book.reconciliation[intent.accountId] = {
    accountId: intent.accountId,
    status: 'blocked',
    at: new Date(now).toISOString(),
    differences: [{ kind: 'cash' }],
  };
  assert.throws(
    () =>
      releaseKillSwitch(
        book,
        {
          scope: 'strategy',
          id: intent.strategyId,
          actor: 'operator-1',
          reason: '대사를 확인하지 않고 해제 시도',
        },
        now + 1_000,
      ),
    /대사가 일치하지 않습니다/,
  );
  book.reconciliation[intent.accountId] = {
    accountId: intent.accountId,
    status: 'matched',
    at: new Date(now + 2_000).toISOString(),
    differences: [],
  };
  releaseKillSwitch(
    book,
    {
      scope: 'strategy',
      id: intent.strategyId,
      actor: 'operator-1',
      reason: '최신 계좌 대사 일치를 확인함',
    },
    now + 2_000,
  );
  assert.equal(book.killSwitches.strategies[intent.strategyId].active, false);
});

void test('partial fills, a fill during cancel and duplicate executions reconcile exactly', () => {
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

void test('a fill reported after cancel confirmation is still applied without reopening the order', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-late-fill', now + 2_000);
  requestBrokerCancel(book, order.clientOrderId, now + 3_000);
  confirmBrokerCancel(book, order.clientOrderId, now + 4_000);
  recordBrokerFill(
    book,
    order.clientOrderId,
    { executionId: 'late-fill', quantity: 2, price: 80_000, fee: 5 },
    now + 5_000,
  );
  assert.equal(order.state, 'cancelled');
  assert.equal(order.filledQuantity, 2);
  assert.equal(order.remainingQuantity, 8);
});

void test('an ambiguous cancel can only be closed after a fresh broker-only open-order difference', () => {
  const book = readyBook();
  const { order } = planBrokerPaperOrder(book, intent, now);
  beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  acceptBrokerOrder(book, order.clientOrderId, 'broker-cancelled', now + 2_000);
  requestBrokerCancel(book, order.clientOrderId, now + 3_000);
  markBrokerOrderUnknown(
    book,
    order.clientOrderId,
    'cancel response lost',
    now + 4_000,
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: intent.accountId,
      market: 'KR',
      currency: 'KRW',
      cash: 1_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now + 5_000,
    },
    now + 5_000,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: {
        cash: 1_000_000,
        positions: [],
        openOrders: [order],
        executions: [],
      },
      broker: {
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [],
      },
    },
    now + 5_000,
  );
  resolveUnknownBrokerCancellation(
    book,
    {
      clientOrderId: order.clientOrderId,
      actor: 'operator-1',
      reason: 'fresh KIS open-order list confirms cancellation',
    },
    now + 6_000,
  );
  assert.equal(order.state, 'cancelled');
  assert.equal(
    book.audit.some((item) => item.type === 'unknown_cancel_resolved'),
    true,
  );
});

void test('an overfill blocks the account before raising the invariant error', () => {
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

void test('a connection loss engages a system switch that reconnecting cannot clear', () => {
  const book = readyBook();
  configureBrokerPaper(book, { brokerConnected: false }, now + 1_000);
  assert.equal(book.killSwitches.system.active, true);
  configureBrokerPaper(book, { brokerConnected: true }, now + 2_000);
  assert.equal(book.killSwitches.system.active, true);
});

void test('explicit connection recovery preserves an isolated account stop and never releases its mismatch', () => {
  const book = readyBook();
  configureBrokerPaper(book, { brokerConnected: false }, now + 1_000);
  configureBrokerPaper(book, { brokerConnected: true }, now + 2_000);
  book.reconciliation[intent.accountId].status = 'blocked';
  book.reconciliation[intent.accountId].differences = [{ kind: 'cash' }];
  const command = {
    scope: 'system',
    actor: 'operator',
    reason: 'connection recovered; account remains isolated',
  };
  assert.match(
    killSwitchReleaseBlockers(book, command, now + 3_000).join(' '),
    /대사가 일치하지/,
  );
  engageKillSwitch(
    book,
    {
      scope: 'account',
      id: intent.accountId,
      actor: 'system',
      reason: 'cash discrepancy',
    },
    now + 2_000,
  );
  assert.deepEqual(killSwitchReleaseBlockers(book, command, now + 3_000), []);
  assert.match(
    killSwitchReleaseBlockers(
      book,
      { scope: 'account', id: intent.accountId },
      now + 3_000,
    ).join(' '),
    /대사가 일치하지/,
  );
  assert.match(
    killSwitchReleaseBlockers(book, command, now + 121_000).join(' '),
    /2분 이내/,
  );
  const { order } = planBrokerPaperOrder(book, intent, now);
  order.state = 'unknown';
  assert.match(
    killSwitchReleaseBlockers(book, command, now + 3_000).join(' '),
    /원인 불명 주문/,
  );
  order.state = 'rejected';
  book.killSwitches.system.reason = 'operator risk review';
  assert.match(
    killSwitchReleaseBlockers(book, command, now + 3_000).join(' '),
    /대사가 일치하지/,
  );
  book.killSwitches.system.reason = 'broker paper 연결이 끊겼습니다.';
  releaseKillSwitch(book, command, now + 3_000);
  assert.equal(book.killSwitches.system.active, false);
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
  assert.equal(book.reconciliation[intent.accountId].status, 'blocked');
  assert.match(brokerPaperStatus(book).blockers.join(' '), /계좌 비상정지/);
});

void test('an account read loss blocks immediately and becomes durable after two consecutive failures', () => {
  const book = readyBook();
  configureBrokerPaper(
    book,
    {
      accountReadReady: false,
      accountErrorCode: 'KIS_TRANSPORT',
    },
    now + 1_000,
  );
  assert.equal(book.readiness.accountErrorCode, 'KIS_TRANSPORT');
  assert.equal(book.readiness.accountReadFailureStreak, 1);
  assert.equal(book.killSwitches.system, null);
  assert.match(brokerPaperStatus(book).blockers.join(' '), /계좌 읽기/);
  assert.match(
    killSwitchReleaseBlockers(book, { scope: 'system' }, now + 2_000).join(' '),
    /계좌 읽기/,
  );
  configureBrokerPaper(
    book,
    {
      accountReadReady: false,
      accountErrorCode: 'KIS_TRANSPORT',
    },
    now + 2_000,
  );
  assert.equal(book.readiness.accountReadFailureStreak, 2);
  assert.equal(book.killSwitches.system.active, true);
  assert.match(book.killSwitches.system.reason, /계좌 읽기.*2회 연속/);
  configureBrokerPaper(
    book,
    { accountReadReady: true, accountErrorCode: null },
    now + 3_000,
  );
  assert.equal(book.readiness.accountReadFailureStreak, 0);
  assert.equal(book.killSwitches.system.active, true);
});

void test('one transient account read failure recovers without a durable switch', () => {
  const book = readyBook();
  configureBrokerPaper(
    book,
    {
      accountReadReady: false,
      accountErrorCode: 'KIS_TRANSPORT',
    },
    now + 1_000,
  );
  configureBrokerPaper(
    book,
    { accountReadReady: true, accountErrorCode: null },
    now + 2_000,
  );
  assert.equal(book.readiness.accountReadFailureStreak, 0);
  assert.equal(book.killSwitches.system, null);
  assert.equal(brokerPaperStatus(book).submissionReady, true);
});

void test('reconciliation mismatch blocks the account and never auto-releases it', () => {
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

void test('reconciliation includes executions, not only cash, positions and open orders', () => {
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
      .sort((a, b) => a.localeCompare(b)),
    ['broker-only', 'fill-1'],
  );
  assert.equal(book.killSwitches.accounts[intent.accountId].active, true);
});

void test('KIS reconciliation can match broker IDs when the broker omits client IDs', () => {
  const book = readyBook();
  const result = reconcileBrokerAccount(
    book,
    {
      accountId: intent.accountId,
      internal: {
        cash: 1_000_000,
        positions: [],
        openOrders: [
          { clientOrderId: 'local-order', brokerOrderId: 'kis-order-1' },
        ],
        executions: [
          {
            executionId: 'kis-fill-1',
            clientOrderId: 'local-order',
            brokerOrderId: 'kis-order-1',
            quantity: 1,
            price: 80_000,
            fee: 0,
          },
        ],
      },
      broker: {
        cash: 1_000_000,
        positions: [],
        openOrders: [{ brokerOrderId: 'kis-order-1' }],
        executions: [
          {
            executionId: 'kis-fill-1',
            clientOrderId: null,
            brokerOrderId: 'kis-order-1',
            quantity: 1,
            price: 80_000,
            fee: 0,
          },
        ],
      },
    },
    now + 1_000,
  );
  assert.equal(result.status, 'matched');
  assert.deepEqual(result.differences, []);
});

void test('strategy, account and system kill switches all block new submissions', () => {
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

void test('kill switches still permit an explicit risk-reducing exit', () => {
  const book = readyBook();
  engageKillSwitch(
    book,
    { scope: 'system', reason: '신규 위험 중단', actor: 'system' },
    now,
  );
  const { order } = planBrokerPaperOrder(
    book,
    {
      ...intent,
      side: 'sell',
      leg: 'exit',
      quantity: 1,
      parentOrderId: 'entry-order',
    },
    now,
  );
  const result = beginBrokerSubmission(book, order.clientOrderId, now + 1_000);
  assert.equal(result.action, 'submit');
  assert.deepEqual(result.blockers, []);
  assert.equal(brokerPaperStatus(book).activeKillSwitches, 1);
});

void test('adapter contract refuses live environment and missing recovery methods', () => {
  assert.throws(
    () => validateBrokerPaperAdapter({ environment: 'live' }),
    /실계좌/,
  );
  assert.throws(
    () => validateBrokerPaperAdapter({ environment: 'paper' }),
    /기능 누락/,
  );
});

void test('equity history keeps only the latest complete valuation per local day', () => {
  const book = createBrokerPaperBook({ now });
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 900_000,
      positions: [{ symbol: '005930', quantity: 1, marketValue: 100_000 }],
      observedAt: '2026-09-28T01:00:00.000Z',
    },
    Date.parse('2026-09-28T01:00:00.000Z'),
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 900_000,
      positions: [{ symbol: '005930', quantity: 1, marketValue: 101_000 }],
      observedAt: '2026-09-28T06:00:00.000Z',
    },
    Date.parse('2026-09-28T06:00:00.000Z'),
  );
  assert.equal(book.equityHistory['paper-krw'].length, 1);
  assert.equal(book.equityHistory['paper-krw'][0].sessionDate, '2026-09-28');
  assert.equal(book.equityHistory['paper-krw'][0].equity, 1_001_000);
});

void test('a held position without broker market value is excluded from returns', () => {
  const book = createBrokerPaperBook({ now });
  const observation = recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 900_000,
      positions: [{ symbol: '005930', quantity: 1 }],
      observedAt: now,
    },
    now,
  );
  assert.equal(observation.valuationComplete, false);
  assert.equal(observation.equity, null);
  assert.deepEqual(book.equityHistory['paper-krw'], undefined);
});

void test('monthly broker return qualifies only after dense reconciled daily equity', () => {
  const book = readyBook();
  const septemberClose = Date.parse('2026-09-30T06:00:00.000Z');
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 1_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: septemberClose,
    },
    septemberClose,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: 'paper-krw',
      internal: {
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [],
      },
      broker: {
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [],
      },
    },
    septemberClose,
  );
  const octoberDays = [1, 2, 5, 7, 9, 12, 14, 16, 19, 21, 23, 26, 27, 28, 30];
  for (const [index, day] of octoberDays.entries()) {
    const observedAt = Date.parse(
      `2026-10-${String(day).padStart(2, '0')}T06:00:00.000Z`,
    );
    const cash = 1_001_000 + index * 1_000;
    recordBrokerPaperObservation(
      book,
      {
        accountId: 'paper-krw',
        market: 'KR',
        currency: 'KRW',
        cash,
        positions: [],
        openOrders: [],
        executions: [],
        observedAt,
      },
      observedAt,
    );
    reconcileBrokerAccount(
      book,
      {
        accountId: 'paper-krw',
        internal: { cash, positions: [], openOrders: [], executions: [] },
        broker: { cash, positions: [], openOrders: [], executions: [] },
      },
      observedAt,
    );
  }
  const performance = brokerPaperStatus(
    book,
    Date.parse('2026-11-01T06:00:00.000Z'),
  ).performance;
  const account = performance.accounts.find(
    (item) => item.accountId === 'paper-krw',
  );
  assert.equal(account.qualifiedMonthCount, 1);
  assert.equal(account.latestQualifiedMonth.month, '2026-10');
  assert.equal(account.latestQualifiedMonth.observedDays, 15);
  assert.ok(Math.abs(account.latestQualifiedMonth.returnPct - 1.5) < 1e-9);
  assert.equal(performance.qualifiedMonths, 1);
});

void test('weekend balance repeats never satisfy monthly observation coverage', () => {
  const book = readyBook();
  const dates = [
    '2026-09-30',
    '2026-10-01',
    '2026-10-03',
    '2026-10-04',
    '2026-10-10',
    '2026-10-11',
    '2026-10-17',
    '2026-10-18',
    '2026-10-24',
    '2026-10-25',
    '2026-10-30',
    '2026-10-31',
  ];
  for (const sessionDate of dates) {
    const observedAt = Date.parse(`${sessionDate}T06:00:00.000Z`);
    recordBrokerPaperObservation(
      book,
      {
        accountId: 'paper-krw',
        market: 'KR',
        currency: 'KRW',
        cash: 1_000_000,
        positions: [],
        openOrders: [],
        executions: [],
        observedAt,
      },
      observedAt,
    );
    reconcileBrokerAccount(
      book,
      {
        accountId: 'paper-krw',
        internal: {
          cash: 1_000_000,
          positions: [],
          openOrders: [],
          executions: [],
        },
        broker: {
          cash: 1_000_000,
          positions: [],
          openOrders: [],
          executions: [],
        },
      },
      observedAt,
    );
  }
  const month = brokerPaperStatus(
    book,
    Date.parse('2026-11-01T06:00:00.000Z'),
  ).performance.accounts.find(
    (item) => item.accountId === 'paper-krw',
  ).latestCompletedMonth;
  assert.equal(month.qualified, false);
  assert.equal(month.observedDays, 2);
  assert.match(month.reasons.join(' '), /평일 관측이 15일 미만/);
});
