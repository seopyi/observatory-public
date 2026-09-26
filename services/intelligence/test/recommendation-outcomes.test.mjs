import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeRecommendationOutcomes,
  updateRecommendationOutcomes,
} from '../src/trading/recommendation-outcomes.mjs';

const at = Date.parse('2026-09-26T01:00:00Z');
const plan = {
  entryPrice: 100,
  stopPrice: 95,
  targetPrice: 110,
  initialRisk: 5,
  cost: { feeBps: 0, sellTaxBps: 0, slippageBps: 0 },
};
const recommendation = (patch = {}) => ({
  strategyId: 'breakout',
  regimeCode: 'TREND_UP',
  scoreBucket: '80-89',
  createdAt: new Date(at).toISOString(),
  symbol: 'TEST',
  marketAt: new Date(at).toISOString(),
  outcome: {
    status: 'open',
    plan,
    maxHoldingAt: new Date(at + 86_400_000).toISOString(),
    lastBarAt: null,
    maxFavorableR: 0,
    maxAdverseR: 0,
    observedBars: 0,
  },
  ...patch,
});
const instrument = (bars, patch = {}) => ({
  symbol: 'TEST',
  state: 'ready',
  price: 100,
  at: new Date(at + 120_000).toISOString(),
  intraday: { oneMinute: bars },
  eventRisk: { status: 'clear' },
  ...patch,
});
const bar = (minute, values) => ({
  at: new Date(at + minute * 60_000).toISOString(),
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 100,
  ...values,
});

test('future completed minutes close a target and record R', () => {
  const row = recommendation();
  const state = { recommendations: [row] };
  updateRecommendationOutcomes(
    state,
    [instrument([bar(1, { high: 111 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.exitKind, 'target');
  assert.equal(row.outcome.r, 2);
  assert.equal(row.outcome.observedBars, 1);
});

test('a gap through the stop uses the worse open', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1, { open: 90, high: 92, low: 89, close: 91 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.exitMarketPrice, 90);
  assert.equal(row.outcome.r, -2);
});

test('a one-minute bar touching both levels is excluded as ambiguous', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1, { high: 111, low: 94 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.status, 'ambiguous');
  assert.equal(row.outcome.r, null);
});

test('summaries separate user choices and never treat open rows as results', () => {
  const rows = [
    recommendation({ userVerdict: 'approve' }),
    recommendation({ userVerdict: 'reject' }),
    recommendation(),
  ];
  rows[0].outcome.status = 'closed';
  rows[0].outcome.r = 1;
  rows[1].outcome.status = 'closed';
  rows[1].outcome.r = -1;
  const result = summarizeRecommendationOutcomes(rows);
  assert.equal(result.count, 2);
  assert.equal(result.open, 1);
  assert.equal(result.averageR, 0);
  assert.equal(result.byVerdict.approve.averageR, 1);
  assert.equal(result.byVerdict.reject.averageR, -1);
  assert.match(result.claim, /198개 부족/);
});

test('promotion uses only frozen rows from completed calendar windows', () => {
  const rows = [];
  for (const [window, month] of [
    ['2026-07', '07'],
    ['2026-08', '08'],
  ]) {
    for (let index = 0; index < 100; index += 1) {
      const r = index < 60 ? 1 : -0.5;
      const row = recommendation({
        createdAt: `2026-${month}-15T01:00:00.000Z`,
        evaluation: {
          policyVersion: 'hybrid-forward-v1',
          decisionPolicyVersion: 'hybrid-shadow-v1',
          configurationKey: 'config-a',
          window,
          frozenAtCreation: true,
        },
      });
      row.outcome.status = 'closed';
      row.outcome.closedAt = `2026-${month}-15T02:00:00.000Z`;
      row.outcome.exitMarketPrice = 100 + r * 5;
      row.outcome.r = r;
      rows.push(row);
    }
  }
  const currentWindow = recommendation({
    evaluation: {
      policyVersion: 'hybrid-forward-v1',
      decisionPolicyVersion: 'hybrid-shadow-v1',
      configurationKey: 'config-a',
      window: '2026-09',
      frozenAtCreation: true,
    },
  });
  currentWindow.outcome.status = 'closed';
  currentWindow.outcome.closedAt = '2026-09-20T02:00:00.000Z';
  currentWindow.outcome.exitMarketPrice = 50;
  currentWindow.outcome.r = -10;
  rows.push(currentWindow);
  const otherConfiguration = recommendation({
    evaluation: {
      policyVersion: 'hybrid-forward-v1',
      decisionPolicyVersion: 'hybrid-shadow-v1',
      configurationKey: 'config-b',
      window: '2026-08',
      frozenAtCreation: true,
    },
  });
  otherConfiguration.outcome.status = 'closed';
  otherConfiguration.outcome.closedAt = '2026-08-20T02:00:00.000Z';
  otherConfiguration.outcome.exitMarketPrice = 50;
  otherConfiguration.outcome.r = -10;
  rows.push(otherConfiguration);

  const result = summarizeRecommendationOutcomes(
    rows,
    Date.parse('2026-09-26T00:00:00Z'),
    'config-a',
  );
  const evidence = result.promotionByStrategy.breakout;
  assert.equal(evidence.closedTrades, 200);
  assert.equal(evidence.completedWindows, 2);
  assert.equal(evidence.positiveWindows, 2);
  assert.equal(evidence.eligible, true);
  assert.equal(result.byRegime.TREND_UP.count, 202);
  assert.equal(result.byScoreBucket['80-89'].count, 202);
});

test('a measured set without losses records an unbounded profit factor', () => {
  const row = recommendation();
  row.outcome.status = 'closed';
  row.outcome.r = 1;
  row.outcome.exitMarketPrice = 105;
  const result = summarizeRecommendationOutcomes([row]);
  assert.equal(result.profitFactor, null);
  assert.equal(result.profitFactorUnbounded, true);
});
