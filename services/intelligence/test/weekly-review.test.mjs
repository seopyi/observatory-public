import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMarketState,
  upgradeEvidenceState,
  marketCommand,
  updateMarketState,
  validateMarketConfig,
} from '../src/trading/market-engine.mjs';
import { ensureHybridLedger } from '../src/trading/hybrid-ledger.mjs';
import {
  ensureWeeklyReview,
  syncWeeklyReview,
  weeklyReviewView,
  tradingWeek,
  candidateGate,
} from '../src/trading/weekly-review.mjs';
import {
  strategyConfigurationKey,
  forwardAssignment,
  validationCohortKey,
  tradingTimeZone,
} from '../src/trading/validation-policy.mjs';

const at = Date.parse('2026-06-20T00:00:00Z');
const now = Date.parse('2026-09-30T00:00:00Z');
const iso = (time) => new Date(time).toISOString();
const emptyFrame = (time) => ({
  collectedAt: iso(time),
  instruments: [],
  benchmarks: [],
});
const state = (time = at) =>
  upgradeEvidenceState(createMarketState(time), time);
const propose = (previous = state(), time = at) =>
  marketCommand(
    previous,
    { action: 'strategy_propose', config: { minVolumeRatio: 1.4 } },
    time,
  );
const dependencies = {
  validateConfig: validateMarketConfig,
  createCandidate(config, id, time) {
    return {
      ...createMarketState(time),
      id,
      config,
      hybridExperiment: { recommendations: [] },
    };
  },
  updateCandidate: (previous) => previous,
};

function seedExperiment(experiment, startedAt, r = 1) {
  const ledger = ensureHybridLedger(experiment);
  const key = strategyConfigurationKey(experiment.config);
  ledger.recommendations = ['momentum', 'breakout'].flatMap((strategyId) =>
    ['한국', '미국'].flatMap((market) =>
      Array.from({ length: 200 }, (_, index) => {
        const month = index < 100 ? '07' : '08';
        const day = String(1 + (index % 28)).padStart(2, '0');
        const filledAt = `2026-${month}-${day}T14:00:00.000Z`;
        const cohort = {
          key: validationCohortKey(key, market),
          configurationKey: key,
          marketTimeZone: tradingTimeZone(market),
          startedAt,
          eligibleFromWindow: '2026-07',
        };
        return {
          id: `${experiment.id}:recommendation:${strategyId}:${market}:${index}`,
          symbol: `TEST-${index}`,
          strategyId,
          market,
          createdAt: filledAt,
          sessionDate: `2026-${month}-${day}`,
          marketAt: filledAt,
          regimeCode: 'TREND_UP',
          evaluation: forwardAssignment(
            filledAt,
            'hybrid-shadow-v6',
            key,
            market,
            `2026-${month}-${day}`,
            cohort,
          ),
          outcome: {
            status: 'closed',
            r,
            filledAt,
            closedAt: `2026-${month}-${day}T15:00:00.000Z`,
            exitMarketPrice: 100 + 5 * r,
            excessReturn: 0.01,
            plan: {
              entryPrice: 100,
              stopPrice: 95,
              targetPrice: 110,
              initialRisk: 5,
              cost: { feeBps: 0, slippageBps: 0, sellTaxBps: 0 },
            },
            coverage: { status: 'complete', gaps: [] },
          },
        };
      }),
    ),
  );
}

test('KST Monday boundary, year rollover and invalid dates', () => {
  assert.equal(tradingWeek('2026-09-27T14:59:59Z').id, '2026-09-21');
  assert.equal(tradingWeek('2026-09-27T15:00:00Z').id, '2026-09-28');
  assert.equal(tradingWeek('2026-12-31T20:00:00Z').id, '2026-12-28');
  assert.equal(tradingWeek('2027-01-03T15:00:00Z').id, '2027-01-04');
  assert.throws(() => tradingWeek('invalid'));
});

test('weekly account performance uses observed equity and preserves currency and fees', () => {
  const monday = Date.parse('2026-09-20T15:00:00Z');
  const s = state(monday);
  syncWeeklyReview(s, emptyFrame(monday), monday, dependencies);
  s.accounts.USD.cash += 100;
  s.accounts.USD.realizedPnl += 100;
  s.accounts.USD.fees += 2;
  syncWeeklyReview(
    s,
    emptyFrame(monday + 60_000),
    monday + 60_000,
    dependencies,
  );
  const current = weeklyReviewView(s, monday + 60_000).current;
  const usd = current.accounts.find(
    (account) => account.id === 'main' && account.currency === 'USD',
  );
  assert.equal(usd.returnPct, (10100 / 10000 - 1) * 100);
  assert.equal(usd.realizedPnl, 100);
  assert.equal(usd.fees, 2);
  const next = monday + 7 * 86_400_000;
  // This new-week change must not leak into the completed week's return.
  s.accounts.USD.cash += 500;
  syncWeeklyReview(s, emptyFrame(next), next, dependencies);
  const saved = weeklyReviewView(s, next).reports[0].accounts.find(
    (account) => account.id === 'main' && account.currency === 'USD',
  );
  assert.equal(saved.endEquity, 10100);
  assert.equal(saved.endAt, iso(monday + 60_000));
  assert.equal(
    weeklyReviewView(s, next).current.accounts.find(
      (account) => account.id === 'main' && account.currency === 'USD',
    ).startEquity,
    10600,
  );
});

test('a completed week freezes once, excludes the next boundary and never borrows promotion', () => {
  const monday = Date.parse('2026-09-20T15:00:00Z');
  const next = monday + 7 * 86_400_000;
  const s = state(monday);
  ensureWeeklyReview(s, monday);
  const ledger = ensureHybridLedger(s);
  ledger.recommendations = [next - 1, next].map((time) => ({
    createdAt: iso(monday),
    outcome: {
      status: 'closed',
      closedAt: iso(time),
      r: -1,
      coverage: { status: 'complete' },
    },
  }));
  syncWeeklyReview(s, emptyFrame(next), next, dependencies);
  const saved = structuredClone(s.hybridExperiment.weeklyReview.reports);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].metrics.count, 1);
  assert.equal(saved[0].metrics.totalR, -1);
  assert.equal(saved[0].frozen, true);
  assert.equal('promotionByStrategy' in saved[0].metrics, false);
  ledger.recommendations[0].outcome.r = 10;
  const restarted = JSON.parse(JSON.stringify(s));
  syncWeeklyReview(
    restarted,
    emptyFrame(next + 60_000),
    next + 60_000,
    dependencies,
  );
  assert.deepEqual(restarted.hybridExperiment.weeklyReview.reports, saved);
});

test('unknown losses are visible, first partial week and gaps cannot generate candidates', () => {
  const monday = Date.parse('2026-09-20T15:00:00Z'),
    next = monday + 7 * 86_400_000;
  const s = state(monday);
  ensureWeeklyReview(s, monday + 1000);
  ensureHybridLedger(s).recommendations = [
    {
      createdAt: iso(monday),
      outcome: {
        status: 'closed',
        closedAt: iso(next - 1000),
        r: -5,
        coverage: { status: 'unknown' },
      },
    },
  ];
  syncWeeklyReview(s, emptyFrame(next), next, dependencies);
  const report = weeklyReviewView(s, next).reports[0];
  assert.equal(report.partial, true);
  assert.equal(report.metrics.count, 0);
  assert.equal(report.metrics.unmeasuredClosed, 1);
  assert.equal(s.hybridExperiment.weeklyReview.proposals.length, 0);
});

test('a losing complete week creates one frozen candidate and an empty independent control', () => {
  const monday = Date.parse('2026-09-20T15:00:00Z'),
    next = monday + 7 * 86_400_000;
  const s = state(monday);
  ensureWeeklyReview(s, monday);
  const key = strategyConfigurationKey(s.config);
  ensureHybridLedger(s).recommendations = Array.from(
    { length: 20 },
    (_, i) => ({
      createdAt: iso(monday + i * 60_000),
      evaluation: { configurationKey: key, policyVersion: 'hybrid-forward-v6' },
      outcome: {
        status: 'closed',
        closedAt: iso(next - 60_000),
        r: -1,
        coverage: { status: 'complete' },
      },
    }),
  );
  syncWeeklyReview(s, emptyFrame(next), next, dependencies);
  const p = s.hybridExperiment.weeklyReview.proposals[0];
  assert.equal(p.source, 'weekly');
  assert.equal(p.config.minVolumeRatio, 1.4);
  assert.equal(p.testingStartedAt, iso(next));
  assert.deepEqual(p.candidate.hybridExperiment.recommendations, []);
  assert.deepEqual(p.control.hybridExperiment.recommendations, []);
  assert.equal(p.control.config.minVolumeRatio, 1.2);
  syncWeeklyReview(s, emptyFrame(next + 60_000), next + 60_000, dependencies);
  assert.equal(s.hybridExperiment.weeklyReview.proposals.length, 1);
  assert.equal(s.config.minVolumeRatio, 1.2);
});

test('candidate commands preserve the account, reject forged inputs and allow only one experiment', () => {
  const original = state();
  ensureHybridLedger(original).recommendations.push({
    id: 'baseline',
    outcome: null,
  });
  const s = propose(original);
  const p = s.hybridExperiment.weeklyReview.proposals[0];
  assert.deepEqual(s.accounts, original.accounts);
  assert.deepEqual(s.orders, original.orders);
  assert.equal(s.config.minVolumeRatio, 1.2);
  assert.equal(p.candidate.status, 'paused');
  assert.equal(p.candidate.hybridExperiment, undefined);
  assert.equal(p.control.hybridExperiment, undefined);
  assert.throws(() => propose(s), /기존 후보/);
  for (const patch of [
    { feeBps: 0 },
    { minVolumeRatio: NaN },
    { liveExecution: 1 },
    {},
    { minVolumeRatio: 1.2 },
  ])
    assert.throws(() =>
      marketCommand(
        original,
        { action: 'strategy_propose', config: patch },
        at,
      ),
    );
  const publicView = weeklyReviewView(s, at);
  assert.equal('candidate' in publicView.proposals[0], false);
  assert.equal('control' in publicView.proposals[0], false);
  assert.equal(publicView.proposals[0].gate.canApply, false);
  assert.throws(
    () => marketCommand(s, { action: 'strategy_apply', proposalId: p.id }, at),
    /전진 검증/,
  );
});

test('only later frames advance candidates, preserve baseline evidence and never execute orders', () => {
  const s = propose();
  ensureHybridLedger(s).recommendations.push({ id: 'original', outcome: null });
  const repeated = updateMarketState(s, emptyFrame(at), at);
  assert.equal(
    repeated.hybridExperiment.weeklyReview.proposals[0].candidate.tick,
    0,
  );
  const newer = updateMarketState(
    repeated,
    emptyFrame(at + 60_000),
    at + 60_000,
  );
  const p = newer.hybridExperiment.weeklyReview.proposals[0];
  assert.equal(p.candidate.tick, 1);
  assert.equal(p.control.tick, 1);
  assert.equal(p.candidate.orderCount, 0);
  assert.equal(p.control.orderCount, 0);
  assert.equal(p.candidate.weeklyCandidate, true);
  assert.equal(p.candidate.hybridExperiment.weeklyReview, undefined);
  assert.equal(newer.hybridExperiment.recommendations[0].id, 'original');
});

test('four independent scopes and contemporaneous control are mandatory for application', () => {
  const s = propose(),
    p = s.hybridExperiment.weeklyReview.proposals[0];
  seedExperiment(p.candidate, p.testingStartedAt, 1);
  seedExperiment(p.control, p.testingStartedAt, 0.5);
  assert.equal(candidateGate(s, p, now).canApply, true);
  const applied = marketCommand(
    s,
    { action: 'strategy_apply', proposalId: p.id },
    now,
  );
  assert.equal(applied.config.minVolumeRatio, 1.4);
  assert.deepEqual(applied.strategyEvidence, {});
  assert.equal(
    applied.hybridExperiment.weeklyReview.proposals[0].status,
    'applied',
  );
  assert.deepEqual(applied.accounts, s.accounts);
  for (const mutate of [
    (copy) => {
      copy.status = 'running';
    },
    (copy) => {
      copy.positions.push({ id: 'holding' });
    },
    (copy) => {
      copy.pending.push({ id: 'pending' });
    },
    (copy) => {
      copy.config.minVolumeRatio = 1.5;
    },
    (copy) => {
      copy.hybridExperiment.weeklyReview.proposals[0].config.minVolumeRatio = 1.5;
    },
    (copy) => {
      copy.hybridExperiment.weeklyReview.proposals[0].candidate.hybridExperiment.recommendations =
        [];
    },
    (copy) => {
      copy.hybridExperiment.weeklyReview.proposals[0].control.hybridExperiment.recommendations[0].outcome.coverage.status =
        'unknown';
    },
    (copy) => {
      copy.hybridExperiment.weeklyReview.proposals[0].candidate.hybridExperiment.recommendations =
        p.candidate.hybridExperiment.recommendations.filter(
          (row) => row.market === '한국',
        );
    },
    (copy) => {
      seedExperiment(
        copy.hybridExperiment.weeklyReview.proposals[0].control,
        p.testingStartedAt,
        1.5,
      );
    },
  ]) {
    const copy = structuredClone(s);
    mutate(copy);
    assert.throws(() =>
      marketCommand(copy, { action: 'strategy_apply', proposalId: p.id }, now),
    );
  }
});

test('old or foreign experiment rows and cached eligibility cannot promote a new candidate', () => {
  const s = propose(),
    p = s.hybridExperiment.weeklyReview.proposals[0];
  seedExperiment(p.candidate, p.testingStartedAt);
  seedExperiment(p.control, p.testingStartedAt, 0.5);
  for (const row of p.candidate.hybridExperiment.recommendations)
    row.id = `baseline:${row.id}`;
  p.eligible = true;
  p.candidate.strategyEvidence = { 'breakout:KR': { eligible: true } };
  assert.equal(candidateGate(s, p, now).eligible, false);
  assert.equal(candidateGate(s, p, now).observedSignals, 0);
});

test('qualified research candidates keep collecting review signals instead of switching to auto paper', () => {
  const s = propose(),
    p = s.hybridExperiment.weeklyReview.proposals[0];
  seedExperiment(p.candidate, p.testingStartedAt, 1);
  const time = Date.parse('2026-09-30T15:00:00Z');
  const quote = {
    symbol: 'AAPL',
    name: 'Apple',
    market: '미국',
    currency: 'USD',
    benchmark: '^GSPC',
    sector: '정보기술',
    price: 105,
    synthetic: false,
    state: 'ready',
    tradable: true,
    availableQuantity: 1000,
    at: iso(time - 1000),
    receivedAt: iso(time),
    maxAgeSeconds: 180,
    sessionDate: '2026-09-30',
    sessionStart: '2026-09-30T13:30:00Z',
    sessionEnd: '2026-09-30T20:00:00Z',
    eventRisk: { status: 'clear', reasons: [] },
    indicators: {
      asOf: '2026-09-29',
      sma20: 100,
      sma60: 95,
      volumeRatio: 2,
      lastClose: 104,
    },
    features: {
      asOf: '2026-09-29',
      atr14: 2,
      sma20: 100,
      sma60: 95,
      return20: 5,
      return60: 10,
      averageTradingValue20: 1e8,
      extensionAtr: 2.5,
      high20: 104,
    },
  };
  const frame = {
    collectedAt: iso(time),
    instruments: [quote],
    benchmarks: [
      {
        symbol: '^GSPC',
        sessionEnd: '2026-09-30T20:00:00Z',
        price: 105,
        synthetic: false,
        state: 'ready',
        at: iso(time - 1000),
        receivedAt: iso(time),
        maxAgeSeconds: 180,
        features: {
          asOf: '2026-09-29',
          sma20: 100,
          sma60: 95,
          return20: 2,
          dayChangePct: 1,
          realizedVol20: 15,
        },
      },
    ],
  };
  const candidate = updateMarketState(p.candidate, frame, time);
  assert.equal(candidate.strategyEvidence['breakout:US'].eligible, true);
  assert.equal(
    candidate.instruments[0].assessment.decisionRoute.route,
    'REVIEW',
  );
  assert.equal(candidate.hybridExperiment.recommendations.length, 801);
  assert.equal(candidate.hybridExperiment.autoPaperTrades.length, 0);
  const ordinary = structuredClone(p.candidate);
  ordinary.weeklyCandidate = false;
  assert.equal(
    updateMarketState(ordinary, frame, time).instruments[0].assessment
      .decisionRoute.route,
    'AUTO_PAPER',
  );
});

test('cancelled and stale candidates preserve evidence, stop advancing and cannot be applied', () => {
  const s = propose(),
    p = s.hybridExperiment.weeklyReview.proposals[0];
  const cancelled = marketCommand(
    s,
    { action: 'strategy_cancel', proposalId: p.id },
    at + 1,
  );
  assert.equal(
    cancelled.hybridExperiment.weeklyReview.proposals[0].status,
    'cancelled',
  );
  const stopped = updateMarketState(
    cancelled,
    emptyFrame(at + 60_000),
    at + 60_000,
  );
  assert.equal(
    stopped.hybridExperiment.weeklyReview.proposals[0].candidate.tick,
    0,
  );
  const changed = marketCommand(
    s,
    { action: 'configure', config: { ...s.config, minVolumeRatio: 1.6 } },
    at + 1,
  );
  const stale = updateMarketState(
    changed,
    emptyFrame(at + 60_000),
    at + 60_000,
  );
  assert.equal(
    stale.hybridExperiment.weeklyReview.proposals[0].status,
    'stale',
  );
  assert.throws(() =>
    marketCommand(stale, { action: 'strategy_apply', proposalId: p.id }, now),
  );
});
