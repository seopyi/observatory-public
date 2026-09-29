import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotState } from '../src/trading/engine.mjs';
import {
  createMarketState,
  upgradeEvidenceState,
} from '../src/trading/market-engine.mjs';
import { buildMarketTradingView } from '../src/trading/market-view.mjs';
import { createBrokerPaperBook } from '../src/trading/broker-paper.mjs';

const now = Date.parse('2026-09-11T15:00:00Z');
const checkedAt = new Date(now).toISOString();
const news = Array.from({ length: 6 }, (_, i) => ({
  id: `news-${i}`,
  title: `Actual disclosure ${i}`,
  source: 'Disclosure feed',
  url: `https://example.com/disclosure/${i}`,
}));

function sampleState() {
  const state = upgradeEvidenceState(createMarketState(now), now);
  const bars = Array.from({ length: 260 }, (_, i) => ({
    at: new Date(now - (260 - i) * 86_400_000).toISOString(),
    date: `daily-${i}`,
    open: 90 + i / 20,
    high: 110 + i / 20,
    low: 85 + i / 20,
    close: 100 + i / 20,
    adjustedClose: 100 + i / 20,
    volume: 1_000_000 + i,
  }));
  const risk = {
    stopPrice: 98,
    targetPrice: 110,
    riskBudget: 50,
    maxQuantity: 10,
    atrAtEntry: 2,
    riskPerShare: 3,
    peakPrice: 108,
    sector: 'Information technology',
  };
  const instrument = {
    symbol: 'AAPL',
    name: 'Apple',
    currency: 'USD',
    market: '미국',
    price: 106.15,
    state: 'ready',
    provider: 'Actual price provider',
    sourceUrl: 'https://example.com/quote/AAPL',
    at: checkedAt,
    receivedAt: checkedAt,
    detail: 'latest observed price',
    tradable: true,
    entryUniverseAllowed: true,
    selectionReason: 'liquid listing',
    bars,
    indicators: {
      sma20: 100,
      sma60: 95,
      volumeRatio: 1.5,
      asOf: '2026-09-10',
      priceAboveSmaPct: 6.15,
    },
    assessment: {
      eligible: true,
      reason: 'Trend and volume conditions met',
      checks: [{ label: 'volume', passed: true, value: '1.5' }],
      setup: 'momentum',
      regime: { code: 'TREND_UP', label: 'Uptrend', benchmark: '^GSPC' },
      relativeStrength: 3,
      candidates: [
        { id: 'momentum', name: 'Momentum', eligible: true, checks: [] },
      ],
    },
    features: {
      atr14: 2,
      distanceHigh252Pct: -2,
      return20: 5,
      extensionAtr: 3,
      averageTradingValue20: 100_000_000,
    },
    relatedNews: news.slice(0, 3),
    availableQuantity: 1000,
    splits: [],
  };
  const evidence = {
    strategy: 'Momentum',
    strategyId: 'momentum',
    strategyVersion: 'evidence-router-v2',
    decisionAt: checkedAt,
    source: instrument.provider,
    sourceUrl: instrument.sourceUrl,
    price: instrument.price,
    marketAt: checkedAt,
    receivedAt: checkedAt,
    indicators: instrument.indicators,
    checks: instrument.assessment.checks,
    regime: instrument.assessment.regime,
    relativeStrength: 3,
    risk,
    fillRisk: { ...risk, maxQuantity: 9 },
    missingEvidence: [],
    newsUsedForDecision: false,
    fillModel: 'Later observed quote with fees and slippage',
    features: instrument.features,
    relatedNews: instrument.relatedNews,
    bars,
  };
  const position = {
    id: 'position-1',
    symbol: 'AAPL',
    name: 'Apple',
    currency: 'USD',
    quantity: 3,
    entryPrice: 100,
    lastPrice: 106.15,
    costBasis: 301,
    openedAt: checkedAt,
    markedAt: checkedAt,
    markStale: true,
    corporateActionBlocked: true,
    risk,
    evidence,
  };
  const pending = {
    id: 'pending-1',
    symbol: 'AAPL',
    currency: 'USD',
    side: 'sell',
    reason: 'Exit signal',
    createdAt: checkedAt,
    expiresAt: new Date(now + 60_000).toISOString(),
    sessionDate: '2026-09-11',
    decisionQuoteAt: checkedAt,
    strategyId: 'momentum',
    evidence,
  };
  state.instruments = [instrument];
  state.benchmarks = [
    { ...instrument, symbol: '^GSPC', regime: instrument.assessment.regime },
  ];
  state.priceHistory = {
    AAPL: bars.slice(-240).map(({ at, close }) => ({ at, price: close })),
  };
  state.equityHistory = bars.map(({ at }, i) => ({
    at,
    USD: 10_000 + i,
    KRW: 10_000_000 + i,
  }));
  for (const account of [state, ...Object.values(state.comparisons)]) {
    account.accounts.USD.cash = 8990;
    account.accounts.USD.realizedPnl = 123;
    account.accounts.USD.fees = 1;
    account.accounts.KRW.blocked = true;
    account.positions = [position];
    account.pending = [pending];
    account.orders = Array.from({ length: 20 }, (_, i) => ({
      id: `${account.id}-order-${i}`,
      eventId: 'event-1',
      symbol: 'AAPL',
      name: 'Apple',
      currency: 'USD',
      side: i % 2 ? 'sell' : 'buy',
      quantity: 3,
      price: 100 + i,
      fee: 0.15,
      reason: `Order reason ${i}`,
      filledAt: checkedAt,
      evidence,
      quote: { at: checkedAt, receivedAt: checkedAt, provider: 'Actual feed' },
    }));
    account.orderCount = 83;
    account.events = Array.from({ length: 40 }, (_, i) => ({
      id: `${account.id}-event-${i}`,
      title: `Decision ${i}`,
      symbol: 'AAPL',
      name: 'Apple',
      kind: 'Price and volume',
      decision: 'skip',
      reason: `Decision reason ${i}`,
      observedAt: checkedAt,
      synthetic: false,
      evidence,
    }));
    account.performance = { USD: { maxDrawdownPct: 1.25 } };
  }
  return state;
}

test('the view reports the currency risk budget and flags a slot-count conflict', () => {
  const state = sampleState();
  const view = buildMarketTradingView(state, 0, news, checkedAt);
  const usd = view.riskBudgets.find((item) => item.currency === 'USD');
  assert.ok(usd);
  // Three shares at a 3 per-share stop distance is 9 of committed planned loss.
  assert.equal(usd.committedRisk, 9);
  assert.equal(usd.openPositions, 1);
  assert.equal(usd.currencyBudget, usd.committedRisk + usd.availableRisk);
  // 1.5% currency budget against a 0.5% per-trade budget funds three full-risk
  // names, while maxPositions says four: the screen has to show that gap.
  assert.equal(usd.fullRiskSlots, 3);
  assert.equal(usd.maxPositions, 4);
  assert.equal(usd.slotsConflict, true);
  assert.ok(view.strategyComparisons.every((child) => child.riskBudgets));
});

test('the view explains that an identified one-share rehearsal can only resume its exit', () => {
  const state = sampleState();
  const book = createBrokerPaperBook({ now });
  book.observations['paper-krw'] = {
    accountId: 'paper-krw',
    market: 'KR',
    currency: 'KRW',
    observedAt: checkedAt,
    cash: 9_726_970,
    positions: [{ symbol: '005930', quantity: 1 }],
    openOrders: [],
    executions: [],
  };
  book.reconciliation['paper-krw'] = { status: 'matched', differences: [] };
  book.orders.push({
    accountId: 'paper-krw',
    strategyId: 'broker-paper-rehearsal',
    symbol: '005930.KS',
    side: 'buy',
    filledQuantity: 1,
    sourceTradeId: 'rehearsal-owned-position',
    state: 'filled',
    history: [],
  });
  state.brokerPaper = book;
  const view = buildMarketTradingView(state, 0, news, checkedAt);
  assert.equal(view.brokerPaperSafety.oneShareRehearsal.mode, 'recover_exit');
  assert.match(view.brokerPaperSafety.oneShareRehearsal.title, /기존 1주 청산/);
  assert.match(view.brokerPaperSafety.oneShareRehearsal.detail, /새 매수 없이/);
});
test('dashboard projection preserves balances, chart points and all main ledger records without modifying state', () => {
  const state = sampleState();
  const before = structuredClone(state);
  const original = snapshotState(state);
  const view = buildMarketTradingView(state, 137, news, checkedAt);
  assert.deepEqual(view.accounts, original.accounts);
  assert.equal(view.positions[0].pnl, 17.45);
  assert.equal(view.positions[0].markStale, true);
  assert.equal(view.positions[0].corporateActionBlocked, true);
  assert.equal(view.positions[0].risk.stopPrice, 98);
  assert.deepEqual(view.priceHistory, state.priceHistory);
  assert.deepEqual(view.equityHistory, state.equityHistory);
  assert.deepEqual(
    view.instruments[0].bars,
    state.instruments[0].bars.map(({ at, close }) => ({ at, close })),
  );
  assert.deepEqual(
    view.instruments[0].assessment,
    state.instruments[0].assessment,
  );
  assert.deepEqual(
    view.instruments[0].relatedNews,
    state.instruments[0].relatedNews,
  );
  assert.deepEqual(view.benchmarks[0].regime, state.benchmarks[0].regime);
  assert.equal(view.orders.length, state.orders.length);
  assert.equal(view.events.length, state.events.length);
  assert.deepEqual(view.journal, state.journal);
  for (let i = 0; i < state.orders.length; i++) {
    const { evidence: beforeEvidence, ...beforeOrder } = state.orders[i];
    const { evidence: afterEvidence, ...afterOrder } = view.orders[i];
    assert.deepEqual(afterOrder, beforeOrder);
    for (const key of [
      'strategy',
      'source',
      'sourceUrl',
      'decisionAt',
      'marketAt',
      'receivedAt',
      'price',
      'checks',
      'indicators',
      'regime',
      'relativeStrength',
      'risk',
      'fillRisk',
      'missingEvidence',
      'newsUsedForDecision',
      'fillModel',
    ])
      assert.deepEqual(afterEvidence[key], beforeEvidence[key], key);
  }
  assert.deepEqual(view.events[0].evidence, view.orders[0].evidence);
  assert.deepEqual(view.pendingOrders[0].evidence, view.orders[0].evidence);
  assert.deepEqual(view.archivedSimulation, {
    orderCount: 137,
    preserved: true,
  });
  assert.deepEqual(view.collector, {
    connected: true,
    checkedAt,
    items: news.slice(0, 4),
  });
  assert.deepEqual(
    state,
    before,
    'projecting a response cannot rewrite historical evidence',
  );
});

test('comparison portfolios preserve independent balances, position details, pending evidence and recent orders', () => {
  const state = sampleState();
  state.comparisons['observation-baseline'].observationPolicy.privateState = {
    nested: true,
  };
  const view = buildMarketTradingView(state, 0, [], checkedAt);
  assert.equal(view.strategyComparisons.length, 7);
  const featured = view.strategyComparisons.filter((item) => item.featured);
  assert.deepEqual(
    featured.map((item) => [item.id, item.name]),
    [
      ['b2-signals', 'B2 전체 신호'],
      ['toss-rehearsal', '토스 실전 연습'],
    ],
  );
  assert.ok(featured.every((item) => item.purpose));
  for (const comparison of view.strategyComparisons) {
    const original = state.comparisons[comparison.id];
    assert.deepEqual(comparison.accounts, snapshotState(original).accounts);
    assert.deepEqual(comparison.positionsDetail, view.positions);
    assert.equal(comparison.positions, original.positions.length);
    assert.equal(comparison.pending, original.pending.length);
    assert.deepEqual(comparison.pendingOrders, view.pendingOrders);
    assert.equal(comparison.lastOrders.length, 12);
    assert.deepEqual(
      comparison.lastOrders.map(({ id }) => id),
      original.orders.slice(0, 12).map(({ id }) => id),
    );
    assert.deepEqual(
      comparison.lastOrders[0].evidence,
      view.orders[0].evidence,
    );
    assert.equal(comparison.orderCount, 83);
    assert.equal(comparison.lastDecision, original.events[0].reason);
    assert.deepEqual(comparison.performance, original.performance);
    assert.deepEqual(comparison.config, original.config);
  }
  const shortTerm = view.strategyComparisons.find(
    ({ id }) => id === 'observation-baseline',
  );
  const longTerm = view.strategyComparisons.find(
    ({ id }) => id === 'swing-position',
  );
  assert.equal(shortTerm.portfolioId, 'short-term');
  assert.equal(shortTerm.horizon, 'intraday');
  assert.equal(longTerm.portfolioId, 'long-term');
  assert.equal(longTerm.horizon, 'swing');
  assert.equal(shortTerm.policy.privateState, undefined);
  assert.equal(view.comparisons, undefined);
});

test('repeated historical calculation inputs stay in storage and are excluded from the dashboard response', (t) => {
  const state = sampleState();
  const view = buildMarketTradingView(state, 0, [], checkedAt);
  for (const key of [
    'pending',
    'seen',
    'quotes',
    'lastSignals',
    'lastUsedQuotes',
    'tradedSessions',
    'comparisons',
  ])
    assert.equal(view[key], undefined, key);
  for (const record of [
    ...view.orders,
    ...view.events,
    ...view.pendingOrders,
  ]) {
    assert.equal(record.evidence.bars, undefined);
    assert.equal(record.evidence.relatedNews, undefined);
    assert.equal(record.evidence.features, undefined);
  }
  assert.equal(view.positions[0].evidence, undefined);
  assert.equal(view.benchmarks[0].bars, undefined);
  assert.equal(state.orders[0].evidence.bars.length, 260);
  assert.equal(state.events[0].evidence.relatedNews.length, 3);

  // The former response already excluded comparisons, so compare against the
  // main account alone to avoid overstating the savings from its projection.
  const formerMainView = { ...snapshotState(state), comparisons: undefined };
  const previousBytes = Buffer.byteLength(JSON.stringify(formerMainView));
  const nextBytes = Buffer.byteLength(JSON.stringify(view));
  t.diagnostic(
    `Representative response: ${previousBytes} -> ${nextBytes} bytes (${(100 * (1 - nextBytes / previousBytes)).toFixed(1)}% smaller)`,
  );
  assert.ok(
    nextBytes < previousBytes / 5,
    `${previousBytes} -> ${nextBytes} bytes`,
  );
});

test('new or unavailable market feeds and legacy comparison metadata still produce a usable view', () => {
  const state = createMarketState(now);
  state.instruments = [
    { symbol: 'AAPL', state: 'error', detail: 'No quote received' },
  ];
  const child = createMarketState(now);
  state.comparisons = {
    'observation-baseline': child,
    'unlisted-strategy': child,
  };
  const view = buildMarketTradingView(state, undefined, [], checkedAt);
  assert.equal(view.instruments[0].state, 'error');
  assert.equal(view.instruments[0].bars, undefined);
  assert.equal(view.instruments[0].features, undefined);
  assert.equal(view.archivedSimulation.orderCount, 0);
  assert.equal(view.strategyComparisons[0].portfolioId, 'short-term');
  assert.equal(view.strategyComparisons[0].horizon, 'intraday');
  assert.equal(view.strategyComparisons[1].portfolioId, 'signal-comparison');
  assert.equal(view.strategyComparisons[1].horizon, 'signal');
  assert.equal(view.strategyComparisons[1].name, 'unlisted-strategy');
  assert.equal(view.strategyComparisons[1].lastDecision, '판단 대기');
  assert.equal(view.strategyComparisons[1].policy, null);
});

test('the dashboard view carries the newest outage windows and caps the list', () => {
  const state = sampleState();
  state.outages = Array.from({ length: 14 }, (_, i) => ({
    id: `outage-${i}`,
    from: new Date(now - (i + 1) * 3_600_000).toISOString(),
    to: new Date(now - i * 3_600_000).toISOString(),
    minutes: 60,
    positionsHeld: 2,
    pendingOrders: 1,
  }));
  const view = buildMarketTradingView(state, 0, [], checkedAt);
  assert.equal(view.outages.length, 10);
  assert.equal(view.outages[0].id, 'outage-0');
  assert.equal(view.outages[0].minutes, 60);

  const quiet = buildMarketTradingView(sampleState(), 0, [], checkedAt);
  assert.deepEqual(quiet.outages, []);
  assert.equal(quiet.uptime, null);
});

test('uptime is claimed only for the stretch the ledger watched, and never past it', () => {
  const state = sampleState();
  state.marketData.checkedAt = new Date(now).toISOString();
  state.outageWatchSince = new Date(now - 10 * 24 * 60 * 60_000).toISOString();
  state.outageTotalMinutes = 1085;
  const view = buildMarketTradingView(state, 0, [], checkedAt);
  assert.equal(view.uptime.elapsedMinutes, 14_400);
  assert.equal(view.uptime.downtimeMinutes, 1085);
  assert.equal(view.uptime.uptimePct.toFixed(2), '92.47');

  // A total that outruns the watched window would read as negative uptime.
  state.outageTotalMinutes = 99_999;
  const clamped = buildMarketTradingView(state, 0, [], checkedAt);
  assert.equal(clamped.uptime.downtimeMinutes, 14_400);
  assert.equal(clamped.uptime.uptimePct, 0);
});
