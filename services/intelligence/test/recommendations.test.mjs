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
  policyVersion: 'hybrid-shadow-v1',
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
  assessment: { setup: '돌파', decisionRoute },
});

test('review routes create one stable recommendation per signal', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(state, [instrument()], at);
  syncRecommendations(state, [instrument(at + 60_000)], at + 60_000);
  assert.equal(state.recommendations.length, 1);
  assert.equal(state.recommendations[0].status, 'pending');
  assert.equal(state.recommendations[0].plan.stopPrice, 95);
});

test('approval waits for a later quote and only records a shadow result', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(state, [instrument()], at);
  const rec = state.recommendations[0];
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
  syncRecommendations(state, [instrument(at + 60_000)], at + 60_000);
  assert.equal(rec.status, 'approved_shadow');
  assert.match(rec.closeReason, /주문은 생성하지 않습니다/);
});

test('a changed route invalidates approval before it can be revalidated', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(state, [instrument()], at);
  const rec = state.recommendations[0];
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

test('expired recommendations cannot be approved', () => {
  const state = { id: 'market', recommendations: [] };
  syncRecommendations(state, [instrument()], at);
  const rec = state.recommendations[0];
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
  assert.equal(state.recommendationActions.length, 0);
});
