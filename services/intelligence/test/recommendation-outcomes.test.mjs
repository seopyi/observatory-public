import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeRecommendationOutcomes,
  syncStrategyEvidenceFromRecommendations,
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
  market: '한국',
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
    // Fixtures stand for fully watched results; coverage tests start without it.
    coverage: { status: 'complete', gaps: [] },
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
  assert.equal(row.outcome.closedAt, new Date(at + 120_000).toISOString());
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

test('a one-minute bar touching both levels keeps the conservative stop-first loss', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1, { high: 111, low: 94 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.intrabarAmbiguous, true);
  assert.equal(row.outcome.r, -1);
  const summary = summarizeRecommendationOutcomes([row]);
  assert.equal(summary.count, 1);
  assert.equal(summary.ambiguous, 1);
  assert.equal(summary.averageR, -1);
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
  assert.ok(result.winRateLow95 < 0.5);
  assert.ok(result.winRateHigh95 > 0.5);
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
      // Twenty entry sessions a month, five signals each.
      const day = String((index % 20) + 1).padStart(2, '0');
      const row = recommendation({
        createdAt: `2026-${month}-15T01:00:00.000Z`,
        marketAt: `2026-${month}-${day}T01:00:00.000Z`,
        evaluation: {
          policyVersion: 'hybrid-forward-v6',
          decisionPolicyVersion: 'hybrid-shadow-v6',
          configurationKey: 'config-a',
          window,
          windowBasis: 'exchange_session',
          marketTimeZone: 'Asia/Seoul',
          cohortKey: 'hybrid-forward-v6:config-a:KR',
          cohortStartedAt: '2026-06-20T00:00:00.000Z',
          eligibleFromWindow: '2026-07',
          fullWindowEligible: true,
          frozenAtCreation: true,
        },
      });
      row.outcome.status = 'closed';
      row.outcome.closedAt = `2026-${month}-15T02:00:00.000Z`;
      row.outcome.exitMarketPrice = 100 + r * 5;
      row.outcome.r = r;
      row.outcome.excessReturn = r * 0.05 - 0.01;
      rows.push(row);
    }
  }
  const currentWindow = recommendation({
    evaluation: {
      policyVersion: 'hybrid-forward-v6',
      decisionPolicyVersion: 'hybrid-shadow-v6',
      configurationKey: 'config-a',
      window: '2026-09',
      windowBasis: 'exchange_session',
      marketTimeZone: 'Asia/Seoul',
      cohortKey: 'hybrid-forward-v6:config-a:KR',
      cohortStartedAt: '2026-06-20T00:00:00.000Z',
      eligibleFromWindow: '2026-07',
      fullWindowEligible: true,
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
      policyVersion: 'hybrid-forward-v6',
      decisionPolicyVersion: 'hybrid-shadow-v6',
      configurationKey: 'config-b',
      window: '2026-08',
      windowBasis: 'exchange_session',
      marketTimeZone: 'Asia/Seoul',
      cohortKey: 'hybrid-forward-v6:config-b:KR',
      cohortStartedAt: '2026-07-20T00:00:00.000Z',
      eligibleFromWindow: '2026-08',
      fullWindowEligible: true,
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
  const evidence = result.promotionByStrategy['breakout:KR'];
  assert.equal(evidence.evidenceKey, 'breakout:KR');
  assert.equal(evidence.market, '한국');
  assert.equal(evidence.closedTrades, 200);
  assert.equal(evidence.completedWindows, 2);
  assert.equal(evidence.positiveWindows, 2);
  assert.equal(evidence.eligible, true);
  assert.equal(evidence.monthlyStability.ready, false);
  assert.equal(evidence.monthlyStability.completedMonths, 2);
  assert.equal(evidence.monthlyStability.meanMonthlyR, null);
  assert.equal(result.byRegime.TREND_UP.count, 202);
  assert.equal(result.byScoreBucket['80-89'].count, 202);
});

test('monthly stability stays hidden until six completed months, 400 trades and two regimes', () => {
  const rows = [];
  for (let month = 1; month <= 6; month += 1) {
    const window = `2026-${String(month).padStart(2, '0')}`;
    for (let index = 0; index < 70; index += 1) {
      const row = recommendation({
        regimeCode: index % 2 ? 'TREND_UP' : 'SIDEWAYS',
        evaluation: {
          policyVersion: 'hybrid-forward-v6',
          decisionPolicyVersion: 'hybrid-shadow-v6',
          configurationKey: 'config-a',
          window,
          windowBasis: 'exchange_session',
          marketTimeZone: 'Asia/Seoul',
          cohortKey: 'hybrid-forward-v6:config-a:KR',
          cohortStartedAt: '2025-12-20T00:00:00.000Z',
          eligibleFromWindow: '2026-01',
          fullWindowEligible: true,
          frozenAtCreation: true,
        },
      });
      row.outcome.status = 'closed';
      row.outcome.closedAt = `2026-${String(month).padStart(2, '0')}-20T02:00:00.000Z`;
      row.outcome.exitMarketPrice = 101;
      row.outcome.r = 0.2;
      rows.push(row);
    }
  }
  const result = summarizeRecommendationOutcomes(
    rows,
    Date.parse('2026-07-15T00:00:00Z'),
    'config-a',
  );
  const stability = result.promotionByStrategy['breakout:KR'].monthlyStability;
  assert.equal(stability.ready, true);
  assert.equal(stability.mature, false);
  assert.equal(stability.status, 'provisional_positive');
  assert.equal(stability.closedTrades, 420);
  assert.equal(stability.completedMonths, 6);
  assert.equal(stability.regimes, 2);
  assert.ok(stability.meanMonthlyRLow95 > 0);
  assert.ok(stability.meanMonthlyRHigh95 > 0);
  assert.equal(stability.portfolioReturnAvailable, false);
});

test('a partial cohort-start month never counts as a completed promotion window', () => {
  const row = recommendation({
    evaluation: {
      policyVersion: 'hybrid-forward-v6',
      decisionPolicyVersion: 'hybrid-shadow-v6',
      configurationKey: 'config-a',
      window: '2026-08',
      windowBasis: 'exchange_session',
      marketTimeZone: 'Asia/Seoul',
      cohortKey: 'hybrid-forward-v6:config-a:KR',
      cohortStartedAt: '2026-08-20T00:00:00.000Z',
      eligibleFromWindow: '2026-09',
      fullWindowEligible: false,
      frozenAtCreation: true,
    },
  });
  row.outcome.status = 'closed';
  row.outcome.closedAt = '2026-08-25T00:00:00.000Z';
  row.outcome.exitMarketPrice = 110;
  row.outcome.r = 2;
  const result = summarizeRecommendationOutcomes(
    [row],
    Date.parse('2026-09-26T00:00:00Z'),
    'config-a',
  );
  const evidence = result.promotionByStrategy['breakout:KR'];
  assert.equal(evidence.closedTrades, 0);
  assert.equal(evidence.completedWindows, 0);
  assert.equal(evidence.eligible, false);
});

test('promotion evidence cannot be borrowed across Korean and US markets', () => {
  const rows = [];
  for (const market of ['한국', '미국']) {
    for (let index = 0; index < 100; index += 1) {
      const row = recommendation({
        market,
        evaluation: {
          policyVersion: 'hybrid-forward-v6',
          decisionPolicyVersion: 'hybrid-shadow-v6',
          configurationKey: 'config-a',
          window: index < 50 ? '2026-07' : '2026-08',
          windowBasis: 'exchange_session',
          marketTimeZone: market === '한국' ? 'Asia/Seoul' : 'America/New_York',
          cohortKey: `hybrid-forward-v6:config-a:${market === '한국' ? 'KR' : 'US'}`,
          cohortStartedAt: '2026-06-20T00:00:00.000Z',
          eligibleFromWindow: '2026-07',
          fullWindowEligible: true,
          frozenAtCreation: true,
        },
      });
      row.outcome.status = 'closed';
      row.outcome.closedAt = '2026-08-20T02:00:00.000Z';
      row.outcome.exitMarketPrice = 106;
      row.outcome.r = 1.2;
      rows.push(row);
    }
  }
  const result = summarizeRecommendationOutcomes(
    rows,
    Date.parse('2026-09-26T00:00:00Z'),
    'config-a',
  );
  assert.equal(result.promotionByStrategy['breakout:KR'].closedTrades, 100);
  assert.equal(result.promotionByStrategy['breakout:US'].closedTrades, 100);
  assert.equal(result.promotionByStrategy['breakout:KR'].eligible, false);
  assert.equal(result.promotionByStrategy['breakout:US'].eligible, false);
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

test('strategy evidence is rebuilt and stale automation permission is removed', () => {
  const state = {
    config: { allocationPct: 10 },
    strategyEvidence: {
      'breakout:KR': { eligible: true, closedTrades: 999 },
    },
    hybridExperiment: {
      recommendations: [],
      autoPaperTrades: [],
      actions: [],
      audit: [],
    },
  };
  syncStrategyEvidenceFromRecommendations(state, at);
  assert.deepEqual(state.strategyEvidence, {});
});

// Coverage: the minute record behind an outcome must be continuous, or any hole
// in it must be shown harmless by that session's confirmed daily range.
const unwatched = (patch = {}) => {
  const row = recommendation(patch);
  delete row.outcome.coverage;
  return row;
};
const krxSession = (date) => ({
  sessionDate: date,
  sessionStart: `${date}T00:00:00.000Z`,
  sessionEnd: `${date}T06:00:00.000Z`,
});
const minute = (iso, values = {}) => ({
  at: iso,
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 100,
  ...values,
});
const fullSession = (date) => {
  const start = Date.parse(`${date}T00:00:00.000Z`);
  const bars = [];
  for (let offset = 0; offset < 360; offset += 10)
    bars.push(minute(new Date(start + offset * 60_000).toISOString()));
  bars.push(minute(`${date}T05:59:00.000Z`));
  return bars;
};

test('continuously watched minutes leave coverage complete and count', () => {
  const row = unwatched();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1), bar(2, { high: 111 })], krxSession('2026-09-26'))],
    at + 180_000,
  );
  assert.equal(row.outcome.exitKind, 'target');
  assert.equal(row.outcome.coverage.status, 'complete');
  assert.equal(summarizeRecommendationOutcomes([row]).count, 1);
});

test('a silent stretch waits for the daily bar and counts once it is harmless', () => {
  const row = unwatched();
  const state = { recommendations: [row] };
  updateRecommendationOutcomes(
    state,
    [instrument([bar(1), bar(40, { high: 111 })], krxSession('2026-09-26'))],
    at + 41 * 60_000,
  );
  // The target still closes it: live management never waits on coverage.
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.r, 2);
  assert.equal(row.outcome.coverage.status, 'pending');
  assert.deepEqual(
    row.outcome.coverage.gaps.map((gap) => gap.date),
    ['2026-09-26'],
  );
  const before = summarizeRecommendationOutcomes([row]);
  assert.equal(before.count, 0);
  assert.equal(before.coverageExcluded.pending, 1);

  // Next session. The high is the target exit itself and is exempt; the low
  // never reached the stop, so nothing inside the hole could have changed it.
  updateRecommendationOutcomes(
    state,
    [
      instrument([], {
        bars: [{ date: '2026-09-26', low: 97, high: 112, close: 108 }],
      }),
    ],
    at + 86_400_000,
  );
  assert.equal(row.outcome.coverage.status, 'verified');
  assert.equal(summarizeRecommendationOutcomes([row]).count, 1);
});

test('a hole on a day that reached the other level is left out, not guessed', () => {
  const row = unwatched();
  const state = { recommendations: [row] };
  updateRecommendationOutcomes(
    state,
    [instrument([bar(1), bar(40, { high: 111 })], krxSession('2026-09-26'))],
    at + 41 * 60_000,
  );
  updateRecommendationOutcomes(
    state,
    [
      instrument([], {
        bars: [{ date: '2026-09-26', low: 94, high: 112, close: 108 }],
      }),
    ],
    at + 86_400_000,
  );
  assert.equal(row.outcome.coverage.status, 'unverified');
  assert.equal(row.outcome.r, 2);
  const result = summarizeRecommendationOutcomes([row]);
  assert.equal(result.count, 0);
  assert.equal(result.coverageExcluded.unverified, 1);
});

test('a trading day with no minutes is a hole; a holiday is not', () => {
  const daily = (low) => [
    { date: '2026-09-22', low: 98, high: 102, close: 100 },
    // 09-23 has no daily bar: a holiday, so no session was missed.
    { date: '2026-09-24', low, high: 103, close: 100 },
  ];
  for (const [low, expected] of [
    [97, 'verified'],
    [94, 'unverified'],
  ]) {
    const row = unwatched({ marketAt: '2026-09-22T00:30:00.000Z' });
    row.outcome.maxHoldingAt = '2026-10-10T00:00:00.000Z';
    const state = { recommendations: [row] };
    updateRecommendationOutcomes(
      state,
      [
        instrument(
          fullSession('2026-09-22').filter((item) => item.at > row.marketAt),
          { ...krxSession('2026-09-22'), at: '2026-09-22T05:59:30.000Z' },
        ),
      ],
      Date.parse('2026-09-22T06:00:00Z'),
    );
    assert.equal(row.outcome.coverage.status, 'complete');
    // The stack was down all of 09-24 and came back for the 09-25 open.
    updateRecommendationOutcomes(
      state,
      [
        instrument(fullSession('2026-09-25'), {
          ...krxSession('2026-09-25'),
          at: '2026-09-25T05:59:30.000Z',
          bars: daily(low),
        }),
      ],
      Date.parse('2026-09-25T06:00:00Z'),
    );
    assert.equal(row.outcome.status, 'open');
    assert.deepEqual(
      row.outcome.coverage.gaps.map((gap) => [gap.date, gap.status]),
      [['2026-09-24', expected === 'verified' ? 'clear' : 'crossed']],
    );
    assert.equal(row.outcome.coverage.status, expected);
  }
});

test('the unseen end of a session is a hole even when the next one starts clean', () => {
  const row = unwatched({ marketAt: '2026-09-22T00:30:00.000Z' });
  row.outcome.maxHoldingAt = '2026-10-10T00:00:00.000Z';
  const state = { recommendations: [row] };
  updateRecommendationOutcomes(
    state,
    [
      instrument([minute('2026-09-22T00:31:00.000Z')], {
        ...krxSession('2026-09-22'),
        at: '2026-09-22T00:31:30.000Z',
      }),
    ],
    Date.parse('2026-09-22T00:33:00Z'),
  );
  updateRecommendationOutcomes(
    state,
    [
      instrument(fullSession('2026-09-23'), {
        ...krxSession('2026-09-23'),
        at: '2026-09-23T05:59:30.000Z',
        bars: [{ date: '2026-09-22', low: 98, high: 102, close: 100 }],
      }),
    ],
    Date.parse('2026-09-23T06:00:00Z'),
  );
  const [gap] = row.outcome.coverage.gaps;
  assert.equal(gap.date, '2026-09-22');
  assert.equal(gap.from, '2026-09-22T00:31:00.000Z');
  assert.equal(gap.to, '2026-09-22T06:00:00.000Z');
  assert.equal(row.outcome.coverage.status, 'verified');
});

test('rows tracked before coverage existed stay unknown and out of the statistics', () => {
  const row = unwatched();
  row.outcome.lastBarAt = new Date(at + 60_000).toISOString();
  row.outcome.observedBars = 40;
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(2, { high: 111 })])],
    at + 180_000,
  );
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.coverage.status, 'unknown');
  const result = summarizeRecommendationOutcomes([row]);
  assert.equal(result.count, 0);
  assert.equal(result.coverageExcluded.unknown, 1);
});

test('signals bunched into two entry sessions cannot pass on their point estimate', () => {
  const evaluation = (window) => ({
    policyVersion: 'hybrid-forward-v6',
    decisionPolicyVersion: 'hybrid-shadow-v6',
    configurationKey: 'config-a',
    window,
    windowBasis: 'exchange_session',
    marketTimeZone: 'Asia/Seoul',
    cohortKey: 'hybrid-forward-v6:config-a:KR',
    cohortStartedAt: '2026-06-20T00:00:00.000Z',
    eligibleFromWindow: '2026-07',
    fullWindowEligible: true,
    frozenAtCreation: true,
  });
  const build = (session) => {
    const rows = [];
    // July wins 80 of 100, August 45: both months positive, +0.44 R overall.
    for (const [month, winners] of [
      ['07', 80],
      ['08', 45],
    ])
      for (let index = 0; index < 100; index += 1) {
        const r = index < winners ? 1 : -0.5;
        const row = recommendation({
          sessionDate: session(month, index),
          evaluation: evaluation(`2026-${month}`),
        });
        row.outcome.status = 'closed';
        row.outcome.closedAt = `2026-${month}-20T02:00:00.000Z`;
        row.outcome.exitMarketPrice = 100 + r * 5;
        row.outcome.r = r;
        row.outcome.excessReturn = r * 0.05 - 0.01;
        rows.push(row);
      }
    return summarizeRecommendationOutcomes(
      rows,
      Date.parse('2026-09-26T00:00:00Z'),
      'config-a',
    ).promotionByStrategy['breakout:KR'];
  };
  const spread = build((month, index) => `2026-${month}-s${index}`);
  assert.ok(spread.averageRLow95 > 0);
  assert.equal(spread.entrySessions, 200);
  assert.equal(spread.eligible, true);

  const bunched = build((month) => `2026-${month}-15`);
  assert.equal(bunched.averageR, spread.averageR);
  assert.equal(bunched.entrySessions, 2);
  assert.ok(bunched.averageRLow95 < 0);
  assert.equal(bunched.eligible, false);
  assert.deepEqual(
    bunched.checks.filter((check) => !check.passed).map((check) => check.id),
    ['averageRLow95', 'averageRLowT3'],
  );
});

// v4: the forward record fills where the automated ledger would, and every
// trade is measured against its index over the minutes it was held.
const awaiting = (patch = {}) =>
  recommendation({
    policyVersion: 'hybrid-shadow-v6',
    evaluation: { configurationKey: 'config-a' },
    outcome: {
      status: 'awaiting_entry',
      intendedPlan: plan,
      plan: null,
      entryDeadline: new Date(at + 5 * 60_000).toISOString(),
      maxHoldingDays: 10,
      benchmarkSymbol: '^KS11',
      lastBarAt: null,
      maxFavorableR: 0,
      maxAdverseR: 0,
      observedBars: 0,
    },
    ...patch,
  });
const routed = (route = 'REVIEW', strategyId = 'breakout') => ({
  assessment: {
    decisionRoute: {
      route,
      strategyId,
      policyVersion: 'hybrid-shadow-v6',
      configurationKey: 'config-a',
    },
  },
});
const index = (bars) => ({
  symbol: '^KS11',
  price: 1000,
  at: new Date(at).toISOString(),
  intraday: { oneMinute: bars },
});

test('revalidation fills at the current observation and cannot profit from earlier bars', () => {
  const row = awaiting();
  const state = { recommendations: [row] };
  updateRecommendationOutcomes(
    state,
    [
      instrument(
        [
          bar(1, { open: 102, high: 103, low: 101, close: 102 }),
          bar(2, { high: 113 }),
        ],
        { ...routed(), price: 104 },
      ),
    ],
    at + 180_000,
  );
  assert.equal(row.outcome.filledAt, new Date(at + 180_000).toISOString());
  assert.equal(row.outcome.plan.entryPrice, 104);
  assert.ok(Math.abs(row.outcome.plan.initialRisk - 5.2) < 1e-9);
  assert.equal(row.outcome.status, 'open');
  assert.equal(row.outcome.observedBars, 0);
  updateRecommendationOutcomes(
    state,
    [
      instrument([bar(4, { high: 120 })], {
        ...routed(),
        at: new Date(at + 300_000).toISOString(),
      }),
    ],
    at + 300_000,
  );
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.exitKind, 'target');
  assert.ok(Math.abs(row.outcome.r - 2) < 1e-9);
  assert.equal(
    row.outcome.maxHoldingAt,
    new Date(at + 180_000 + 10 * 86_400_000).toISOString(),
  );
});

test('a signal gone by the next minute, or with no next minute, is never filled', () => {
  const lapsed = awaiting();
  updateRecommendationOutcomes(
    { recommendations: [lapsed] },
    [instrument([bar(1, { open: 102, high: 103 })], routed('WATCH'))],
    at + 120_000,
  );
  assert.equal(lapsed.outcome.status, 'unfilled');
  assert.equal(lapsed.outcome.exitKind, 'signal_lapsed');

  const silent = awaiting();
  const state = { recommendations: [silent] };
  updateRecommendationOutcomes(state, [instrument([], routed())], at + 120_000);
  assert.equal(silent.outcome.status, 'awaiting_entry');
  updateRecommendationOutcomes(state, [instrument([], routed())], at + 300_000);
  assert.equal(silent.outcome.status, 'unfilled');
  assert.equal(silent.outcome.exitKind, 'no_next_minute');

  const result = summarizeRecommendationOutcomes([lapsed, silent]);
  assert.equal(result.count, 0);
  assert.equal(result.unfilled, 2);
});

test('the index over the same minutes is taken off the trade', () => {
  const row = awaiting();
  const state = {
    recommendations: [row],
    benchmarks: [
      index([
        bar(2, { open: 1000, close: 1001 }),
        bar(3, { open: 1020, close: 1020 }),
      ]),
    ],
  };
  updateRecommendationOutcomes(
    state,
    [
      instrument([bar(1, { open: 102, high: 103, low: 101, close: 102 })], {
        ...routed(),
        price: 102,
      }),
    ],
    at + 120_000,
  );
  updateRecommendationOutcomes(
    state,
    [
      instrument([bar(3, { high: 113 })], {
        ...routed(),
        at: new Date(at + 240_000).toISOString(),
      }),
    ],
    at + 240_000,
  );
  assert.equal(row.outcome.benchmark.entryLevel, 1000);
  assert.equal(row.outcome.benchmark.exitLevel, 1020);
  // +10% on the trade (2 R of a 5% stop) against +2% on the index.
  assert.ok(Math.abs(row.outcome.excessReturn - 0.08) < 1e-9);
});

test('an index level older than fifteen minutes is not used', () => {
  const row = awaiting();
  const state = {
    recommendations: [row],
    benchmarks: [
      {
        ...index([bar(-30, { open: 1000, close: 1000 })]),
        at: new Date(at - 30 * 60_000).toISOString(),
      },
    ],
  };
  updateRecommendationOutcomes(
    state,
    [
      instrument(
        [
          bar(1, { open: 102, high: 103, low: 101, close: 102 }),
          bar(2, { high: 113 }),
        ],
        routed(),
      ),
    ],
    at + 180_000,
  );
  updateRecommendationOutcomes(
    state,
    [
      instrument([bar(4, { high: 113 })], {
        at: new Date(at + 300_000).toISOString(),
      }),
    ],
    at + 300_000,
  );
  assert.equal(row.outcome.status, 'closed');
  assert.equal(row.outcome.benchmark.entryLevel, null);
  assert.equal(row.outcome.excessReturn, null);
});

test('positive R that trails the index, or lacks the comparison, is not promoted', () => {
  const build = (excess) => {
    const rows = [];
    for (const [window, month] of [
      ['2026-07', '07'],
      ['2026-08', '08'],
    ])
      for (let item = 0; item < 100; item += 1) {
        const r = item < 60 ? 1 : -0.5;
        const row = recommendation({
          sessionDate: `2026-${month}-s${item}`,
          evaluation: {
            policyVersion: 'hybrid-forward-v6',
            decisionPolicyVersion: 'hybrid-shadow-v6',
            configurationKey: 'config-a',
            window,
            windowBasis: 'exchange_session',
            marketTimeZone: 'Asia/Seoul',
            cohortKey: 'hybrid-forward-v6:config-a:KR',
            cohortStartedAt: '2026-06-20T00:00:00.000Z',
            eligibleFromWindow: '2026-07',
            fullWindowEligible: true,
            frozenAtCreation: true,
          },
        });
        row.outcome.status = 'closed';
        row.outcome.closedAt = `2026-${month}-15T02:00:00.000Z`;
        row.outcome.exitMarketPrice = 100 + r * 5;
        row.outcome.r = r;
        row.outcome.excessReturn = excess(item);
        rows.push(row);
      }
    return summarizeRecommendationOutcomes(
      rows,
      Date.parse('2026-09-26T00:00:00Z'),
      'config-a',
    ).promotionByStrategy['breakout:KR'];
  };
  const failed = (evidence) =>
    evidence.checks.filter((check) => !check.passed).map((check) => check.id);

  assert.equal(build(() => 0.004).eligible, true);
  // The index rose more than the picks did over the same minutes.
  assert.deepEqual(failed(build(() => -0.004)), ['benchmarkExcess']);
  // Twenty-two of two hundred without a comparison is more than one in ten;
  // twenty is exactly one in ten and still passes.
  assert.deepEqual(failed(build((item) => (item < 11 ? null : 0.004))), [
    'benchmarkExcess',
  ]);
  assert.equal(build((item) => (item < 10 ? null : 0.004)).eligible, true);
});

test('future, unfinished and malformed minutes never change a measured outcome', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [
      instrument([
        bar(2, { high: 111 }),
        bar(3, { low: 94 }),
        bar(1, { high: 90 }),
      ]),
    ],
    at + 150_000,
  );
  assert.equal(row.outcome.status, 'open');
  assert.equal(row.outcome.observedBars, 0);
  assert.equal(row.outcome.lastBarAt, null);
});

test('a gap through the stop precedes a recovery to the target', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1, { open: 90, low: 89, high: 111 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.r, -2);
  assert.equal(row.outcome.exitKind, 'stop');
  assert.equal(row.outcome.intrabarAmbiguous, undefined);
});

test('a target already crossed at the open precedes the later stop', () => {
  const row = recommendation();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([bar(1, { open: 112, low: 94, high: 113 })])],
    at + 120_000,
  );
  assert.equal(row.outcome.r, 2);
  assert.equal(row.outcome.intrabarAmbiguous, undefined);
});

test('double-cost stress charges buy and sell slippage, both fees and sell tax', () => {
  const row = recommendation();
  row.outcome.plan = {
    entryMarketPrice: 100,
    entryPrice: 101,
    stopPrice: 96,
    initialRisk: 5,
    targetPrice: 111,
    cost: { slippageBps: 100, feeBps: 10, sellTaxBps: 20 },
  };
  row.outcome.status = 'closed';
  row.outcome.exitMarketPrice = 110;
  row.outcome.r = (108.9 - 101 - 0.101 - 0.3267) / 5;
  const summary = summarizeRecommendationOutcomes([row]);
  assert.ok(
    Math.abs(summary.doubleCostTotalR - (107.8 - 102 - 0.204 - 0.6468) / 5) <
      1e-10,
  );
  delete row.outcome.plan.entryMarketPrice;
  assert.ok(
    Math.abs(
      summarizeRecommendationOutcomes([row]).doubleCostTotalR -
        summary.doubleCostTotalR,
    ) < 1e-10,
  );
});

test('a changed strategy policy or configuration cannot fill the old forward sample', () => {
  for (const patch of [
    { configurationKey: 'config-b' },
    { policyVersion: 'hybrid-shadow-v4' },
  ]) {
    const row = awaiting();
    const latest = routed();
    Object.assign(latest.assessment.decisionRoute, patch);
    updateRecommendationOutcomes(
      { recommendations: [row] },
      [instrument([bar(1)], latest)],
      at + 120_000,
    );
    assert.equal(row.outcome.status, 'unfilled');
    assert.equal(row.outcome.exitKind, 'signal_lapsed');
  }
});

test('max-holding exits require an actual fresh quote at or after the deadline', () => {
  for (const quoteAt of [at + 60_000, at + 5 * 60_000 + 1]) {
    const row = recommendation();
    row.outcome.maxHoldingAt = new Date(at + 120_000).toISOString();
    updateRecommendationOutcomes(
      { recommendations: [row] },
      [instrument([], { at: new Date(quoteAt).toISOString() })],
      at + 5 * 60_000,
    );
    assert.equal(row.outcome.status, 'open');
  }
  const row = recommendation();
  row.outcome.maxHoldingAt = new Date(at + 120_000).toISOString();
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [instrument([])],
    at + 120_000,
  );
  assert.equal(row.outcome.exitKind, 'max_holding');
});

test('a delayed recommendation quote fills only after creation, and coverage starts at its fill', () => {
  const row = awaiting({ createdAt: new Date(at + 90_000).toISOString() });
  updateRecommendationOutcomes(
    { recommendations: [row] },
    [
      instrument([bar(1, { low: 94 }), bar(2)], {
        ...routed(),
        ...krxSession('2026-09-26'),
      }),
    ],
    at + 180_000,
  );
  assert.equal(row.outcome.filledAt, new Date(at + 180_000).toISOString());
  assert.equal(row.outcome.status, 'open');
  assert.equal(row.outcome.observedBars, 0);
  assert.equal(row.outcome.coverage.status, 'complete');
});

test('unwatched or unresolved filled outcomes cannot be cherry-picked out of promotion', () => {
  const evaluation = {
    policyVersion: 'hybrid-forward-v6',
    decisionPolicyVersion: 'hybrid-shadow-v6',
    configurationKey: 'config-a',
    window: '2026-08',
    windowBasis: 'exchange_session',
    marketTimeZone: 'Asia/Seoul',
    cohortKey: 'hybrid-forward-v6:config-a:KR',
    cohortStartedAt: '2026-06-20T00:00:00.000Z',
    eligibleFromWindow: '2026-07',
    fullWindowEligible: true,
    frozenAtCreation: true,
  };
  const measured = recommendation({ evaluation });
  Object.assign(measured.outcome, {
    status: 'closed',
    r: 1,
    exitMarketPrice: 105,
  });
  for (const patch of [
    {
      status: 'closed',
      r: -2,
      exitMarketPrice: 90,
      coverage: { status: 'unknown' },
    },
    {
      status: 'closed',
      r: -2,
      exitMarketPrice: 90,
      coverage: { status: 'pending' },
    },
    { status: 'open' },
    { status: 'ambiguous', r: null },
    { status: 'closed', r: Infinity, exitMarketPrice: 105 },
    { status: 'closed', r: 2, exitMarketPrice: null },
  ]) {
    const unmeasured = recommendation({ evaluation });
    Object.assign(unmeasured.outcome, patch);
    const evidence = summarizeRecommendationOutcomes(
      [measured, unmeasured],
      at,
      'config-a',
    ).promotionByStrategy['breakout:KR'];
    assert.equal(evidence.allFilledOutcomesMeasured, false);
    assert.equal(evidence.unmeasuredOutcomes, 1);
    assert.equal(evidence.eligible, false);
    assert.equal(
      evidence.checks.find((check) => check.id === 'outcomeIntegrity').passed,
      false,
    );
  }
  const older = recommendation({
    evaluation: { ...evaluation, policyVersion: 'hybrid-forward-v4' },
  });
  const evidence = summarizeRecommendationOutcomes(
    [measured, older],
    at,
    'config-a',
  ).promotionByStrategy['breakout:KR'];
  assert.equal(evidence.allFilledOutcomesMeasured, true);
  assert.equal(evidence.unmeasuredOutcomes, 0);
});
