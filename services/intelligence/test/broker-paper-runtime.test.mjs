import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  confirmBrokerCancel,
  configureBrokerPaper,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  recordBrokerPaperObservation,
  releaseKillSwitch,
  requestBrokerCancel,
  submissionBlockers,
} from '../src/trading/broker-paper.mjs';
import {
  applyBrokerPaperAccountSnapshots,
  collectBrokerPaperAccountSnapshots,
  refreshBrokerPaperAccounts,
} from '../src/trading/broker-paper-runtime.mjs';

import { brokerReconciliationAllowsTrading } from '../src/trading/paper-budget-review.mjs';
import {
  brokerExperimentSummary,
  syncBrokerPaperExperiment,
} from '../src/trading/broker-paper-experiment.mjs';
import { buildBrokerPortfolioAccount } from '../src/trading/broker-portfolio-view.mjs';

const start = Date.parse('2026-09-26T01:00:00Z');

test('late account batches cannot replace a newer reconciled balance', () => {
  const book = readyBook();
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      cash: 1_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: start + 60_000,
    },
    start + 60_000,
  );
  const before = JSON.stringify(book.observations['paper-krw']);
  applyBrokerPaperAccountSnapshots(
    book,
    [
      {
        target: target[0],
        baselineEstablishedAt: null,
        observedAt: start + 30_000,
        account: {
          cash: 900_000,
          positions: [{ symbol: '005930', quantity: 1 }],
        },
        openOrders: [],
        executions: [],
        executionFrom: start,
      },
    ],
    start + 90_000,
  );
  assert.equal(JSON.stringify(book.observations['paper-krw']), before);
});
const target = [
  {
    accountId: 'paper-krw',
    market: 'KR',
    currency: 'KRW',
    exchange: 'KRX',
  },
];

void test('each account snapshot is published before the next account starts, and abort stops further reads', async () => {
  const controller = new AbortController();
  const calls = [];
  const adapter = fakeAdapter({
    cash: 1e6,
    positions: [],
    openOrders: [],
    executions: [],
  });
  adapter.listOpenOrders = async (q) => {
    calls.push(q.market);
    return [];
  };
  await assert.rejects(
    collectBrokerPaperAccountSnapshots(adapter, {
      accounts: [
        ...target,
        {
          accountId: 'paper-usd',
          market: 'US',
          currency: 'USD',
          exchange: 'NASD',
        },
      ],
      now: start,
      signal: controller.signal,
      onSnapshot: async (s) => {
        calls.push(s.target.accountId);
        controller.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(calls, ['KR', 'paper-krw']);
});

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

async function usFillIncident(overrides = {}) {
  const book = readyBook();
  const snapshot = {
    cash: 100_000,
    positions: [],
    openOrders: [],
    executions: [],
  };
  const adapter = fakeAdapter(snapshot);
  const accounts = [
    { accountId: 'paper-usd', market: 'US', currency: 'USD', exchange: 'NASD' },
  ];
  await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 1000,
  });
  establishBrokerPaperBaseline(
    book,
    { accountId: 'paper-usd', actor: 'test', reason: 'clean USD paper budget' },
    start + 2000,
  );
  const { order } = planBrokerPaperOrder(
    book,
    {
      session: '2026-09-26',
      accountId: 'paper-usd',
      strategyId: 'swing-position',
      symbol: 'AAPL',
      side: 'buy',
      market: 'US',
      currency: 'USD',
      leg: 'entry',
      signalAt: new Date(start + 3000).toISOString(),
      quoteAt: new Date(start + 3500).toISOString(),
      quantity: 1,
      orderType: 'limit',
      limitPrice: 331.42,
    },
    start + 3000,
  );
  beginBrokerSubmission(book, order.clientOrderId, start + 4000);
  acceptBrokerOrder(book, order.clientOrderId, '0000033123', start + 5000);
  markBrokerOrderUnknown(
    book,
    order.clientOrderId,
    'no cancellable quantity after fill',
    start + 5500,
  );
  snapshot.cash = 99665.27;
  snapshot.positions = [{ symbol: 'AAPL', quantity: 1 }];
  snapshot.executions = [
    {
      executionId: 'US-20260926-33123',
      sourceExecutionId: 'US-20260926-33123',
      brokerOrderId: '33123',
      symbol: 'AAPL',
      side: 'buy',
      quantity: 1,
      price: 331.42,
      fee: 0,
      orderAt: new Date(start + 5000).toISOString(),
      at: new Date(start + 6000).toISOString(),
      ...overrides,
    },
  ];
  return { book, order, adapter, accounts, snapshot };
}

void test('a zero-padded US accepted order recovers its fill once while an unexplained cash deduction stays blocked', async () => {
  const { book, order, adapter, accounts } = await usFillIncident();
  for (const at of [start + 7000, start + 8000]) {
    const [result] = await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: at,
    });
    assert.equal(order.state, 'filled');
    assert.equal(order.brokerOrderId, '0000033123');
    assert.equal(order.filledQuantity, 1);
    assert.equal(book.executions.length, 1);
    assert.equal(result.status, 'blocked');
    assert.deepEqual(
      result.differences.map((item) => item.kind),
      ['cash'],
    );
    assert.ok(
      Math.abs(
        result.differences[0].internal - result.differences[0].broker - 3.31,
      ) < 0.000001,
    );
    assert.equal(book.killSwitches.accounts['paper-usd'].active, true);
  }
});

void test('US order number normalization does not attach another symbol, side, day or ambiguous order', async () => {
  for (const overrides of [
    { symbol: 'MSFT' },
    { side: 'sell' },
    { orderAt: new Date(start - 86400000).toISOString() },
    {},
  ]) {
    const { book, order, adapter, accounts } = await usFillIncident(overrides);
    if (!Object.keys(overrides).length)
      book.orders.push({
        ...structuredClone(order),
        clientOrderId: 'ambiguous-second-order',
      });
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + 7000,
    });
    assert.equal(order.filledQuantity, 0);
    assert.equal(book.executions.length, 0);
    assert.equal(book.reconciliation['paper-usd'].status, 'blocked');
  }
});

test('account freshness follows the last balance receipt after queued execution reads', async () => {
  const calls = [];
  const adapter = fakeAdapter({
    cash: 1_000_000,
    positions: [],
    openOrders: [],
    executions: [],
  });
  adapter.listOpenOrders = async () => {
    calls.push('orders');
    return [];
  };
  adapter.listExecutions = async () => {
    calls.push('executions');
    return [];
  };
  adapter.getAccount = async () => {
    calls.push('balance');
    return {
      cash: 1_000_000,
      positions: [],
      checkedAt: new Date(start + 180_000).toISOString(),
    };
  };
  const snapshots = await collectBrokerPaperAccountSnapshots(adapter, {
    accounts: target,
    now: start,
  });
  assert.deepEqual(calls, ['orders', 'executions', 'balance']);
  assert.equal(
    snapshots[0].observedAt,
    new Date(start + 180_000).toISOString(),
  );
});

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

async function reviewedUsIncident() {
  const incident = await usFillIncident();
  const { book, adapter } = incident;
  book.readiness.adapterId = 'kis-paper-v1';
  book.usExperiment = {
    enabled: true,
    accountId: 'paper-usd',
    currency: 'USD',
    maximumSharesPerOrder: 1,
    config: { maxPositions: 2 },
    trades: [],
    initialEquity: 100000,
    startedAt: new Date(start + 2000).toISOString(),
    lastDecision: {
      at: new Date(start).toISOString(),
      status: 'waiting',
      reason: 'market closed',
    },
  };
  const getAccount = adapter.getAccount;
  adapter.getAccount = async (input) => ({
    ...(await getAccount(input)),
    cashBasis: 'paper-buying-power',
    positions: incident.snapshot.positions.map((p) => ({
      ...p,
      marketValue: 333.69,
    })),
  });
  return incident;
}

void test('KIS small paper buying-power debit needs three distinct fresh reads, keeps cash unverified and requires guarded halt release', async () => {
  const { book, adapter, accounts } = await reviewedUsIncident();
  const baseline = JSON.stringify(book.accountBaselines['paper-usd']);
  for (const [index, offset] of [7000, 7000, 17000, 27000].entries()) {
    const [result] = await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
    assert.equal(result.status, index === 3 ? 'operational' : 'checking');
    assert.equal(result.cashReview.confirmations, [1, 1, 2, 3][index]);
    assert.equal(
      brokerReconciliationAllowsTrading(book, 'paper-usd'),
      index === 3,
    );
    assert.equal(
      book.killSwitches.accounts['paper-usd'].active,
      true,
      'existing unknown-order halt is never silently released',
    );
  }
  releaseKillSwitch(
    book,
    {
      scope: 'account',
      id: 'paper-usd',
      actor: 'test',
      reason:
        'user authorized paper continuation after verified fills and three stable reads',
    },
    start + 27000,
  );
  assert.deepEqual(submissionBlockers(book, { accountId: 'paper-usd' }), []);
  assert.equal(JSON.stringify(book.accountBaselines['paper-usd']), baseline);
  assert.equal(book.executions.length, 1);
  assert.equal(
    book.equityHistory['paper-usd'].at(-1).reconciliationStatus,
    'operational',
  );
  assert.equal(brokerExperimentSummary(book, start + 27000, 'USD').pnl, null);
  const view = buildBrokerPortfolioAccount(book, [], start + 27000).books.find(
    (b) => b.currency === 'USD',
  );
  assert.equal(view.pnl, null);
  assert.equal(view.fees, null);
  assert.equal(view.cashReview.amount, 3.31);
  assert.equal(view.executionReady, true);
});

void test('paper budget checking waits without a new kill switch; unrelated movements and true position differences still halt', async () => {
  for (const kind of [
    'no-new-fill',
    'large-debit',
    'above-activity-bound',
    'credit-beyond-accepted-gap',
    'position',
    'unknown',
    'real',
    'larger-experiment',
  ]) {
    const incident = await reviewedUsIncident();
    const { book, adapter, accounts, snapshot } = incident;
    book.killSwitches.accounts['paper-usd'] = null;
    for (const offset of [7000, 17000, 27000])
      await refreshBrokerPaperAccounts(book, adapter, {
        accounts,
        now: start + offset,
      });
    assert.equal(book.killSwitches.accounts['paper-usd'], null);
    if (kind === 'no-new-fill') snapshot.cash -= 0.5;
    if (kind === 'large-debit') snapshot.cash -= 500;
    if (kind === 'above-activity-bound') snapshot.cash = 100000 - 331.42 - 10;
    if (kind === 'credit-beyond-accepted-gap') snapshot.cash += 5;
    if (kind === 'position') snapshot.positions[0].quantity = 2;
    if (kind === 'unknown')
      book.orders.push({
        accountId: 'paper-usd',
        state: 'unknown',
        clientOrderId: 'unknown',
      });
    if (kind === 'real') book.liveExecution = true;
    if (kind === 'larger-experiment')
      book.usExperiment.maximumSharesPerOrder = 2;
    const [result] = await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + 37000,
    });
    assert.equal(result.status, 'blocked', kind);
    assert.equal(book.killSwitches.accounts['paper-usd'].active, true, kind);
  }
});

void test('an exact cash match after fills cannot later authorize an unrelated small withdrawal', async () => {
  const { book, adapter, accounts, snapshot } = await reviewedUsIncident();
  snapshot.cash = 99668.58;
  const [matched] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 7000,
  });
  assert.equal(matched.status, 'matched');
  snapshot.cash -= 1;
  const [withdrawal] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 17000,
  });
  assert.equal(withdrawal.status, 'blocked');
});

void test('a matched known pending buy and confirmed cancellation may adjust a small reservation without inventing fees', async () => {
  const { book, adapter, accounts, snapshot } = await reviewedUsIncident();
  book.killSwitches.accounts['paper-usd'] = null;
  for (const offset of [7000, 17000, 27000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  const { order } = planBrokerPaperOrder(
    book,
    {
      session: 'pending',
      accountId: 'paper-usd',
      strategyId: 'swing-position',
      symbol: 'MSFT',
      side: 'buy',
      market: 'US',
      currency: 'USD',
      leg: 'entry',
      signalAt: new Date(start + 28000).toISOString(),
      quoteAt: new Date(start + 28000).toISOString(),
      quantity: 1,
      orderType: 'limit',
      limitPrice: 100,
    },
    start + 28000,
  );
  beginBrokerSubmission(book, order.clientOrderId, start + 29000);
  acceptBrokerOrder(book, order.clientOrderId, '2222', start + 30000);
  snapshot.openOrders = [
    {
      brokerOrderId: '2222',
      symbol: 'MSFT',
      side: 'buy',
      quantity: 1,
      remainingQuantity: 1,
      limitPrice: 100,
    },
  ];
  snapshot.cash -= 1;
  for (const offset of [37000, 47000, 57000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  assert.equal(book.reconciliation['paper-usd'].status, 'operational');
  assert.equal(book.killSwitches.accounts['paper-usd'], null);
  requestBrokerCancel(book, order.clientOrderId, start + 58000);
  confirmBrokerCancel(book, order.clientOrderId, start + 59000);
  snapshot.openOrders = [];
  snapshot.cash += 1;
  for (const offset of [67000, 77000, 87000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  assert.equal(book.reconciliation['paper-usd'].status, 'operational');
  assert.equal(book.reconciliation['paper-usd'].cashReview.amount, 3.31);
  assert.equal(book.executions.length, 1);
  snapshot.cash -= 0.1;
  const [result] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 97000,
  });
  assert.equal(result.status, 'blocked');
});

void test('an operational paper budget still enforces the experiment loss limit', async () => {
  const { book, adapter, accounts } = await reviewedUsIncident();
  book.killSwitches.accounts['paper-usd'] = null;
  for (const offset of [7000, 17000, 27000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  book.usExperiment.config.dailyLossPct = 0.001;
  book.usExperiment.dailyOpening = { '2026-09-25': 100000 };
  assert.equal(book.reconciliation['paper-usd'].status, 'operational');
  syncBrokerPaperExperiment(
    { brokerPaper: book, instruments: [], status: 'running' },
    start + 27000,
  );
  assert.equal(
    book.usExperiment.haltReason,
    '모의 검증 손실 한도 도달 · 당일 1% 또는 전체 2%',
  );
  assert.equal(book.killSwitches.accounts['paper-usd'].active, true);
  assert.equal(
    brokerReconciliationAllowsTrading(book, 'paper-usd'),
    true,
    'risk-reducing exits remain available under the loss halt',
  );
  assert.ok(
    submissionBlockers(book, { accountId: 'paper-usd', side: 'buy' }).some(
      (r) => r.includes('비상정지'),
    ),
  );
});

void test('the total gap cannot exceed 2 percent by counting an acknowledgment and its fill twice', async () => {
  const { book, adapter, accounts, snapshot } = await reviewedUsIncident();
  snapshot.cash = 100000 - 331.42 - 6.64;
  const [result] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 7000,
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.cashReview, null);
});

void test('an identical ledger can reduce a previously confirmed paper gap after three fresh reads without inventing fees or permitting another debit', async () => {
  const { book, adapter, accounts, snapshot } = await reviewedUsIncident();
  for (const offset of [7000, 17000, 27000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  assert.equal(book.paperBudgetReviews['paper-usd'].accepted.amount, 3.31);
  const before = JSON.stringify({
    baseline: book.accountBaselines,
    executions: book.executions,
  });
  snapshot.cash += 1.59;
  for (const [i, offset] of [37000, 37000, 47000, 57000].entries()) {
    const [r] = await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
    assert.equal(r.status, i === 3 ? 'operational' : 'checking');
    assert.equal(r.cashReview.amount, 1.72);
    assert.equal(r.cashReview.confirmations, [1, 1, 2, 3][i]);
  }
  assert.equal(
    JSON.stringify({
      baseline: book.accountBaselines,
      executions: book.executions,
    }),
    before,
  );
  assert.equal(brokerExperimentSummary(book, start + 57000, 'USD').pnl, null);
  assert.equal(book.paperBudgetReviews['paper-usd'].accepted.amount, 1.72);
  snapshot.cash -= 0.01;
  const [increased] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 67000,
  });
  assert.equal(
    increased.status,
    'blocked',
    'new unrelated debits remain blocked',
  );
});

void test('a smaller paper gap with a changed fill ledger still cannot reuse an accepted bound', async () => {
  const { book, adapter, accounts, snapshot } = await reviewedUsIncident();
  for (const offset of [7000, 17000, 27000])
    await refreshBrokerPaperAccounts(book, adapter, {
      accounts,
      now: start + offset,
    });
  book.executions[0].fee = 0.01;
  snapshot.cash += 1.59;
  const [r] = await refreshBrokerPaperAccounts(book, adapter, {
    accounts,
    now: start + 37000,
  });
  assert.equal(r.status, 'blocked');
});
