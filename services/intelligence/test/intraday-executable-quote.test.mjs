import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTRADAY_CONFIG_KEY,
  INTRADAY_POLICY,
  ensureIntraday,
} from '../src/trading/intraday-engine.mjs';
import { startBrokerIntraday } from '../src/trading/broker-intraday.mjs';
import {
  configureBrokerPaper,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  recordBrokerPaperObservation,
} from '../src/trading/broker-paper.mjs';
import { buildBrokerPaperIntent } from '../src/trading/broker-paper-orchestrator.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';

const now = Date.parse('2026-10-06T00:31:05Z');
const at = new Date(now).toISOString();

function fixture() {
  const state = {
    status: 'running',
    config: { ...MARKET_CONFIG },
    brokerPaper: createBrokerPaperBook({ now }),
  };
  const book = state.brokerPaper;
  configureBrokerPaper(
    book,
    {
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
      accountReadReady: true,
      adapterId: 'test',
    },
    now,
  );
  const account = {
    cash: 10_000_000,
    positions: [],
    openOrders: [],
  };
  recordBrokerPaperObservation(
    book,
    {
      ...account,
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    book,
    {
      accountId: 'paper-krw',
      actor: 'test',
      reason: 'fixture',
    },
    now,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: 'paper-krw',
      internal: account,
      broker: account,
    },
    now,
  );
  ensureIntraday(state, now);
  startBrokerIntraday(state, { actor: 'test', reason: 'fixture' }, now);
  const asset = {
    symbol: '123456.KQ',
    currency: 'KRW',
    exchange: 'KRX',
    market: 'KR',
    price: 1000,
    at,
    provider: 'KIS paper WebSocket',
    bid: 999,
    ask: 1001,
    bidSize: 10,
    askSize: 10,
    bookAt: at,
    eventRisk: { status: 'clear' },
    bars: Array.from({ length: 5 }, (_, i) => ({
      at: new Date(now - (5 - i) * 60_000 - 5000).toISOString(),
      close: 1000,
      volume: 100_000,
    })),
  };
  state.intraday.candidates = [asset];
  state.intraday.quotes[asset.symbol] = asset;
  state.intraday.references = {
    '^KQ11': {
      provider: 'KIS paper WebSocket',
      at,
      return5Pct: 0.1,
      dayChangePct: 0.5,
    },
  };
  const trade = {
    id: 'kis-intraday:executable-quote',
    origin: 'broker-intraday',
    symbol: asset.symbol,
    currency: 'KRW',
    strategyId: 'intraday-vwap-reclaim',
    policyVersion: INTRADAY_POLICY,
    configurationKey: INTRADAY_CONFIG_KEY,
    cohort: 'exact-vwap:completed-bars',
    sessionDate: '2026-10-06',
    status: 'awaiting_entry',
    signalAt: at,
    expiresAt: new Date(now + 60_000).toISOString(),
    quantity: 1,
    outcome: { status: 'open' },
    signalEvidence: {
      version: 'completed-signal-v1',
      strategyId: 'intraday-vwap-reclaim',
      signalAt: at,
      barAt: new Date(now - 65_000).toISOString(),
      triggerPrice: 997,
      completedClose: 1000,
    },
    plan: {
      referenceLastPrice: 1000,
      entryCeilingPrice: 1002.5015,
      entryPrice: 1002.5015,
      stopPrice: 984,
      targetPrice: 1035,
      maxQuantity: 1,
      riskPerShare: 23.5065,
      cost: { feeBps: 5, slippageBps: 10, sellTaxBps: 20 },
    },
  };
  book.intraday.trades.push(trade);
  const operation = {
    kind: 'quote',
    leg: 'entry',
    tradeId: trade.id,
    accountId: 'paper-krw',
    market: 'KR',
    exchange: 'KRX',
    symbol: asset.symbol,
  };
  const quote = {
    symbol: asset.symbol,
    brokerSymbol: '123456',
    market: 'KR',
    exchange: 'KRX',
    currency: 'KRW',
    provider: 'KIS Open API paper REST',
    approvedForPaper: true,
    executionPolicy: 'intraday-book',
    price: 1000,
    at,
    bid: 999,
    ask: 1001,
    bidSize: 10,
    askSize: 10,
    bookAt: at,
    tickSize: 1,
  };
  return { state, asset, trade, operation, quote };
}

void test('executable quote retains WebSocket signal context without mutating the cached asset', () => {
  const { state, asset, operation, quote } = fixture();
  const before = structuredClone(asset);
  const intent = buildBrokerPaperIntent(state, operation, quote, now);
  assert.equal(intent.quantity, 1);
  assert.equal(intent.limitPrice, 1001);
  assert.deepEqual(state.intraday.quotes[asset.symbol], before);
});

void test('latest executable spread overrides a still-fresh cached narrow spread', () => {
  const { state, operation, quote } = fixture();
  assert.throws(
    () => buildBrokerPaperIntent(state, operation, { ...quote, bid: 900 }, now),
    (error) => {
      assert.ok(error.reasons.includes('wide_spread'));
      assert.equal(error.diagnostics.bid, 900);
      assert.equal(error.diagnostics.ask, 1001);
      assert.equal(error.diagnostics.bookAt, at);
      return true;
    },
  );
});

void test('latest executable ask depth cannot fall back to the cached available size', () => {
  for (const askSize of [0, undefined]) {
    const { state, operation, quote } = fixture();
    assert.throws(
      () =>
        buildBrokerPaperIntent(state, operation, { ...quote, askSize }, now),
      (error) => error.reasons.includes('fresh_book_required'),
    );
  }
});

void test('cost gate uses the latest executable ask with the original signal context', () => {
  const { state, trade, operation, quote } = fixture();
  trade.plan.stopPrice = 990;
  trade.plan.targetPrice = 1023;
  assert.equal(
    buildBrokerPaperIntent(state, operation, quote, now).quantity,
    1,
  );
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        state,
        operation,
        { ...quote, bid: 1001, ask: 1002 },
        now,
      ),
    (error) => error.reasons.includes('cost_dominates'),
  );
});

void test('executable quote does not erase confirmed event and bar liquidity blockers', () => {
  for (const reason of ['halt_or_confirmed_event', 'recent_liquidity']) {
    const { state, asset, operation, quote } = fixture();
    if (reason === 'halt_or_confirmed_event')
      asset.eventRisk.status = 'blocked';
    else asset.bars = [];
    assert.throws(
      () => buildBrokerPaperIntent(state, operation, quote, now),
      (error) => error.reasons.includes(reason),
    );
  }
});
