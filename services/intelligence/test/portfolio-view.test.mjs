import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortfolioTradingView,
  createPortfolioTradingReader,
} from '../src/trading/portfolio-view.mjs';

const at = Date.parse('2026-10-01T14:00:00Z');
const iso = (offset) => new Date(at + offset * 1000).toISOString();
const book = (patch = {}) => ({
  currency: 'USD',
  initialCash: 1000,
  cash: 806,
  equity: 1046,
  pnl: 46,
  realizedPnl: 8,
  fees: 4,
  blocked: false,
  ...patch,
});
const fill = (index, side, quantity, price, fee, prefix = 'market-v1') => ({
  id: `${prefix}-order-${index}`,
  symbol: 'AAPL',
  name: 'Apple',
  currency: 'USD',
  side,
  quantity,
  price,
  fee,
  reason: side === 'sell' ? '손절 조건' : '매수 조건',
  filledAt: iso(index),
});
const position = (patch = {}) => ({
  id: 'position-1',
  symbol: 'AAPL',
  name: 'Apple',
  currency: 'USD',
  quantity: 2,
  entryPrice: 100,
  lastPrice: 120,
  pnl: 38,
  markStale: false,
  ...patch,
});
function view(patch = {}) {
  return {
    id: 'market-v1',
    mode: 'market-paper',
    status: 'running',
    orderCount: 2,
    updatedAt: iso(1000),
    marketData: { checkedAt: iso(1000) },
    accounts: [book()],
    positions: [position()],
    orders: [],
    strategyComparisons: [],
    instruments: [{ symbol: 'AAPL', state: 'ready' }],
    ...patch,
  };
}

void test('partial sales allocate the actual cost and fees, and reconcile exact account and symbol P&L', () => {
  const fills = [
    fill(1, 'buy', 3, 100, 3),
    fill(2, 'sell', 1, 110, 1),
    fill(3, 'sell', 1, 90, 1),
  ];
  const result = buildPortfolioTradingView(
    view({
      orderCount: 3,
      accounts: [
        book({ cash: 895, equity: 990, pnl: -10, realizedPnl: -4, fees: 5 }),
      ],
      positions: [position({ quantity: 1, lastPrice: 95, pnl: -6 })],
    }),
    fills,
  ).accounts[0];
  assert.equal(result.historyComplete, true);
  assert.equal(result.symbols[0].realizedPnl, -4);
  assert.equal(result.symbols[0].totalPnl, -10);
  assert.equal(result.symbols[0].realizedProfit, 8);
  assert.equal(result.symbols[0].realizedLoss, -12);
  assert.equal(result.symbols[0].heldQuantity, 1);
  assert.equal(result.books[0].unrealizedPnl, -6);
  assert.deepEqual(
    result.orders.map((order) => order.realizedPnl),
    [-12, 8, null],
  );
  assert.equal(
    result.books[0].fees,
    5,
    'fees are already part of P&L and must not be deducted twice',
  );
});

void test('fractional partial sales use the same cents rounding as the execution ledger', () => {
  const result = buildPortfolioTradingView(
    view({
      accounts: [book({ realizedPnl: 0.11 })],
      positions: [position({ quantity: 0.5, lastPrice: 12, pnl: 0.73 })],
    }),
    [fill(1, 'buy', 0.75, 10.5, 0.02), fill(2, 'sell', 0.25, 11, 0.01)],
  ).accounts[0];
  assert.equal(result.historyComplete, true);
  assert.equal(result.symbols[0].realizedPnl, 0.11);
  assert.equal(result.symbols[0].totalPnl, 0.84);
});

void test('full stored fills recover completed positions beyond the truncated recent list without duplicates', () => {
  const prefix = 'market-v1-compare-toss-rehearsal';
  const fills = Array.from({ length: 20 }, (_, i) => [
    fill(i * 2 + 1, 'buy', 1, 100, 0, prefix),
    fill(i * 2 + 2, 'sell', 1, 101, 0, prefix),
  ]).flat();
  const result = buildPortfolioTradingView(
    view({
      strategyComparisons: [
        {
          id: 'toss-rehearsal',
          name: '토스 실전 연습',
          orderCount: 40,
          accounts: [book({ realizedPnl: 20 })],
          positionsDetail: [],
          lastOrders: fills.slice(-12),
          status: 'running',
        },
      ],
    }),
    fills,
  ).accounts[1];
  assert.equal(result.orders.length, 40);
  assert.equal(result.name, '소액·소수점 모의계좌');
  assert.equal(result.historyComplete, true);
  assert.equal(result.symbols[0].realizedPnl, 20);
  assert.equal(result.symbols[0].heldQuantity, 0);
  assert.equal(result.symbols[0].totalPnl, 20);
});

void test('the same stock in independent accounts never shares fills, cash or cost basis', () => {
  const fills = [
    fill(1, 'buy', 3, 100, 3),
    fill(2, 'sell', 1, 110, 1),
    fill(1, 'buy', 1, 80, 0, 'market-v1-compare-breakout'),
    fill(2, 'sell', 1, 70, 0, 'market-v1-compare-breakout'),
  ];
  const result = buildPortfolioTradingView(
    view({
      strategyComparisons: [
        {
          id: 'breakout',
          name: '돌파',
          orderCount: 2,
          accounts: [book({ realizedPnl: -10 })],
          positionsDetail: [],
          lastOrders: [],
          status: 'running',
        },
      ],
    }),
    fills,
  );
  assert.equal(result.accounts[0].symbols[0].realizedPnl, 8);
  assert.equal(result.accounts[1].symbols[0].realizedPnl, -10);
  assert.equal(result.accounts[0].orders.length, 2);
  assert.equal(result.accounts[1].orders.length, 2);
});

void test('missing entry history leaves realized P&L unknown while authoritative account totals stay available', () => {
  const result = buildPortfolioTradingView(view(), [fill(2, 'sell', 1, 110, 1)])
    .accounts[0];
  assert.equal(result.historyComplete, false);
  assert.equal(result.symbols[0].realizedPnl, null);
  assert.equal(result.symbols[0].totalPnl, null);
  assert.equal(result.orders[0].realizedPnl, null);
  assert.equal(result.books[0].realizedProfit, null);
  assert.equal(result.books[0].pnl, 46);
});

void test('future commits and other sessions cannot leak into an earlier account snapshot', () => {
  const fills = [
    fill(1, 'buy', 3, 100, 3),
    fill(2, 'sell', 1, 110, 1),
    { ...fill(3, 'sell', 1, 90, 1), filledAt: iso(1001) },
    fill(1, 'buy', 10, 500, 0, 'default'),
  ];
  const result = buildPortfolioTradingView(view(), fills).accounts[0];
  assert.equal(result.historyComplete, true);
  assert.equal(result.orders.length, 2);
  assert.equal(result.symbols[0].totalPnl, 46);
});

void test('account valuation rounds once, so summary P&L reconciles even when individual marks round to zero', () => {
  const result = buildPortfolioTradingView(
    view({
      accounts: [
        book({
          cash: 800,
          equity: 1000.01,
          pnl: 0.01,
          realizedPnl: 0,
          fees: 0,
        }),
      ],
      positions: [
        position({ quantity: 1, lastPrice: 100.0049, pnl: 0 }),
        position({
          id: 'position-2',
          symbol: 'AMZN',
          name: 'Amazon',
          quantity: 1,
          lastPrice: 100.0049,
          pnl: 0,
        }),
      ],
    }),
    [
      fill(1, 'buy', 1, 100, 0),
      { ...fill(2, 'buy', 1, 100, 0), symbol: 'AMZN', name: 'Amazon' },
    ],
  ).accounts[0];
  assert.equal(result.historyComplete, true);
  assert.equal(result.books[0].pnl, 0.01);
  assert.equal(result.books[0].unrealizedPnl, 0.01);
  assert.equal(
    result.symbols.reduce((sum, row) => sum + row.unrealizedPnl, 0),
    0,
  );
});

void test('reader shares concurrent requests and only reloads fill history when the fill count changes', async () => {
  let current = view();
  let queries = 0;
  let brokerQueries = 0;
  const fills = [fill(1, 'buy', 3, 100, 3), fill(2, 'sell', 1, 110, 1)];
  const read = createPortfolioTradingReader(
    {
      query: async (sql) => {
        if (sql.includes('FROM intraday_broker_trades')) return { rows: [] };
        if (sql.includes('AS broker')) {
          brokerQueries++;
          return { rows: [] };
        }
        queries++;
        return { rows: fills.map((fill) => ({ fill })) };
      },
    },
    async () => current,
  );
  const first = await Promise.all(Array.from({ length: 8 }, read));
  assert.equal(queries, 1);
  assert.equal(brokerQueries, 1);
  assert.ok(first.every((item) => item === first[0]));
  current = { ...current, positions: [position({ lastPrice: 121, pnl: 40 })] };
  assert.equal((await read()).accounts[0].symbols[0].unrealizedPnl, 40);
  assert.equal(queries, 1);
  assert.equal(brokerQueries, 2);
  current = { ...current, orderCount: 3 };
  await read();
  assert.equal(queries, 2);
  assert.equal(brokerQueries, 3);
});
