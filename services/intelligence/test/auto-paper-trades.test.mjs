import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAutoPaperTrades } from '../src/trading/auto-paper-trades.mjs';
import { updateRecommendationOutcomes } from '../src/trading/recommendation-outcomes.mjs';

const at = Date.parse('2026-09-26T01:00:00Z');
const route = (patch = {}) => ({
  route: 'AUTO_PAPER',
  score: 88,
  policyVersion: 'hybrid-shadow-v6',
  configurationKey: 'config-a',
  strategyId: 'breakout',
  evaluatedAt: new Date(at).toISOString(),
  expiresAt: new Date(at + 300_000).toISOString(),
  hardBlocks: [],
  plan: {
    entryPrice: 100,
    stopPrice: 95,
    targetPrice: 110,
    initialRisk: 5,
    maxQuantity: 3,
    cost: { feeBps: 0, sellTaxBps: 0, slippageBps: 0 },
  },
  ...patch,
});
const bar = (minute, patch = {}) => ({
  at: new Date(at + minute * 60_000).toISOString(),
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 100,
  ...patch,
});
const instrument = (time, decisionRoute = route(), bars = []) => ({
  symbol: 'TEST',
  name: '테스트',
  currency: 'KRW',
  market: '한국',
  sessionDate: '2026-09-26',
  at: new Date(time).toISOString(),
  price: 100,
  state: 'ready',
  eventRisk: { status: 'clear' },
  intraday: { oneMinute: bars },
  assessment: {
    regime: { code: 'TREND_UP' },
    decisionRoute,
  },
});

test('AUTO_PAPER waits for a later minute and never mutates the price account', () => {
  const state = {
    id: 'market',
    config: { maxHoldingDays: 10 },
    cash: 1_000_000,
    positions: [{ symbol: 'KEEP' }],
  };
  syncAutoPaperTrades(state, [instrument(at)], at);
  const trade = state.hybridExperiment.autoPaperTrades[0];
  assert.equal(trade.status, 'awaiting_entry');
  assert.equal(trade.brokerSubmitted, false);

  const next = instrument(at + 120_000, route(), [
    bar(-1),
    bar(1, { high: 111 }),
  ]);
  syncAutoPaperTrades(state, [next], at + 120_000);
  assert.equal(trade.status, 'open');
  assert.equal(trade.fill.at, new Date(at + 120_000).toISOString());
  assert.equal(trade.quantity, 3);

  updateRecommendationOutcomes(state, [next], at + 120_000);
  assert.equal(trade.status, 'open');
  assert.equal(trade.outcome.observedBars, 0);
  updateRecommendationOutcomes(
    state,
    [instrument(at + 240_000, route(), [bar(3, { high: 111 })])],
    at + 240_000,
  );
  assert.equal(trade.status, 'closed');
  assert.equal(trade.outcome.exitKind, 'target');
  assert.equal(trade.outcome.r, 2);
  assert.equal(state.cash, 1_000_000);
  assert.deepEqual(state.positions, [{ symbol: 'KEEP' }]);
  assert.equal(state.brokerPaper, undefined);
});

test('AUTO_PAPER intent is cancelled when revalidation no longer qualifies', () => {
  const state = { id: 'market', config: {} };
  syncAutoPaperTrades(state, [instrument(at)], at);
  const blocked = route({
    route: 'BLOCK',
    hardBlocks: ['중요 공시 위험'],
  });
  syncAutoPaperTrades(
    state,
    [instrument(at + 60_000, blocked, [bar(1)])],
    at + 60_000,
  );
  const trade = state.hybridExperiment.autoPaperTrades[0];
  assert.equal(trade.status, 'cancelled');
  assert.equal(trade.closeReason, '중요 공시 위험');
  assert.equal(trade.fill, null);
});

test('one AUTO_PAPER signal is recorded per strategy configuration and session', () => {
  const state = { id: 'market', config: {} };
  syncAutoPaperTrades(state, [instrument(at)], at);
  syncAutoPaperTrades(state, [instrument(at + 1_000)], at + 1_000);
  assert.equal(state.hybridExperiment.autoPaperTrades.length, 1);

  const changed = route({ configurationKey: 'config-b' });
  syncAutoPaperTrades(state, [instrument(at + 2_000, changed)], at + 2_000);
  assert.equal(state.hybridExperiment.autoPaperTrades.length, 2);
  assert.equal(
    state.hybridExperiment.autoPaperTrades.filter(
      (item) => item.configurationKey === 'config-a',
    )[0].status,
    'cancelled',
  );
});

test('a gap raises per-share risk, reduces quantity and retains the frozen stop ratio', () => {
  const state = { id: 'market', config: {} };
  syncAutoPaperTrades(state, [instrument(at)], at);
  const changedRisk = route({
    plan: {
      ...route().plan,
      stopPrice: 99,
      initialRisk: 1,
      targetPrice: 102,
      maxQuantity: 50,
    },
  });
  const repriced = instrument(at + 120_000, changedRisk, [
    bar(1, { open: 120, high: 121, low: 119, close: 120 }),
  ]);
  repriced.price = 120;
  syncAutoPaperTrades(state, [repriced], at + 120_000);
  const trade = state.hybridExperiment.autoPaperTrades[0];
  assert.equal(trade.plan.initialRisk, 6);
  assert.equal(trade.quantity, 2);
  assert.ok(trade.quantity * trade.plan.initialRisk <= 3 * 5);
});

test('an AUTO_PAPER fill cannot precede creation or use an unfinished minute', () => {
  const state = { id: 'market', config: {} };
  syncAutoPaperTrades(state, [instrument(at)], at + 90_000);
  const trade = state.hybridExperiment.autoPaperTrades[0];
  syncAutoPaperTrades(
    state,
    [instrument(at + 150_000, route(), [bar(1), bar(2)])],
    at + 150_000,
  );
  assert.equal(trade.status, 'awaiting_entry');
  syncAutoPaperTrades(
    state,
    [instrument(at + 180_000, route(), [bar(1), bar(2)])],
    at + 180_000,
  );
  assert.equal(trade.fill.at, new Date(at + 180_000).toISOString());
});

test('missing expiry fails closed both when creating and when restoring an intent', () => {
  const state = { id: 'market', config: {} };
  syncAutoPaperTrades(
    state,
    [instrument(at, route({ expiresAt: undefined }))],
    at,
  );
  assert.equal(state.hybridExperiment.autoPaperTrades.length, 0);
  syncAutoPaperTrades(state, [instrument(at)], at);
  const trade = state.hybridExperiment.autoPaperTrades[0];
  trade.expiresAt = 'invalid';
  syncAutoPaperTrades(
    state,
    [instrument(at + 120_000, route(), [bar(1)])],
    at + 120_000,
  );
  assert.equal(trade.status, 'expired');
  assert.equal(trade.fill, null);
});
