import test from 'node:test';
import assert from 'node:assert/strict';
import { syncEventStudy, eventStudyView } from '../src/trading/event-study.mjs';

const now = Date.parse('2026-10-02T14:00:00Z');
const iso = (at) => new Date(at).toISOString();
const plan = {
  entryPrice: 100,
  entryMarketPrice: 100,
  stopPrice: 95,
  targetPrice: 110,
  initialRisk: 5,
  maxQuantity: 10,
  cost: { feeBps: 5, sellTaxBps: 0, slippageBps: 10 },
};
const stock = (at, intel = true, price = 100, bars = []) => ({
  symbol: 'AAPL',
  currency: 'USD',
  market: '미국',
  state: 'ready',
  synthetic: false,
  tradable: true,
  entryUniverseAllowed: true,
  price,
  at: iso(at - 1000),
  receivedAt: iso(at),
  sessionDate: '2026-10-02',
  sessionStart: '2026-10-02T13:30:00Z',
  sessionEnd: '2026-10-02T20:00:00Z',
  benchmark: '^GSPC',
  intraday: { oneMinute: bars },
  assessment: { eligible: true, strategyId: 'trend', decisionRoute: { plan } },
  eventRisk: { status: 'clear' },
  eventIntelligence: {
    assessedAt: iso(at),
    upcoming: [],
    status: intel ? 'clear' : 'hold',
    researchEntryAllowed: intel,
    reasons: ['fixture'],
  },
});
const bar = (at, low = 99, high = 101) => ({
  at: iso(at),
  open: 100,
  close: 100,
  high,
  low,
  volume: 10000,
});
const makeState = () => ({
  config: { maxHoldingDays: 10 },
  accounts: { USD: { blocked: false } },
  orders: [],
  positions: [],
  benchmarks: [],
});

test('paired study cannot fill retroactively, uses identical costs and never writes cash or orders', () => {
  const state = makeState();
  const originalAccounts = structuredClone(state.accounts);
  syncEventStudy(state, [stock(now)], now);
  const pair = state.eventStudy.pairs[0];
  assert.equal(pair.baseline.outcome.status, 'awaiting_entry');
  syncEventStudy(
    state,
    [stock(now + 60_000, true, 100, [bar(now)])],
    now + 60_000,
  );
  assert.equal(pair.baseline.outcome.status, 'awaiting_entry');
  syncEventStudy(
    state,
    [stock(now + 180_000, true, 101, [bar(now + 60_000), bar(now + 120_000)])],
    now + 180_000,
  );
  assert.equal(pair.baseline.outcome.status, 'open');
  assert.equal(pair.baseline.outcome.filledAt, iso(now + 180_000));
  assert.deepEqual(pair.baseline.outcome.plan, pair.events.outcome.plan);
  assert.deepEqual(state.accounts, originalAccounts);
  assert.deepEqual(state.orders, []);
  assert.deepEqual(state.positions, []);
  assert.equal(state.eventStudy.pairs.length, 1);
});

test('new announcement risk on the fill observation records skipped cash rather than dropping the pair', () => {
  const state = makeState();
  syncEventStudy(state, [stock(now)], now);
  syncEventStudy(
    state,
    [stock(now + 180_000, false, 100, [bar(now + 60_000), bar(now + 120_000)])],
    now + 180_000,
  );
  const pair = state.eventStudy.pairs[0];
  assert.equal(pair.baseline.outcome.status, 'open');
  assert.equal(pair.events.outcome.status, 'skipped');
});

test('the paired event arm rechecks a release window that opens after its stored assessment', () => {
  const state = makeState();
  syncEventStudy(state, [stock(now)], now);
  const quote = stock(now + 180_000, true, 100, [
    bar(now + 60_000),
    bar(now + 120_000),
  ]);
  quote.eventIntelligence.assessedAt = iso(now + 170_000);
  quote.eventIntelligence.upcoming = [
    { windowStart: iso(now + 179_000), windowEnd: iso(now + 3600_000) },
  ];
  syncEventStudy(state, [quote], now + 180_000);
  assert.equal(state.eventStudy.pairs[0].baseline.outcome.status, 'open');
  assert.equal(state.eventStudy.pairs[0].events.outcome.status, 'skipped');
});

test('both paired arms must still pass the current account and risk budget before a fill', () => {
  for (const blocked of [true, false]) {
    const state = makeState();
    syncEventStudy(state, [stock(now)], now);
    const quote = stock(now + 180_000, true, 100, [
      bar(now + 60_000),
      bar(now + 120_000),
    ]);
    if (blocked) state.accounts.USD.blocked = true;
    else quote.assessment.decisionRoute.plan = { ...plan, maxQuantity: 0 };
    syncEventStudy(state, [quote], now + 180_000);
    const pair = state.eventStudy.pairs[0];
    assert.equal(pair.baseline.outcome.status, 'unfilled');
    assert.equal(pair.events.outcome.status, 'unfilled');
    assert.deepEqual(state.orders, []);
  }
});

test('unverified paths and open positions cannot qualify; skipped decisions are zero R in paired improvement', () => {
  const state = makeState();
  syncEventStudy(state, [stock(now, false)], now);
  const pair = state.eventStudy.pairs[0];
  pair.baseline.outcome = {
    status: 'closed',
    r: -1.05,
    plan,
    exitMarketPrice: 95,
    filledAt: iso(now),
    closedAt: iso(now + 60_000),
    coverage: { status: 'unverified' },
  };
  assert.equal(eventStudyView(state, now + 60_000).measuredPairs, 0);
  pair.baseline.outcome.coverage.status = 'complete';
  const view = eventStudyView(state, now + 60_000);
  assert.equal(view.measuredPairs, 1);
  assert.equal(view.events.trades, 0);
  assert.equal(view.difference.average, 1.05);
  assert.equal(view.verdict, 'insufficient_evidence');
  assert.equal(view.automaticPromotion, false);
  assert.equal(view.events.maxDrawdownR, 0);
});

test('a settings change does not borrow the prior cohort or retroactively change its frozen evidence', () => {
  const state = makeState();
  syncEventStudy(state, [stock(now)], now);
  const saved = structuredClone(state.eventStudy.pairs[0].intelligence);
  state.config.maxHoldingDays = 20;
  assert.equal(eventStudyView(state, now).totalPairs, 0);
  syncEventStudy(
    state,
    [stock(now + 180_000, false, 100, [bar(now + 60_000)])],
    now + 180_000,
  );
  assert.deepEqual(state.eventStudy.pairs[0].intelligence, saved);
});
