import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  configureBrokerPaper,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  recordBrokerPaperObservation,
} from '../src/trading/broker-paper.mjs';
import {
  collectBrokerPaperAccountSnapshots,
  refreshBrokerPaperAccounts,
} from '../src/trading/broker-paper-runtime.mjs';

const start = Date.parse('2026-09-26T01:00:00Z');
const target = [
  {
    accountId: 'paper-krw',
    market: 'KR',
    currency: 'KRW',
    exchange: 'KRX',
  },
];

function readyBook() {
  const book = createBrokerPaperBook({ now: start });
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
    start,
  );
  return book;
}

function fakeAdapter(snapshot) {
  return {
    environment: 'paper',
    getQuote: async () => ({ price: 80_000 }),
    getMarketStatus: async () => ({ verified: true, open: true }),
    getAccount: async () => ({
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: snapshot.cash,
      positions: snapshot.positions,
    }),
    listOpenOrders: async () => snapshot.openOrders,
    listExecutions: async () => snapshot.executions,
    submitOrder: async () => ({}),
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    health: async () => ({ ok: true }),
  };
}

void test('execution reconciliation uses a bounded rolling lookback for long-running accounts', async () => {
  const seen = [];
  const adapter = fakeAdapter({
    cash: 1_000_000,
    positions: [],
    openOrders: [],
    executions: [],
  });
  adapter.listExecutions = async (query) => {
    seen.push(query.from);
    return [];
  };
  const current = start + 30 * 86_400_000;
  const snapshots = await collectBrokerPaperAccountSnapshots(adapter, {
    accounts: target,
    baselines: {
      'paper-krw': { establishedAt: new Date(start).toISOString() },
    },
    now: current,
  });
  assert.deepEqual(seen, [Date.parse('2026-10-19T00:00:00+09:00')]);
  assert.equal(
    snapshots[0].executionFrom,
    Date.parse('2026-10-19T00:00:00+09:00'),
  );
});

void test('US execution lookback starts at New York midnight across DST', async () => {
  const seen = [];
  const adapter = fakeAdapter({
    cash: 10_000,
    positions: [],
    openOrders: [],
    executions: [],
  });
  adapter.listExecutions = async (query) => {
    seen.push(query.from);
    return [];
  };
  const current = Date.parse('2026-11-08T18:00:00Z');
  const accounts = [
    {
      accountId: 'paper-usd',
      market: 'US',
      currency: 'USD',
      exchange: 'NASD',
    },
  ];
  const snapshots = await collectBrokerPaperAccountSnapshots(adapter, {
    accounts,
    baselines: {
      'paper-usd': { establishedAt: '2026-01-01T00:00:00.000Z' },
    },
    now: current,
  });
  assert.deepEqual(seen, [Date.parse('2026-11-01T00:00:00-04:00')]);
  assert.equal(
    snapshots[0].executionFrom,
    Date.parse('2026-11-01T00:00:00-04:00'),
  );
});

void test('read-only refresh records an observation but cannot invent a baseline', async () => {
  const book = readyBook();
  const snapshot = {
    cash: 1_000_000,
    positions: [],
    openOrders: [],
    executions: [],
  };
  const result = await refreshBrokerPaperAccounts(book, fakeAdapter(snapshot), {
    accounts: target,
    now: start + 1_000,
  });
  assert.equal(result[0].status, 'baseline_required');
  assert.equal(book.observations['paper-krw'].cash, 1_000_000);
  assert.equal(book.accountBaselines['paper-krw'], undefined);
  assert.equal(book.orders.length, 0);
});

void test('baseline approval requires a fresh account with no external orders', () => {
  const book = readyBook();
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      cash: 1_000_000,
      positions: [],
      openOrders: [{ brokerOrderId: 'outside-order' }],
      executions: [],
      observedAt: start,
    },
    start,
  );
  assert.throws(
    () =>
      establishBrokerPaperBaseline(
        book,
        {
          accountId: 'paper-krw',
          actor: 'operator',
          reason: 'clean rehearsal account',
        },
        start + 1_000,
      ),
    /외부 미체결 주문/,
  );
  book.observations['paper-krw'].openOrders = [];
  book.observations['paper-krw'].positions = [
    { symbol: '005930', quantity: 1 },
  ];
  assert.throws(
    () =>
      establishBrokerPaperBaseline(
        book,
        {
          accountId: 'paper-krw',
          actor: 'operator',
          reason: 'holding exists',
        },
        start + 1_000,
      ),
    /외부 보유 종목/,
  );
  book.observations['paper-krw'].positions = [];
  book.observations['paper-krw'].executions = [
    { executionId: 'outside-fill', quantity: 1, price: 80_000, fee: 0 },
  ];
  assert.throws(
    () =>
      establishBrokerPaperBaseline(
        book,
        {
          accountId: 'paper-krw',
          actor: 'operator',
          reason: 'same-day fill exists',
        },
        start + 1_000,
      ),
    /당일 외부 체결/,
  );
  book.observations['paper-krw'].executions = [];
  assert.throws(
    () =>
      establishBrokerPaperBaseline(
        book,
        {
          accountId: 'paper-krw',
          actor: 'operator',
          reason: 'stale observation',
        },
        start + 121_000,
      ),
    /2분 이내/,
  );
  book.observations['paper-krw'].observedAt = new Date(
    start + 10_000,
  ).toISOString();
  assert.throws(
    () =>
      establishBrokerPaperBaseline(
        book,
        {
          accountId: 'paper-krw',
          actor: 'operator',
          reason: 'future observation',
        },
        start + 1_000,
      ),
    /2분 이내/,
  );
});

void test('cumulative KIS fills are converted to deltas and reconcile twice', async () => {
  const book = readyBook();
  const snapshot = {
    cash: 1_000_000,
    positions: [],
    openOrders: [],
    executions: [],
  };
  const adapter = fakeAdapter(snapshot);
  await refreshBrokerPaperAccounts(book, adapter, {
    accounts: target,
    now: start + 1_000,
  });
  establishBrokerPaperBaseline(
    book,
    {
      accountId: 'paper-krw',
      actor: 'operator',
      reason: 'dedicated clean paper account confirmed',
    },
    start + 2_000,
  );
  const { order } = planBrokerPaperOrder(
    book,
    {
      session: '2026-09-26',
      accountId: 'paper-krw',
      strategyId: 'validated-strategy',
      symbol: '005930.KS',
      side: 'buy',
      signalAt: '2026-09-26T01:00:03.000Z',
      quoteAt: '2026-09-26T01:00:03.500Z',
      quantity: 2,
      orderType: 'limit',
      limitPrice: 81_000,
    },
    start + 3_000,
  );
  assert.equal(
    beginBrokerSubmission(book, order.clientOrderId, start + 4_000).action,
    'submit',
  );
  acceptBrokerOrder(book, order.clientOrderId, 'kis-order-1', start + 5_000);
  markBrokerOrderUnknown(
    book,
    order.clientOrderId,
    '주문 접수 뒤 연결이 끊김',
    start + 5_500,
  );

  snapshot.cash = 919_995;
  snapshot.positions = [{ symbol: '005930', quantity: 1 }];
  snapshot.openOrders = [
    {
      brokerOrderId: 'kis-order-1',
      brokerOrgNo: '91234',
      symbol: '005930',
      market: 'KR',
      exchange: 'KRX',
      quantity: 2,
      filledQuantity: 1,
      remainingQuantity: 1,
    },
  ];
  snapshot.executions = [
    {
      executionId: 'KR-20260926-kis-order-1',
      sourceExecutionId: 'KR-20260926-kis-order-1',
      brokerOrderId: 'kis-order-1',
      symbol: '005930',
      quantity: 1,
      price: 80_000,
      fee: 5,
      at: '2026-09-26T01:00:06.000Z',
    },
  ];
  let result = await refreshBrokerPaperAccounts(book, adapter, {
    accounts: target,
    now: start + 7_000,
  });
  assert.equal(result[0].status, 'matched');
  assert.equal(order.state, 'partially_filled');
  assert.equal(order.brokerOrgNo, '91234');
  assert.equal(order.filledQuantity, 1);

  snapshot.cash = 838_990;
  snapshot.positions = [{ symbol: '005930', quantity: 2 }];
  snapshot.openOrders = [];
  snapshot.executions = [
    {
      ...snapshot.executions[0],
      quantity: 2,
      price: 80_500,
      fee: 10,
      at: '2026-09-26T01:00:08.000Z',
    },
  ];
  result = await refreshBrokerPaperAccounts(book, adapter, {
    accounts: target,
    now: start + 9_000,
  });
  assert.equal(result[0].status, 'matched');
  assert.equal(order.state, 'filled');
  assert.equal(order.filledQuantity, 2);
  assert.equal(order.averageFillPrice, 80_500);
  assert.equal(book.executions.length, 2);
});
