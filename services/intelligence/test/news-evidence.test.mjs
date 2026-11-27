import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalEventUrl,
  eventSourceTrust,
} from '../src/trading/event-provenance.mjs';
import {
  normalizeMarketEvents,
  assessEventIntelligence,
} from '../src/trading/event-intelligence.mjs';
import { assessEventRisk } from '../src/trading/event-risk.mjs';
import {
  assessNewsEvidence,
  scoreEventEvidence,
  newsResearchEntryAllowedNow,
  NEWS_EVIDENCE_POLICY,
} from '../src/trading/news-evidence.mjs';
import { syncEventStudy, eventStudyView } from '../src/trading/event-study.mjs';

const now = Date.parse('2026-10-02T14:30:00Z');
const iso = (at) => new Date(at).toISOString();
const sourceUrl = 'https://www.sec.gov/Archives/edgar/data/1/result.htm';
const event = (patch = {}) => ({
  id: 'official-result',
  trust: 'official',
  category: 'earnings',
  firstSeenAt: iso(now - 3_600_000),
  publishedAt: iso(now - 3_600_000),
  effectiveAt: iso(now - 3_600_000),
  publishedTimeKnown: true,
  comparisons: [
    { metric: 'revenue', status: 'comparable', surprisePct: 5 },
    { metric: 'eps', status: 'comparable', surprisePct: 5 },
  ],
  materiality: {},
  reaction: {
    status: 'observed',
    priceChangePct: 1,
    volumeRatio: 1.5,
    extensionAtr: 1,
  },
  ...patch,
});
const plan = {
  entryPrice: 100,
  entryMarketPrice: 100,
  stopPrice: 95,
  targetPrice: 110,
  initialRisk: 5,
  maxQuantity: 10,
  cost: { feeBps: 5, sellTaxBps: 0, slippageBps: 10 },
};
const stock = (at, news = []) => ({
  symbol: 'AAPL',
  currency: 'USD',
  market: '미국',
  state: 'ready',
  synthetic: false,
  tradable: true,
  entryUniverseAllowed: true,
  price: 100,
  at: iso(at - 1000),
  receivedAt: iso(at),
  sessionDate: '2026-10-02',
  sessionStart: '2026-10-02T13:30:00Z',
  sessionEnd: '2026-10-02T20:00:00Z',
  benchmark: '^GSPC',
  intraday: { oneMinute: [] },
  assessment: { eligible: true, strategyId: 'trend', decisionRoute: { plan } },
  eventRisk: { status: 'clear' },
  eventIntelligence: {
    assessedAt: iso(at),
    upcoming: [],
    status: 'clear',
    entryAllowed: true,
    researchEntryAllowed: true,
    reasons: ['test'],
    newsEvidence: assessNewsEvidence(news, {
      now: at,
      researchEntryAllowed: true,
    }),
  },
});
const bar = (at) => ({
  at: iso(at),
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 10000,
});
const state = () => ({
  config: { maxHoldingDays: 10 },
  accounts: { USD: { blocked: false } },
  orders: [],
  positions: [],
  benchmarks: [],
});

void test('source names cannot authenticate spoofed domains, credentials or non-HTTPS originals', () => {
  for (const url of [
    'https://www.sec.gov.evil.test/result',
    'https://www.sec.gov@evil.test/result',
    'http://www.sec.gov/result',
  ])
    assert.equal(
      eventSourceTrust({ sourceId: 'sec-filings', official: true, url }).tier,
      'unverified',
    );
  assert.equal(
    eventSourceTrust({
      sourceId: 'sec-filings',
      official: true,
      url: sourceUrl,
    }).tier,
    'official',
  );
  const forged = {
    sourceId: 'bbc-business',
    official: true,
    url: 'https://evil.test/apple',
    id: 'spoof',
    title: 'Apple results',
    kind: 'news',
    matchBasis: 'company-name',
    firstSeenAt: iso(now - 1000),
    publishedAt: iso(now - 1000),
  };
  assert.equal(normalizeMarketEvents([forged], now)[0].trust, 'unverified');
  const risk = assessEventRisk([forged], { status: 'connected' }, now);
  assert.equal(risk.unverifiedNewsCount, 1);
  assert.equal(risk.trustedNewsItems.length, 0);
});

void test('tracking parameters are removed without deleting meaningful article identifiers', () => {
  assert.equal(
    canonicalEventUrl(
      'https://www.bbc.com/news?id=42&utm_source=x&utm_medium=y&fbclid=z#top',
    ),
    'https://www.bbc.com/news?id=42',
  );
  assert.notEqual(
    canonicalEventUrl('https://www.bbc.com/news?id=42'),
    canonicalEventUrl('https://www.bbc.com/news?id=43'),
  );
});

void test('republished duplicate headlines retain original publication and receipt; count never boosts a score', () => {
  const original = {
    id: 'original',
    sourceId: 'bbc-business',
    official: true,
    symbol: 'AAPL',
    kind: 'news',
    title: 'Apple reports results',
    url: 'https://www.bbc.com/news/articles/a',
    firstSeenAt: iso(now - 48 * 3_600_000),
    publishedAt: iso(now - 48 * 3_600_000),
  };
  const copies = Array.from({ length: 10 }, (_, i) => ({
    ...original,
    id: `copy-${i}`,
    sourceId: i % 2 ? 'bbc-world' : 'bbc-business',
    url: `${original.url}?utm_source=${i}`,
    firstSeenAt: iso(now - 1000 + i),
    publishedAt: iso(now - 1000 + i),
  }));
  const merged = normalizeMarketEvents([...copies, original], now);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].duplicateCount, 10);
  assert.equal(merged[0].firstObservedAt, original.firstSeenAt);
  assert.equal(merged[0].firstPublishedAt, original.publishedAt);
  const scored = scoreEventEvidence(merged[0], now);
  assert.equal(scored.components.freshness, 0.25);
  assert.equal(scored.duplicateBoost, 0);
  assert.equal(scored.positiveEligible, false);
  assert(scored.scores.every((value) => value.score === null));
});

void test('fixed candidate profiles differ on the same quantified event without claiming calibrated probabilities', () => {
  const result = assessNewsEvidence([event()], {
    now,
    researchEntryAllowed: true,
  });
  assert.equal(
    result.models.find((model) => model.id === 'source-first')
      .researchEntryAllowed,
    true,
  );
  assert.equal(
    result.models.find((model) => model.id === 'materiality-first')
      .researchEntryAllowed,
    false,
  );
  assert.equal(
    result.models.find((model) => model.id === 'reaction-first')
      .researchEntryAllowed,
    true,
  );
  assert.equal(result.automaticPromotion, false);
  assert.equal(result.mode, 'shadow');
  assert.match(result.scoreMeaning, /수익확률 아님/);
  for (const model of result.models)
    assert.equal(
      Object.values(model.weights).reduce((sum, weight) => sum + weight, 0),
      1,
    );
});

void test('an updated article in a later collection retains the original event time across frames', () => {
  const original = {
    id: 'old',
    sourceId: 'bbc-business',
    official: true,
    symbol: 'AAPL',
    kind: 'news',
    title: 'Apple results',
    url: 'https://www.bbc.com/news/articles/a',
    firstSeenAt: iso(now - 48 * 3600000),
    publishedAt: iso(now - 48 * 3600000),
  };
  const previous = normalizeMarketEvents([original], now);
  const current = normalizeMarketEvents(
    [
      {
        ...original,
        id: 'updated',
        title: 'Apple results updated',
        firstSeenAt: iso(now - 1000),
        publishedAt: iso(now - 1000),
      },
    ],
    now,
    previous,
  );
  assert.equal(current[0].eventKey, previous[0].eventKey);
  assert.equal(current[0].firstPublishedAt, original.publishedAt);
  assert.equal(current[0].firstObservedAt, original.firstSeenAt);
  assert.equal(scoreEventEvidence(current[0], now).components.freshness, 0.25);
});

void test('missing consensus, timestamps or reaction cannot be compensated by a high source score', () => {
  for (const patch of [
    { comparisons: [] },
    { publishedTimeKnown: false },
    { publishedAt: iso(now + 1) },
    { reaction: { status: 'unavailable' } },
    { publishedAt: iso(now - 169 * 3_600_000) },
  ]) {
    const result = assessNewsEvidence([event(patch)], {
      now,
      researchEntryAllowed: true,
    });
    assert(
      result.models.every((model) => model.researchEntryAllowed === false),
    );
    assert(result.events[0].scores.every((value) => value.score === null));
  }
});

void test('negative surprises, dilution and excessive extension cannot be averaged away by positive events', () => {
  for (const patch of [
    {
      comparisons: [
        { metric: 'eps', status: 'comparable', surprisePct: -1 },
        { metric: 'revenue', status: 'comparable', surprisePct: 50 },
      ],
    },
    { category: 'dilution', materiality: { dilutionPct: { value: 5 } } },
    {
      reaction: {
        status: 'observed',
        priceChangePct: 20,
        volumeRatio: 10,
        extensionAtr: 3,
      },
    },
  ]) {
    const result = assessNewsEvidence(
      [event(), event({ id: 'risk', ...patch })],
      { now, researchEntryAllowed: true },
    );
    assert(result.models.every((model) => !model.researchEntryAllowed));
  }
  assert(
    assessNewsEvidence([event()], {
      now,
      researchEntryAllowed: false,
    }).models.every((model) => !model.researchEntryAllowed),
  );
});

void test('rumors get zero and cannot supply a positive event; no-news signals remain neutral', () => {
  const result = assessNewsEvidence([event({ trust: 'unverified' })], {
    now,
    researchEntryAllowed: true,
  });
  assert.equal(result.ignoredRumors, 1);
  assert.equal(result.informative, false);
  assert(result.events[0].scores.every((value) => value.score === 0));
  assert.equal(result.events[0].positiveEligible, false);
  assert(
    assessNewsEvidence([], { now, researchEntryAllowed: true }).models.every(
      (model) => model.researchEntryAllowed,
    ),
  );
});

void test('later-received forecasts are not usable by the full production evidence assessment', () => {
  const actual = {
    metric: 'eps',
    role: 'actual',
    value: 2,
    unit: 'USD/share',
    period: '2026Q3',
    scope: 'consolidated',
    publishedAt: iso(now - 3_600_000),
    knownAt: iso(now - 3500_000),
    sourceUrl,
  };
  const items = [
    {
      id: 'filing',
      eventKey: 'filing',
      sourceId: 'sec-filings',
      official: true,
      url: sourceUrl,
      symbol: 'AAPL',
      category: 'earnings',
      publishedAt: actual.publishedAt,
      firstSeenAt: actual.knownAt,
      facts: [
        actual,
        {
          ...actual,
          role: 'consensus',
          value: 1,
          publishedAt: iso(now - 4_000_000),
          knownAt: iso(now - 1000),
        },
      ],
    },
  ];
  const intel = assessEventIntelligence({
    instrument: stock(now),
    items,
    coverage: [
      { role: 'stock-disclosure', symbol: 'AAPL', status: 'connected' },
      { role: 'calendar', countryCode: 'US', status: 'connected' },
    ],
    eventRisk: { status: 'clear' },
    now,
  });
  assert.equal(
    intel.events[0].comparisons.find((value) => value.metric === 'eps').status,
    'missing_preannouncement_consensus',
  );
  assert(
    intel.newsEvidence.models.every((model) => !model.researchEntryAllowed),
  );
  assert.equal(intel.automaticPositiveEntry, false);
});

void test('candidate entry rechecks both assessment clocks, release windows and policy identity', () => {
  const quote = stock(now, [event()]);
  assert.equal(newsResearchEntryAllowedNow(quote, now, 'source-first'), true);
  quote.eventIntelligence.upcoming = [
    { windowStart: iso(now + 1000), windowEnd: iso(now + 100000) },
  ];
  assert.equal(
    newsResearchEntryAllowedNow(quote, now + 1000, 'source-first'),
    false,
  );
  quote.eventIntelligence.upcoming = [];
  assert.equal(
    newsResearchEntryAllowedNow(quote, now + 120001, 'source-first'),
    false,
  );
  quote.eventIntelligence.newsEvidence.policyVersion = 'unregistered-weights';
  assert.equal(newsResearchEntryAllowedNow(quote, now, 'source-first'), false);
});

void test('three candidates pair identical signals, incur identical costs and cannot mutate cash, positions or broker orders', () => {
  const s = state();
  s.brokerPaper = { orders: [], executions: [] };
  const original = structuredClone({
    accounts: s.accounts,
    brokerPaper: s.brokerPaper,
  });
  syncEventStudy(s, [stock(now, [event()])], now);
  const pair = s.eventStudy.pairs[0];
  assert.equal(pair.newsModels['materiality-first'].outcome.status, 'skipped');
  const next = stock(now + 180_000, [event()]);
  next.intraday.oneMinute = [bar(now + 60000), bar(now + 120000)];
  syncEventStudy(s, [next], now + 180000);
  assert.equal(pair.baseline.outcome.status, 'open');
  for (const id of ['source-first', 'reaction-first']) {
    assert.equal(pair.newsModels[id].outcome.status, 'open');
    assert.deepEqual(
      pair.newsModels[id].outcome.plan,
      pair.baseline.outcome.plan,
    );
  }
  assert.deepEqual(
    { accounts: s.accounts, brokerPaper: s.brokerPaper },
    original,
  );
  assert.deepEqual(s.orders, []);
  assert.deepEqual(s.positions, []);
  assert.equal(eventStudyView(s, now).newsModels.models.length, 3);
});

void test('a release window opening before the next completed minute skips every candidate as a cash choice', () => {
  const s = state();
  syncEventStudy(s, [stock(now, [event()])], now);
  const next = stock(now + 180000, [event()]);
  next.intraday.oneMinute = [bar(now + 60000), bar(now + 120000)];
  next.eventIntelligence.upcoming = [
    { windowStart: iso(now + 179000), windowEnd: iso(now + 3600000) },
  ];
  syncEventStudy(s, [next], now + 180000);
  assert.equal(s.eventStudy.pairs[0].baseline.outcome.status, 'open');
  assert(
    Object.values(s.eventStudy.pairs[0].newsModels).every(
      (row) => row.outcome.status === 'skipped',
    ),
  );
});

void test('neutral no-news observations do not become weight calibration evidence; frozen weights and history survive config changes', () => {
  const s = state();
  syncEventStudy(s, [stock(now)], now);
  const pair = s.eventStudy.pairs[0];
  const saved = structuredClone(pair);
  pair.baseline.outcome = {
    status: 'closed',
    r: -1,
    plan,
    exitMarketPrice: 95,
    filledAt: iso(now),
    closedAt: iso(now + 60000),
    coverage: { status: 'complete' },
  };
  for (const row of Object.values(pair.newsModels))
    row.outcome = { status: 'skipped' };
  const view = eventStudyView(s, now + 60000).newsModels;
  assert(
    view.models.every(
      (model) =>
        model.measuredPairs === 1 &&
        model.informativePairs === 0 &&
        model.verdict === 'insufficient_evidence',
    ),
  );
  const historic = structuredClone(pair);
  s.config.maxHoldingDays = 20;
  assert(
    eventStudyView(s, now).newsModels.models.every(
      (model) => model.totalPairs === 0,
    ),
  );
  assert.deepEqual(pair, historic);
  assert.deepEqual(
    saved.newsModels['source-first'].weights,
    NEWS_EVIDENCE_POLICY.profiles[0].weights,
  );
});

void test('repeated signals from one announcement cannot count as independent event evidence', () => {
  const s = state();
  syncEventStudy(s, [stock(now, [event()])], now);
  const template = structuredClone(s.eventStudy.pairs[0]);
  s.eventStudy.pairs = Array.from({ length: 31 }, (_, i) => {
    const pair = structuredClone(template);
    const filled = Date.parse('2026-10-02T14:30Z') + i * 86_400_000;
    pair.id = `pair-${i}`;
    pair.window = iso(filled).slice(0, 7);
    pair.eligibleFromWindow = '2026-10';
    pair.intelligence.events = [
      { trust: 'official', eventKey: 'one-announcement' },
    ];
    pair.baseline.outcome = {
      status: 'closed',
      r: -1,
      plan,
      exitMarketPrice: 95,
      filledAt: iso(filled),
      closedAt: iso(filled + 60000),
      coverage: { status: 'complete' },
    };
    for (const row of Object.values(pair.newsModels))
      row.outcome = {
        status: 'closed',
        r: 1,
        plan,
        exitMarketPrice: 110,
        filledAt: iso(filled),
        closedAt: iso(filled + 60000),
        coverage: { status: 'complete' },
      };
    return pair;
  });
  const models = eventStudyView(s, Date.parse('2026-12-02T14:30Z')).newsModels
    .models;
  assert(
    models.every((model) => model.completedDifference.independentDays === 31),
  );
  assert(
    models.every(
      (model) => model.completedEventDifference.independentEvents === 1,
    ),
  );
  assert(models.every((model) => model.verdict === 'insufficient_evidence'));
});
