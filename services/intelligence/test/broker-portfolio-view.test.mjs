import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrokerPortfolioAccount } from '../src/trading/broker-portfolio-view.mjs';

const at = Date.parse('2026-10-01T14:00:00Z');
const iso = (offset = 0) => new Date(at + offset * 1000).toISOString();
const names = [{ symbol: '005930.KS', name: '삼성전자' }];

void test('archived intraday names and complete round trips stay visible after watch rotation using only official ledger fills', () => {
  const book = fixture();
  book.orders = [
    order('buy', 'buy', 1, {
      sourceTradeId: 'day-trade',
      strategyId: 'intraday-ema-pullback',
    }),
    order('sell', 'sell', 1, {
      sourceTradeId: 'day-trade',
      strategyId: 'intraday-ema-pullback',
      leg: 'exit',
    }),
    order('rejected', 'buy', 1, {
      sourceTradeId: 'rejected-trade',
      state: 'rejected',
      filledQuantity: 0,
    }),
  ];
  book.executions = [
    fill('buy-1', 'source-buy', 'buy', 1, 100, -60),
    fill('sell-1', 'source-sell', 'sell', 1, 120, -10),
  ];
  Object.assign(book.observations['paper-krw'], {
    cash: 1020,
    equity: 1020,
    positions: [],
    executions: [],
  });
  const history = [
    {
      id: 'day-trade',
      name: '보존된 종목명',
      symbol: '005930.KS',
      currency: 'KRW',
      sessionDate: '2026-10-01',
      strategyId: 'intraday-ema-pullback',
      policyVersion: 'policy-a',
      configurationKey: 'config-a',
      status: 'closed',
      outcome: { exitKind: 'holding_limit' },
    },
    {
      id: 'rejected-trade',
      name: '거절 종목',
      symbol: '123456.KQ',
      currency: 'KRW',
      sessionDate: '2026-10-01',
      status: 'expired',
    },
    {
      id: 'shadow-only',
      name: '관측 가정',
      symbol: '999999.KQ',
      currency: 'KRW',
      sessionDate: '2026-10-01',
      status: 'closed',
      entryPrice: 1,
      exitPrice: 999,
    },
  ];
  const before = structuredClone(book);
  const account = buildBrokerPortfolioAccount(book, [], at, history);
  assert.equal(account.orders[0].name, '보존된 종목명');
  assert.equal(account.orders.length, 2);
  const closed = account.intradayTrades.find((t) => t.id === 'day-trade');
  assert.equal(closed.status, 'closed');
  assert.equal(closed.entryPrice, 100);
  assert.equal(closed.exitPrice, 120);
  assert.equal(closed.grossRealizedPnl, 20);
  assert.equal(closed.fills, 2);
  assert.equal(closed.policyVersion, 'policy-a');
  assert.equal(closed.sessionDate, '2026-10-01');
  const rejected = account.intradayTrades.find(
    (t) => t.id === 'rejected-trade',
  );
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.entryPrice, null);
  assert.equal(rejected.grossRealizedPnl, null);
  assert.equal(rejected.fills, 0);
  assert.equal(
    account.intradayTrades.length,
    2,
    'an observed or unsubmitted candidate never becomes an actual trade',
  );
  assert.deepEqual(
    book,
    before,
    'display construction never changes orders, fills or baselines',
  );
});

void test('partial exits and missing fills cannot be presented as a completed intraday trade or borrowed from another candidate', () => {
  const book = fixture();
  book.orders = [
    order('buy', 'buy', 2, { sourceTradeId: 'partial' }),
    order('sell', 'sell', 0.5, { sourceTradeId: 'partial' }),
  ];
  book.executions = [
    fill('buy-1', 'source-buy', 'buy', 2, 100, -60),
    fill('sell-1', 'source-sell', 'sell', 0.5, 120, -10),
  ];
  const history = [
    {
      id: 'partial',
      symbol: '005930.KS',
      name: '부분 청산',
      currency: 'KRW',
      sessionDate: '2026-10-01',
      status: 'closed',
    },
  ];
  const row = buildBrokerPortfolioAccount(book, [], at, history)
    .intradayTrades[0];
  assert.equal(row.status, 'open');
  assert.equal(row.boughtQuantity, 2);
  assert.equal(row.soldQuantity, 0.5);
  assert.equal(row.grossRealizedPnl, null);
  book.executions = book.executions.filter((f) => f.clientOrderId !== 'buy');
  assert.notEqual(
    buildBrokerPortfolioAccount(book, [], at, history).intradayTrades[0].status,
    'closed',
  );
});
const fill = (id, source, client, quantity, price, offset) => ({
  executionId: id,
  sourceExecutionId: source,
  clientOrderId: client,
  brokerOrderId: client,
  quantity,
  price,
  fee: 0,
  at: iso(offset),
});
const order = (id, side, quantity, patch = {}) => ({
  clientOrderId: id,
  brokerOrderId: id,
  accountId: 'paper-krw',
  symbol: '005930.KS',
  side,
  quantity,
  filledQuantity: quantity,
  strategyId: 'broker-paper-rehearsal',
  state: 'filled',
  createdAt: iso(-100),
  ...patch,
});
function fixture() {
  return {
    readiness: {
      brokerConnected: true,
      accountReadReady: true,
      paperSubmissionEnabled: false,
    },
    accountBaselines: {
      'paper-krw': {
        cash: 1000,
        positions: [],
        establishedAt: iso(-3600),
        actor: 'private-owner',
        reason: 'private-baseline-reason',
      },
      'paper-usd': { cash: 0, positions: [], establishedAt: iso(-3600) },
    },
    observations: {
      'paper-krw': {
        cash: 898,
        equity: 1018,
        valuationComplete: true,
        observedAt: iso(),
        positions: [
          {
            symbol: '005930',
            quantity: 1,
            averagePrice: 100,
            currentPrice: 120,
            marketValue: 120,
          },
        ],
        executions: [
          {
            executionId: 'source-buy',
            sourceExecutionId: 'source-buy',
            brokerOrderId: 'buy',
            symbol: '005930',
            quantity: 1,
            price: 100,
            fee: 0,
            at: iso(),
          },
        ],
        openOrders: [],
      },
      'paper-usd': {
        cash: 0,
        equity: 0,
        valuationComplete: true,
        observedAt: iso(),
        positions: [],
        executions: [],
        openOrders: [],
      },
    },
    reconciliation: {
      'paper-krw': { status: 'matched' },
      'paper-usd': { status: 'matched' },
    },
    orders: [
      order('buy', 'buy', 1),
      order('cancelled-sell', 'sell', 1, {
        state: 'cancelled',
        filledQuantity: 0,
      }),
    ],
    executions: [fill('buy-1', 'source-buy', 'buy', 1, 100, -60)],
    killSwitches: {
      system: { reason: 'halt', releasedAt: null },
      accounts: {},
      strategies: {},
    },
    appSecret: 'secret-never-exposed',
  };
}

void test('broker assets, gross symbol gains and net baseline P&L use only the broker ledger and do not duplicate cumulative executions', () => {
  const account = buildBrokerPortfolioAccount(fixture(), names, at);
  const kr = account.books[0];
  assert.equal(account.source, 'kis-paper');
  assert.equal(account.executionStatus, 'disabled');
  assert.equal(
    account.orders.length,
    1,
    'cancelled unfilled orders and cumulative snapshots are not extra fills',
  );
  assert.equal(account.orders[0].origin, 'rehearsal');
  assert.equal(
    account.orders[0].filledAt,
    iso(-60),
    'repeated reads must keep the first confirmation time',
  );
  assert.equal(
    account.orders[0].fee,
    null,
    'absent per-trade fees are not claimed to be zero',
  );
  assert.equal(kr.pnl, 18);
  assert.equal(kr.realizedPnl, 0);
  assert.equal(kr.unrealizedPnl, 20);
  assert.equal(kr.fees, 2);
  assert.equal(kr.historyComplete, true);
  assert.equal(account.positions[0].name, '삼성전자');
  assert.equal(account.positions[0].pnl, 20);
  assert.equal(account.symbols[0].totalPnl, 20);
  assert.doesNotMatch(
    JSON.stringify(account),
    /secret-never-exposed|private-owner|private-baseline-reason/,
  );
});

void test('partial executions of a single order and partial sales use average cost without double-counting cumulative broker snapshots', () => {
  const book = fixture();
  book.orders = [order('buy', 'buy', 2), order('sell', 'sell', 0.5)];
  book.executions = [
    fill('sell-1', 'source-sell', 'sell', 0.5, 120, -10),
    fill('buy-2', 'source-buy', 'buy', 1, 110, -40),
    fill('buy-1', 'source-buy', 'buy', 1, 90, -60),
  ];
  Object.assign(book.observations['paper-krw'], {
    cash: 857,
    equity: 1052,
    positions: [
      {
        symbol: '005930',
        quantity: 1.5,
        averagePrice: 100,
        currentPrice: 130,
        marketValue: 195,
      },
    ],
    executions: [
      { sourceExecutionId: 'source-buy', brokerOrderId: 'buy', quantity: 2 },
      {
        sourceExecutionId: 'source-sell',
        brokerOrderId: 'sell',
        quantity: 0.5,
      },
    ],
  });
  const account = buildBrokerPortfolioAccount(book, names, at);
  assert.equal(account.orders.length, 3);
  assert.equal(account.books[0].historyComplete, true);
  assert.equal(account.books[0].realizedPnl, 10);
  assert.equal(account.books[0].unrealizedPnl, 45);
  assert.equal(account.books[0].pnl, 52);
  assert.equal(account.books[0].fees, 3);
  assert.equal(account.orders[0].realizedPnl, 10);
});

void test('missing baseline leaves total and realized gains unknown while broker cash and current holding gains remain available', () => {
  const book = fixture();
  delete book.accountBaselines['paper-krw'];
  const account = buildBrokerPortfolioAccount(book, names, at);
  assert.equal(account.books[0].cash, 898);
  assert.equal(account.books[0].equity, 1018);
  assert.equal(account.books[0].pnl, null);
  assert.equal(account.books[0].realizedPnl, null);
  assert.equal(account.books[0].initialCash, null);
  assert.equal(account.positions[0].pnl, 20);
  assert.equal(account.symbols[0].totalPnl, null);
});

void test('unmapped external executions retain an unknown side instead of being mislabeled as an automatic buy', () => {
  const book = fixture();
  book.orders = [];
  book.executions = [];
  const account = buildBrokerPortfolioAccount(book, names, at);
  assert.equal(account.orders[0].side, 'unknown');
  assert.equal(account.orders[0].origin, 'external');
  assert.equal(account.orders[0].fee, null);
  assert.equal(account.books[0].historyComplete, false);
  assert.equal(account.books[0].pnl, null);
});

void test('missing balance or valuation is unknown, while a confirmed empty zero-dollar account is a valid zero', () => {
  const account = buildBrokerPortfolioAccount(fixture(), names, at);
  assert.equal(account.books[1].available, true);
  assert.equal(account.books[1].equity, 0);
  assert.equal(account.books[1].pnl, 0);
  const missing = buildBrokerPortfolioAccount({}, names, at);
  assert.equal(missing.books[0].available, false);
  assert.equal(missing.books[0].cash, null);
  assert.equal(missing.books[0].equity, null);
  const book = fixture();
  book.observations['paper-krw'].positions[0].marketValue = null;
  book.observations['paper-krw'].valuationComplete = false;
  assert.equal(buildBrokerPortfolioAccount(book, names, at).books[0].pnl, null);
  assert.equal(
    buildBrokerPortfolioAccount(book, names, at).positions[0].pnl,
    null,
  );
});

void test('mismatch or an incomplete stored execution history cannot authorize a total P&L calculation', () => {
  const book = fixture();
  book.reconciliation['paper-krw'].status = 'blocked';
  assert.equal(buildBrokerPortfolioAccount(book, names, at).books[0].pnl, null);
  const missing = fixture();
  missing.executions = [];
  missing.observations['paper-krw'].executions = [];
  assert.equal(
    buildBrokerPortfolioAccount(missing, names, at).books[0].historyComplete,
    false,
  );
  assert.equal(
    buildBrokerPortfolioAccount(missing, names, at).books[0].pnl,
    null,
  );
});

void test('stale broker receipts keep their last balances but mark holdings stale, independently of research quote freshness', () => {
  const account = buildBrokerPortfolioAccount(fixture(), names, at + 180_000);
  assert.equal(account.books[0].observedAt, iso());
  assert.equal(account.books[0].equity, 1018);
  assert.equal(account.positions[0].markStale, true);
});

void test('persistent and account-specific kill switches are reflected in broker execution status', () => {
  const book = fixture();
  book.readiness.paperSubmissionEnabled = true;
  assert.equal(
    buildBrokerPortfolioAccount(book, names, at).executionStatus,
    'blocked',
  );
  book.killSwitches.system.releasedAt = iso();
  assert.equal(
    buildBrokerPortfolioAccount(book, names, at).executionStatus,
    'ready',
  );
  book.killSwitches.accounts['paper-usd'] = { releasedAt: null };
  assert.equal(
    buildBrokerPortfolioAccount(book, names, at).executionStatus,
    'blocked',
  );
});
