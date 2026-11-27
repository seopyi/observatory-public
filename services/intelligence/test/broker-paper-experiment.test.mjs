import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBrokerPaperBook,
  configureBrokerPaper,
  recordBrokerPaperObservation,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  engageKillSwitch,
  releaseKillSwitch,
  planBrokerPaperOrder,
  beginBrokerSubmission,
  acceptBrokerOrder,
  recordBrokerFill,
} from '../src/trading/broker-paper.mjs';
import {
  startBrokerPaperExperiment,
  syncBrokerPaperExperiment,
  brokerExperimentSummary,
} from '../src/trading/broker-paper-experiment.mjs';
import {
  selectBrokerPaperOperation,
  buildBrokerPaperIntent,
} from '../src/trading/broker-paper-orchestrator.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';

const now = Date.parse('2026-10-02T05:00:00Z');
const iso = (at) => new Date(at).toISOString();

test('a reconciliation block remains the displayed decision even when the market is closed', () => {
  const value = state();
  startBrokerPaperExperiment(
    value,
    { actor: 'test', reason: 'forward trial' },
    now,
  );
  const book = value.brokerPaper;
  book.experiment.lastDecision = {
    at: iso(now),
    status: 'waiting',
    reason: '국내 정규장 마감',
  };
  book.reconciliation['paper-krw'] = {
    at: iso(now),
    status: 'blocked',
    differences: [{ kind: 'cash', internal: 10000000, broker: 9999900 }],
  };
  const summary = brokerExperimentSummary(book, now);
  assert.equal(summary.lastDecision.status, 'blocked');
  assert.match(summary.lastDecision.reason, /대사.*100 KRW/);
  assert.equal(summary.pnl, null);
});
function state() {
  const book = createBrokerPaperBook({ now });
  configureBrokerPaper(
    book,
    {
      adapterId: 'test',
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
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 10_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    book,
    { accountId: 'paper-krw', actor: 'test', reason: 'empty account' },
    now,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: 'paper-krw',
      internal: { cash: 10_000_000, positions: [], openOrders: [] },
      broker: { cash: 10_000_000, positions: [], openOrders: [] },
    },
    now,
  );
  return {
    status: 'running',
    config: { ...MARKET_CONFIG },
    brokerPaper: book,
    hybridExperiment: { autoPaperTrades: [] },
    strategyEvidence: {},
    benchmarks: [
      {
        symbol: '^KS11',
        name: 'KOSPI',
        synthetic: false,
        state: 'ready',
        price: 3000,
        at: iso(now - 45_000),
        receivedAt: iso(now - 45_000),
        maxAgeSeconds: 120,
        sessionEnd: iso(now + 90 * 60_000),
        features: {
          sma20: 2900,
          sma60: 2800,
          return20: 2,
          realizedVol20: 20,
          dayChangePct: 1,
          asOf: '2026-10-01',
        },
      },
    ],
    instruments: [
      {
        symbol: '005930.KS',
        name: '삼성전자',
        market: '한국',
        currency: 'KRW',
        benchmark: '^KS11',
        synthetic: false,
        state: 'ready',
        tradable: true,
        provider: 'KIS Open API paper REST',
        brokerPaperEligible: true,
        price: 80_000,
        at: iso(now),
        receivedAt: iso(now),
        maxAgeSeconds: 90,
        sessionEnd: iso(now + 90 * 60_000),
        entryUniverseAllowed: true,
        availableQuantity: 100,
        indicators: { lastClose: 79000, sma60: 75000 },
        features: {
          atr14: 2000,
          averageTradingValue20: 2e9,
          extensionAtr: 1,
          sma20: 78000,
          sma60: 75000,
          return60: 5,
          return20: 4,
          asOf: '2026-10-01',
          atrPct: 2,
          realizedVol20: 20,
        },
        eventRisk: { status: 'clear' },
        assessment: {
          decisionRoute: { route: 'REVIEW', automationEligible: false },
        },
      },
    ],
  };
}
const start = (s) =>
  startBrokerPaperExperiment(
    s,
    { actor: 'owner', reason: 'paper validation' },
    now,
  );
const quote = {
  symbol: '005930.KS',
  market: 'KR',
  exchange: 'KRX',
  currency: 'KRW',
  approvedForPaper: true,
  price: 80_000,
  at: iso(now),
};

test('US experiment has an independent baseline, daily signal and one-share order intent', () => {
  const s = state();
  start(s);
  const kr = JSON.stringify(s.brokerPaper.experiment);
  const at = Date.parse('2026-10-02T14:00:00Z');
  const b = s.brokerPaper;
  recordBrokerPaperObservation(
    b,
    {
      accountId: 'paper-usd',
      market: 'US',
      currency: 'USD',
      cash: 100000,
      buyingPower: 100000,
      cashBasis: 'paper-buying-power',
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: at,
    },
    at,
  );
  establishBrokerPaperBaseline(
    b,
    {
      accountId: 'paper-usd',
      actor: 'test',
      reason: 'verified paper buying power',
    },
    at,
  );
  const exp = startBrokerPaperExperiment(
    s,
    { currency: 'USD', actor: 'owner', reason: 'US paper validation' },
    at,
  );
  assert.equal(JSON.stringify(b.experiment), kr);
  assert.equal(exp.initialEquity, 100000);
  assert.deepEqual(exp.symbols, ['AAPL', 'MSFT', 'NVDA']);
  const instrument = s.instruments[0];
  Object.assign(instrument, {
    symbol: 'AAPL',
    currency: 'USD',
    exchange: 'NASD',
    benchmark: 'SPY',
    price: 200,
    at: iso(at),
    receivedAt: iso(at),
    sessionEnd: iso(at + 3600000),
    indicators: { lastClose: 199, sma60: 180 },
  });
  Object.assign(instrument.features, { atr14: 3, sma20: 190, sma60: 180 });
  s.benchmarks = [
    {
      ...s.benchmarks[0],
      symbol: 'SPY',
      at: iso(at),
      receivedAt: iso(at),
      sessionEnd: iso(at + 3600000),
    },
  ];
  const operation = selectBrokerPaperOperation(s, at);
  assert.equal(operation.accountId, 'paper-usd');
  const intent = buildBrokerPaperIntent(
    s,
    operation,
    {
      ...quote,
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      exchange: 'NASD',
      price: 200,
      at: iso(at),
    },
    at,
  );
  assert.equal(intent.quantity, 1);
  assert.equal(exp.trades[0].sessionDate, '2026-10-02');
  assert.equal(brokerExperimentSummary(b, at, 'USD').filledEntries, 0);
  syncBrokerPaperExperiment(s, at + 1000);
  assert.equal(exp.trades.length, 1);
  const afterExpiry = at + 11 * 60_000;
  const retry = structuredClone(s);
  retry.brokerPaper.observations['paper-usd'].observedAt = iso(afterExpiry);
  retry.instruments[0].at = iso(afterExpiry);
  retry.instruments[0].receivedAt = iso(afterExpiry);
  retry.benchmarks[0].at = iso(afterExpiry);
  retry.benchmarks[0].receivedAt = iso(afterExpiry);
  const withBrokerOrder = structuredClone(retry);
  withBrokerOrder.brokerPaper.orders.push({
    sourceTradeId: exp.trades[0].id,
    leg: 'entry',
    state: 'cancelled',
  });
  syncBrokerPaperExperiment(withBrokerOrder, afterExpiry);
  assert.equal(withBrokerOrder.brokerPaper.usExperiment.trades.length, 1);
  syncBrokerPaperExperiment(retry, afterExpiry);
  assert.deepEqual(
    retry.brokerPaper.usExperiment.trades.map((t) => t.status),
    ['expired', 'awaiting_entry'],
  );
  assert.match(retry.brokerPaper.usExperiment.trades[1].signalKey, /:retry:2$/);
  syncBrokerPaperExperiment(retry, afterExpiry);
  assert.equal(retry.brokerPaper.usExperiment.trades.length, 2);
  b.observations['paper-usd'].cash = 99000;
  b.observations['paper-usd'].equity = 99000;
  b.observations['paper-usd'].observedAt = iso(at + 2000);
  syncBrokerPaperExperiment(s, at + 2000);
  assert.ok(exp.haltedAt);
  assert.equal(b.experiment.haltedAt, undefined);
  assert.equal(b.killSwitches.accounts['paper-usd'].active, true);
});

test('paper experiment freezes one-share risk and stays separate from promotion/simulated fills', () => {
  const s = state();
  start(s);
  s.config.riskPerTradePct = 10;
  s.config.allocationPct = 100;
  const operation = selectBrokerPaperOperation(s, now);
  assert.equal(operation.leg, 'entry');
  const intent = buildBrokerPaperIntent(s, operation, quote, now);
  assert.equal(intent.quantity, 1);
  assert.equal(s.brokerPaper.experiment.config.riskPerTradePct, 0.5);
  assert.equal(s.brokerPaper.experiment.trades[0].filledAt, null);
  assert.equal(s.hybridExperiment.autoPaperTrades.length, 0);
  assert.deepEqual(s.strategyEvidence, {});
  assert.equal(brokerExperimentSummary(s.brokerPaper, now).filledEntries, 0);
  const restored = JSON.parse(JSON.stringify(s));
  assert.equal(
    selectBrokerPaperOperation(restored, now).tradeId,
    operation.tradeId,
  );
  assert.equal(restored.brokerPaper.experiment.trades.length, 1);
});

test('accepted unfilled experiment entries remain pending until their order deadline', () => {
  const s = state();
  start(s);
  const operation = selectBrokerPaperOperation(s, now);
  const intent = buildBrokerPaperIntent(s, operation, quote, now);
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, now);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(
    s.brokerPaper,
    order.clientOrderId,
    'pending-one-share',
    now,
  );
  assert.equal(selectBrokerPaperOperation(s, now + 30_000), null);
  assert.equal(s.brokerPaper.experiment.trades[0].status, 'awaiting_entry');
  const expired = selectBrokerPaperOperation(s, now + 121_000);
  assert.equal(expired.kind, 'cancel');
  assert.equal(expired.clientOrderId, order.clientOrderId);
});

test('accepted closing auction orders survive signal expiry and wait for the closing execution', () => {
  const s = state();
  start(s);
  const operation = selectBrokerPaperOperation(s, now);
  const intent = buildBrokerPaperIntent(s, operation, quote, now);
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, now);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(
    s.brokerPaper,
    order.clientOrderId,
    'closing-auction-order',
    now,
  );
  order.createdAt = '2026-10-02T06:20:02Z';
  const waitingAt = Date.parse('2026-10-02T06:28:00Z');
  s.brokerPaper.observations['paper-krw'].observedAt = iso(waitingAt);
  s.instruments[0].at = iso(waitingAt);
  s.benchmarks[0].at = iso(waitingAt);
  assert.equal(selectBrokerPaperOperation(s, waitingAt), null);
  assert.equal(s.brokerPaper.experiment.trades[0].status, 'awaiting_entry');
  assert.equal(s.brokerPaper.experiment.trades[0].filledAt, null);
  assert.equal(
    selectBrokerPaperOperation(s, Date.parse('2026-10-02T06:30:31Z')).kind,
    'cancel',
  );
});

test('unapproved feeds, expired indices, news risk, paused runs and excessive one-share risk cannot open positions', () => {
  const changes = [
    (s) => {
      s.instruments[0].provider = 'Yahoo Finance';
    },
    (s) => {
      s.instruments[0].brokerPaperEligible = false;
    },
    (s) => {
      s.benchmarks[0].at = iso(now - 121_000);
    },
    (s) => {
      s.instruments[0].eventRisk.status = 'blocked';
    },
    (s) => {
      s.instruments[0].eventIntelligence = { entryAllowed: false };
    },
    (s) => {
      s.status = 'paused';
    },
    (s) => {
      s.instruments[0].features.atr14 = 50_000;
    },
    (s) => {
      s.instruments[0].price = 1_800_000;
    },
  ];
  for (const change of changes) {
    const s = state();
    start(s);
    change(s);
    assert.equal(selectBrokerPaperOperation(s, now), null);
    assert.equal(s.brokerPaper.experiment.trades.length, 0);
  }
});

test('activation needs a fresh reconciled empty account and cannot erase earlier trials', () => {
  const s = state();
  s.brokerPaper.observations['paper-krw'].positions.push({
    symbol: '005930',
    quantity: 1,
  });
  assert.throws(() => start(s), /보유분/);
  s.brokerPaper.observations['paper-krw'].positions = [];
  engageKillSwitch(
    s.brokerPaper,
    { scope: 'system', reason: 'failed quote' },
    now,
  );
  assert.throws(() => start(s), /비상정지/);
  releaseKillSwitch(
    s.brokerPaper,
    { scope: 'system', actor: 'test', reason: 'recovered' },
    now,
  );
  start(s);
  const domesticOnly = state();
  domesticOnly.brokerPaper.observations['paper-usd'] = {
    observedAt: iso(now - 180_000),
    positions: [],
    openOrders: [],
  };
  start(domesticOnly);
  assert.equal(domesticOnly.brokerPaper.experiment.enabled, true);
  s.brokerPaper.experiment.enabled = false;
  assert.throws(() => start(s), /초기화/);
});

test('actual broker fills drive stop exits, completion and account net P&L', () => {
  const s = state();
  start(s);
  const op = selectBrokerPaperOperation(s, now);
  const intent = buildBrokerPaperIntent(s, op, quote, now);
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, now);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(s.brokerPaper, order.clientOrderId, 'broker-buy', now);
  recordBrokerFill(
    s.brokerPaper,
    order.clientOrderId,
    { executionId: 'buy-fill', quantity: 1, price: 80000, fee: 0 },
    now,
  );
  s.instruments[0].price = 76000;
  s.instruments[0].at = iso(now + 60_000);
  s.brokerPaper.observations['paper-krw'].observedAt = iso(now + 60_000);
  s.brokerPaper.observations['paper-krw'].equity = 9_995_000;
  const exit = selectBrokerPaperOperation(s, now + 60_000);
  assert.equal(exit.leg, 'exit');
  const sale = buildBrokerPaperIntent(
    s,
    exit,
    { ...quote, price: 76000, at: iso(now + 60_000) },
    now + 60_000,
  );
  assert.equal(sale.quantity, 1);
  const { order: sell } = planBrokerPaperOrder(
    s.brokerPaper,
    sale,
    now + 60_000,
  );
  beginBrokerSubmission(s.brokerPaper, sell.clientOrderId, now + 60_000);
  acceptBrokerOrder(
    s.brokerPaper,
    sell.clientOrderId,
    'broker-sell',
    now + 60_000,
  );
  recordBrokerFill(
    s.brokerPaper,
    sell.clientOrderId,
    { executionId: 'sell-fill', quantity: 1, price: 76000, fee: 0 },
    now + 60_000,
  );
  syncBrokerPaperExperiment(s, now + 60_000);
  const summary = brokerExperimentSummary(s.brokerPaper, now + 60_000);
  assert.equal(summary.completedTrades, 1);
  assert.equal(summary.pnl, -5000);
  assert.equal(brokerExperimentSummary(s.brokerPaper, now + 200_000).pnl, null);
  assert.equal(s.hybridExperiment.autoPaperTrades.length, 0);
});

test('mark-to-market loss halts new entries, preserves diagnostic cause and remains stopped after recovery', () => {
  const s = state();
  start(s);
  syncBrokerPaperExperiment(s, now);
  s.brokerPaper.observations['paper-krw'].equity = 9_890_000;
  syncBrokerPaperExperiment(s, now + 1000);
  assert.ok(s.brokerPaper.experiment.haltedAt);
  assert.equal(s.brokerPaper.killSwitches.accounts['paper-krw'].active, true);
  assert.equal(
    s.brokerPaper.killSwitches.accounts['paper-krw'].diagnostics
      .brokerConnected,
    true,
  );
  s.brokerPaper.observations['paper-krw'].equity = 10_000_000;
  syncBrokerPaperExperiment(s, now + 2000);
  assert.ok(s.brokerPaper.experiment.haltedAt);
  assert.equal(selectBrokerPaperOperation(s, now + 2000), null);
});
