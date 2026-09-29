import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DECISION_ROUTES,
  routeTradeDecision,
} from '../src/trading/decision-router.mjs';

const now = Date.parse('2026-09-26T01:00:00Z');
const configurationKey = 'config-test';
const instrument = {
  symbol: '005930.KS',
  currency: 'KRW',
  state: 'ready',
  tradable: true,
  price: 100_000,
  at: '2026-09-26T00:59:00Z',
  receivedAt: '2026-09-26T00:59:01Z',
  availableQuantity: 1000,
  indicators: { volumeRatio: 1.5 },
  features: { averageTradingValue20: 10_000_000_000 },
};
const assessment = {
  eligible: true,
  strategyId: 'breakout',
  checks: [
    { label: '시장', passed: true },
    { label: '돌파', passed: true },
  ],
};
const risk = {
  stopPrice: 97_000,
  targetPrice: 106_000,
  maxQuantity: 10,
  cost: { multiple: 1 },
};
const qualified = {
  policyVersion: 'hybrid-forward-v3',
  decisionPolicyVersion: 'hybrid-shadow-v3',
  configurationKey,
  locked: true,
  eligible: true,
  closedTrades: 250,
  averageR: 0.12,
  averageRLow95: 0.01,
  profitFactor: 1.25,
  profitFactorUnbounded: false,
  doubleCostCumulativeR: 2,
  positiveWindows: 2,
};

test('an eligible setup without preregistered performance is review, never automatic', () => {
  const result = routeTradeDecision({ instrument, assessment, risk, now });
  assert.equal(result.route, DECISION_ROUTES.REVIEW);
  assert.equal(result.automationEligible, false);
  assert.match(result.scoreMeaning, /승률이 아닙니다/);
  assert.ok(result.score >= 60);
  assert.ok(
    result.reviewReasons.some((reason) => reason.includes('성과 자료')),
  );
});

test('a high score becomes auto paper only with every strategy evidence gate', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: qualified,
    configurationKey,
    eventRisk: { status: 'clear', reasons: [] },
    now,
  });
  assert.equal(result.score, 100);
  assert.equal(result.route, DECISION_ROUTES.AUTO_PAPER);
});

test('one failed validation gate keeps an otherwise perfect setup in review', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: { ...qualified, closedTrades: 199 },
    configurationKey,
    eventRisk: { status: 'clear', reasons: [] },
    now,
  });
  assert.equal(result.route, DECISION_ROUTES.REVIEW);
  assert.ok(result.reviewReasons.some((reason) => reason.includes('200개')));
});

test('an average above +0.10 R whose 95% lower bound reaches zero stays in review', () => {
  for (const averageRLow95 of [0, -0.05, null, undefined]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence: { ...qualified, averageRLow95 },
      configurationKey,
      eventRisk: { status: 'clear', reasons: [] },
      now,
    });
    assert.equal(result.route, DECISION_ROUTES.REVIEW);
    assert.ok(
      result.reviewReasons.some((reason) => reason.includes('95% 하한')),
    );
  }
});

test('a different policy or configuration can never borrow prior evidence', () => {
  for (const strategyEvidence of [
    { ...qualified, decisionPolicyVersion: 'older-router' },
    { ...qualified, configurationKey: 'other-config' },
  ]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence,
      configurationKey,
      eventRisk: { status: 'clear', reasons: [] },
      now,
    });
    assert.equal(result.route, DECISION_ROUTES.REVIEW);
  }
});

test('a completed sample with no losing trades has an unbounded profit factor', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: {
      ...qualified,
      profitFactor: null,
      profitFactorUnbounded: true,
    },
    configurationKey,
    eventRisk: { status: 'clear', reasons: [] },
    now,
  });
  assert.equal(result.route, DECISION_ROUTES.AUTO_PAPER);
});

test('unknown event coverage cannot enter auto paper even with validated performance', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: qualified,
    configurationKey,
    now,
  });
  assert.equal(result.route, DECISION_ROUTES.REVIEW);
});

test('trusted-news caution can never enter auto paper despite validated performance', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: qualified,
    configurationKey,
    eventRisk: {
      status: 'caution',
      reasons: ['신뢰 언론 관련 보도 확인 필요'],
    },
    now,
  });
  assert.equal(result.route, DECISION_ROUTES.REVIEW);
  assert.equal(result.automationEligible, false);
  assert.equal(
    result.components.find((item) => item.key === 'event')?.score,
    3,
  );
});

test('a hard event block overrides score and validated performance', () => {
  const result = routeTradeDecision({
    instrument,
    assessment,
    risk,
    strategyEvidence: qualified,
    configurationKey,
    eventRisk: { status: 'blocked', reasons: ['상장폐지 위험 공시'] },
    now,
  });
  assert.equal(result.route, DECISION_ROUTES.BLOCK);
  assert.deepEqual(result.hardBlocks, ['상장폐지 위험 공시']);
});

test('an incomplete setup is watch while invalid market data is block', () => {
  const watch = routeTradeDecision({
    instrument,
    assessment: { ...assessment, eligible: false },
    risk,
    now,
  });
  assert.equal(watch.route, DECISION_ROUTES.WATCH);

  const block = routeTradeDecision({
    instrument: { ...instrument, state: 'stale' },
    assessment,
    risk,
    now,
  });
  assert.equal(block.route, DECISION_ROUTES.BLOCK);
});
