import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decideRecommendation,
  syncRecommendations,
} from '../src/trading/recommendations.mjs';

const at = Date.parse('2026-09-26T01:00:00Z');
const route = {
  route: 'REVIEW',
  score: 78,
  scoreMeaning: '자동매매 적합도이며 예상 승률이 아닙니다.',
  policyVersion: 'hybrid-shadow-v6',
  strategyId: 'breakout',
  evaluatedAt: new Date(at).toISOString(),
  expiresAt: new Date(at + 300_000).toISOString(),
  reviewReasons: ['전략 성과 자료 없음'],
  hardBlocks: [],
  plan: { entryPrice: 100, stopPrice: 95, targetPrice: 110, maxQuantity: 3 },
};
const instrument = (time = at, decisionRoute = route) => ({
  symbol: 'TEST',
  name: '테스트',
  currency: 'KRW',
  market: '한국',
  sessionDate: '2026-09-26',
  at: new Date(time).toISOString(),
  price: 100,
  intraday: {
    oneMinute: [
      {
        at: new Date(time - 60_000).toISOString(),
        open: 99,
        high: 101,
        low: 98,
        close: 100,
        volume: 100,
      },
    ],
  },
  assessment: { setup: '돌파', decisionRoute },
});
const recommendations = (state) => state.hybridExperiment.recommendations;
const actions = (state) => state.hybridExperiment.actions;

test('review routes create one stable recommendation per signal', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(state, [instrument()], at);
  syncRecommendations(state, [instrument(at + 60_000)], at + 60_000);
  assert.equal(recommendations(state).length, 1);
  assert.equal(recommendations(state)[0].status, 'pending');
  assert.equal(recommendations(state)[0].plan.stopPrice, 95);
  assert.equal(recommendations(state)[0].evaluation.window, '2026-09');
  assert.equal(
    recommendations(state)[0].evaluation.eligibleFromWindow,
    '2026-10',
  );
  assert.equal(recommendations(state)[0].evaluation.fullWindowEligible, false);
  assert.equal(
    Object.values(state.hybridExperiment.validationCohorts)[0]
      .eligibleFromWindow,
    '2026-10',
  );
  assert.equal(state.recommendations, undefined);
  assert.equal(state.hybridExperiment.mode, 'shadow');
});

test('the cohort starts before a signal and only the next full market month qualifies', () => {
  const state = { id: 'market', recommendations: [] };
  const watch = {
    ...route,
    route: 'WATCH',
    plan: null,
  };
  syncRecommendations(state, [instrument(at, watch)], at);
  assert.equal(recommendations(state).length, 0);
  const octoberAt = Date.parse('2026-10-01T01:00:00.000Z');
  const october = {
    ...instrument(octoberAt, {
      ...route,
      expiresAt: new Date(octoberAt + 300_000).toISOString(),
    }),
    sessionDate: '2026-10-01',
  };
  syncRecommendations(state, [october], octoberAt);
  assert.equal(recommendations(state).length, 1);
  assert.equal(recommendations(state)[0].evaluation.window, '2026-10');
  assert.equal(recommendations(state)[0].evaluation.fullWindowEligible, true);
});

test('approval waits for a later quote and only records a shadow result', () => {
  const state = {
    id: 'market',
    recommendations: [],
    instruments: [instrument()],
  };
  syncRecommendations(state, [instrument()], at);
  const rec = recommendations(state)[0];
  decideRecommendation(
    state,
    {
      requestId: 'request-1',
      recommendationId: rec.id,
      verdict: 'approve',
    },
    at + 1_000,
  );
  assert.equal(rec.status, 'approved_pending_revalidation');
  syncRecommendations(state, [instrument(at)], at + 30_000);
  assert.equal(rec.status, 'approved_pending_revalidation');
  state.instruments = [instrument(at + 60_000)];
  syncRecommendations(state, state.instruments, at + 60_000);
  assert.equal(rec.status, 'approved_shadow');
  assert.match(rec.closeReason, /주문은 생성하지 않습니다/);
});

test('a changed route invalidates approval before it can be revalidated', () => {
  const state = {
    id: 'market',
    recommendations: [],
    instruments: [instrument()],
  };
  syncRecommendations(state, [instrument()], at);
  const rec = recommendations(state)[0];
  decideRecommendation(
    state,
    {
      requestId: 'request-2',
      recommendationId: rec.id,
      verdict: 'approve',
    },
    at + 1_000,
  );
  syncRecommendations(
    state,
    [
      instrument(at + 60_000, {
        ...route,
        route: 'BLOCK',
        hardBlocks: ['공시 위험'],
      }),
    ],
    at + 60_000,
  );
  assert.equal(rec.status, 'invalidated');
  assert.equal(rec.closeReason, '공시 위험');
});

test('a changed strategy configuration invalidates the old recommendation', () => {
  const state = {
    id: 'market',
    config: { riskPerTradePct: 0.5 },
    instruments: [instrument()],
  };
  syncRecommendations(state, state.instruments, at);
  const rec = recommendations(state)[0];
  const changedRoute = { ...route, configurationKey: 'changed-config' };
  syncRecommendations(
    state,
    [instrument(at + 60_000, changedRoute)],
    at + 60_000,
  );
  assert.equal(rec.status, 'invalidated');
  assert.equal(recommendations(state).length, 2);
  assert.notEqual(recommendations(state)[0].signalKey, rec.signalKey);
});

test('expired recommendations cannot be approved', () => {
  const state = {
    id: 'market',
    recommendations: [],
    instruments: [instrument()],
  };
  syncRecommendations(state, [instrument()], at);
  const rec = recommendations(state)[0];
  decideRecommendation(
    state,
    {
      requestId: 'request-3',
      recommendationId: rec.id,
      verdict: 'approve',
    },
    at + 300_001,
  );
  assert.equal(rec.status, 'expired');
  assert.equal(actions(state).length, 0);
});

test('approval fails closed when a completed minute bar is missing', () => {
  const state = {
    id: 'market',
    recommendations: [],
    instruments: [instrument()],
  };
  syncRecommendations(state, state.instruments, at);
  state.instruments[0].intraday.oneMinute = [];
  assert.throws(
    () =>
      decideRecommendation(
        state,
        {
          requestId: 'request-4',
          recommendationId: recommendations(state)[0].id,
          verdict: 'approve',
        },
        at + 1_000,
      ),
    /1분봉/,
  );
});

test('a new recommendation waits for the next minute instead of filling on its signal', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(
    state,
    [
      {
        ...instrument(at, {
          ...route,
          plan: { ...route.plan, initialRisk: 5 },
        }),
        benchmark: '^KQ11',
      },
    ],
    at,
  );
  const outcome = recommendations(state)[0].outcome;
  assert.equal(outcome.status, 'awaiting_entry');
  assert.equal(outcome.plan, null);
  assert.equal(outcome.intendedPlan.entryPrice, 100);
  assert.equal(outcome.entryDeadline, route.expiresAt);
  assert.equal(outcome.benchmarkSymbol, '^KQ11');
});

test('rows that count toward promotion are never trimmed from the ledger', () => {
  const eligible = (index) => ({
    id: `eligible-${index}`,
    signalKey: `eligible-${index}`,
    status: 'expired',
    evaluation: {
      policyVersion: 'hybrid-forward-v6',
      fullWindowEligible: true,
    },
    outcome: { status: 'closed', r: 1 },
  });
  const history = (index) => ({
    id: `old-${index}`,
    signalKey: `old-${index}`,
    status: 'expired',
    evaluation: {
      policyVersion: 'hybrid-forward-v3',
      fullWindowEligible: true,
    },
    outcome: { status: 'closed', r: 1 },
  });
  const state = {
    id: 'market',
    hybridExperiment: {
      recommendations: [
        ...Array.from({ length: 1_500 }, (_, index) => history(index)),
        ...Array.from({ length: 2_100 }, (_, index) => eligible(index)),
      ],
      autoPaperTrades: [],
      actions: [],
      audit: [],
    },
  };
  syncRecommendations(state, [], at);
  const kept = recommendations(state);
  assert.equal(
    kept.filter((item) => item.id.startsWith('eligible')).length,
    2_100,
  );
  assert.equal(kept.filter((item) => item.id.startsWith('old')).length, 0);
});

test('a missing recommendation expiry cannot authorize a review action', () => {
  const state = { id: 'market', instruments: [instrument()] };
  syncRecommendations(state, state.instruments, at);
  const rec = recommendations(state)[0];
  rec.expiresAt = 'invalid';
  decideRecommendation(
    state,
    {
      requestId: 'invalid-expiry',
      recommendationId: rec.id,
      verdict: 'approve',
    },
    at + 1000,
  );
  assert.equal(rec.status, 'expired');
  assert.equal(actions(state).length, 0);
});

test('approval requires the current route and a completed, internally valid minute', () => {
  const state = { id: 'market', instruments: [instrument()] };
  syncRecommendations(state, state.instruments, at);
  const command = {
    requestId: 'invalid-approval',
    recommendationId: recommendations(state)[0].id,
    verdict: 'approve',
  };
  state.instruments = [instrument(at, { ...route, route: 'BLOCK' })];
  assert.throws(
    () => decideRecommendation(state, command, at + 1000),
    /조건이 변경/,
  );
  state.instruments = [instrument(at + 60_000)];
  assert.throws(
    () => decideRecommendation(state, command, at + 30_000),
    /최신 시세/,
  );
  state.instruments = [instrument(at)];
  state.instruments[0].intraday.oneMinute[0].high = 80;
  assert.throws(() => decideRecommendation(state, command, at + 1000), /1분봉/);
});

test('approval uses the current quote as its anchor and waits for an even newer quote', () => {
  const state = { id: 'market', instruments: [instrument()] };
  syncRecommendations(state, state.instruments, at);
  const rec = recommendations(state)[0];
  state.instruments = [instrument(at + 60_000)];
  decideRecommendation(
    state,
    { requestId: 'later-anchor', recommendationId: rec.id, verdict: 'approve' },
    at + 61_000,
  );
  syncRecommendations(state, state.instruments, at + 62_000);
  assert.equal(rec.status, 'approved_pending_revalidation');
  syncRecommendations(state, [instrument(at + 120_000)], at + 120_000);
  assert.equal(rec.status, 'approved_shadow');
});
