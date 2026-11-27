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
  market: '한국',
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
  entryPrice: 100_000,
  initialRisk: 3_000,
  stopPrice: 97_000,
  targetPrice: 106_000,
  maxQuantity: 10,
  cost: { multiple: 1 },
};
const qualified = {
  strategyId: 'breakout',
  market: '한국',
  policyVersion: 'hybrid-forward-v6',
  decisionPolicyVersion: 'hybrid-shadow-v6',
  configurationKey,
  locked: true,
  eligible: true,
  allFilledOutcomesMeasured: true,
  unmeasuredOutcomes: 0,
  closedTrades: 250,
  averageR: 0.12,
  averageRLow95: 0.01,
  averageRLowT3: 0.005,
  benchmarkMeasured: 240,
  averageExcessReturn: 0.002,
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

test('an average that clears the 95% bound but not t 3.0 stays in review', () => {
  for (const averageRLowT3 of [0, -0.01, null, undefined]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence: { ...qualified, averageRLowT3 },
      configurationKey,
      eventRisk: { status: 'clear', reasons: [] },
      now,
    });
    assert.equal(result.route, DECISION_ROUTES.REVIEW);
    assert.ok(result.reviewReasons.some((reason) => reason.includes('t 3.0')));
  }
});

test('a strategy that trails its index, or cannot be compared with it, stays in review', () => {
  for (const patch of [
    { averageExcessReturn: -0.001 },
    { averageExcessReturn: 0 },
    { averageExcessReturn: null },
    // 224 of 250 trades compared is under nine in ten.
    { benchmarkMeasured: 224 },
  ]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence: { ...qualified, ...patch },
      configurationKey,
      eventRisk: { status: 'clear', reasons: [] },
      now,
    });
    assert.equal(result.route, DECISION_ROUTES.REVIEW);
    assert.ok(result.reviewReasons.some((reason) => reason.includes('지수')));
  }
});

test('a different policy or configuration can never borrow prior evidence', () => {
  for (const strategyEvidence of [
    { ...qualified, decisionPolicyVersion: 'older-router' },
    { ...qualified, policyVersion: 'hybrid-forward-v5', decisionPolicyVersion: 'hybrid-shadow-v5' },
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

test('a newly active release window prevents automation despite an earlier clear assessment', () => {
  const result = routeTradeDecision({ instrument: { ...instrument, eventIntelligence: {
    status: 'clear', entryAllowed: true, assessedAt: new Date(now - 60_000).toISOString(), reasons: [],
    upcoming: [{ windowStart: new Date(now - 1000).toISOString(), windowEnd: new Date(now + 60_000).toISOString() }],
  } }, assessment, risk, strategyEvidence: qualified, configurationKey,
    eventRisk: { status: 'clear', reasons: [] }, now });
  assert.equal(result.route, DECISION_ROUTES.REVIEW);
  assert.equal(result.automationEligible, false);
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

test('another market or strategy and non-finite performance cannot authorize automation', () => {
  for (const patch of [
    { allFilledOutcomesMeasured: false },
    { unmeasuredOutcomes: 1 },
    { market: 'US' },
    { strategyId: 'momentum' },
    { averageR: Infinity },
    { averageRLow95: Infinity },
    { averageRLowT3: Infinity },
    { benchmarkMeasured: 999 },
    { closedTrades: Infinity },
    { doubleCostCumulativeR: Infinity },
    { profitFactor: Infinity },
  ]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence: { ...qualified, ...patch },
      configurationKey,
      eventRisk: { status: 'clear' },
      now,
    });
    assert.equal(result.route, DECISION_ROUTES.REVIEW);
  }
});

test('a ready label cannot bypass stale prices, future receipt or an inverted risk plan', () => {
  for (const patch of [
    { instrument: { ...instrument, synthetic: true } },
    { instrument: { ...instrument, maxAgeSeconds: Infinity } },
    { instrument: { ...instrument, price: Infinity } },
    {
      instrument: { ...instrument, at: new Date(now - 181_000).toISOString() },
    },
    {
      instrument: {
        ...instrument,
        receivedAt: new Date(now + 1000).toISOString(),
      },
    },
    { risk: { ...risk, stopPrice: 101_000 } },
    { risk: { ...risk, maxQuantity: Infinity } },
  ]) {
    const result = routeTradeDecision({
      instrument,
      assessment,
      risk,
      strategyEvidence: qualified,
      configurationKey,
      eventRisk: { status: 'clear' },
      now,
      ...patch,
    });
    assert.equal(result.route, DECISION_ROUTES.BLOCK);
  }
});
