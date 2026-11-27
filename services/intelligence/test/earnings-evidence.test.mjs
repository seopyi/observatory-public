import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceRegistry } from '../src/sources.mjs';
import {
  validateEventFact,
  assessEventIntelligence,
} from '../src/trading/event-intelligence.mjs';
import {
  EARNINGS_PROVIDERS,
  parseNasdaqEarningsDate,
  parseNasdaqEarningsForecast,
  parseNaverEarningsForecast,
  parseDartEarningsSchedule,
  collectPublicEarnings,
} from '../src/adapters/earnings-evidence.mjs';

const dateBody = (symbol = 'AAPL', date = '10/29/2026') => ({
  status: { rCode: 200 },
  data: {
    heading: `${symbol} Earnings Date`,
    reportText: `Company is estimated to report earnings on ${date}. The upcoming earnings date is derived from an algorithm.`,
  },
});
const forecastBody = (
  rows = [
    { fiscalEnd: 'Sep 2026', consensusEPSForecast: 1.98, noOfEstimates: 8 },
  ],
) => ({
  status: { rCode: 200 },
  data: {
    symbol: 'aapl',
    quarterlyForecast: { asOf: null, rows },
    yearlyForecast: {
      rows: [
        { fiscalEnd: 'Sep 2026', consensusEPSForecast: 8.74, noOfEstimates: 5 },
      ],
    },
  },
});
const naverBody = {
  itemCode: '005930',
  financePeriodType: 'quarter',
  financeInfo: {
    trTitleList: [
      { key: '202606', title: '2026.06.', isConsensus: 'N' },
      { key: '202609', title: '2026.09.', isConsensus: 'Y' },
    ],
    rowList: [
      {
        title: '매출액',
        columns: { 202606: { value: '100' }, 202609: { value: '200' } },
      },
      { title: '영업이익', columns: { 202609: { value: '-10' } } },
      { title: 'EPS', columns: { 202609: { value: '0' } } },
      { title: 'ROE', columns: { 202609: { value: '99' } } },
    ],
  },
};
const xml = (
  purpose = '2026년 3분기 경영실적 발표',
  dates = '2026-10-29',
  time = '10:00',
) =>
  `<table><tr><td>2. 목적</td><td>${purpose}</td></tr><tr><td>1. 일시</td><td>일자</td><td>${dates}</td></tr><tr><td>시간</td><td>${time}</td></tr></table>`;
const context = {
  symbol: '005930.KS',
  sourceUrl: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261001000001',
  now: Date.parse('2026-10-02T12:00Z'),
};

void test('public sources enable without paid credentials and the explicit switch disables all earnings feeds', () => {
  const on = sourceRegistry({});
  for (const id of [
    EARNINGS_PROVIDERS.calendar,
    EARNINGS_PROVIDERS.usForecast,
    EARNINGS_PROVIDERS.krForecast,
  ])
    assert.equal(on.find((s) => s.id === id).enabled, true);
  assert.equal(
    on.find((s) => s.id === EARNINGS_PROVIDERS.krCalendar).enabled,
    false,
  );
  assert.equal(
    sourceRegistry({ DART_API_KEY: 'fixture' }).find(
      (s) => s.id === EARNINGS_PROVIDERS.krCalendar,
    ).enabled,
    true,
  );
  assert(
    sourceRegistry({
      DART_API_KEY: 'fixture',
      PUBLIC_EARNINGS_ENABLED: 'false',
    })
      .filter((s) => s.kind === 'earnings-data')
      .every((s) => !s.enabled),
  );
});
void test('Nasdaq algorithmic dates stay estimated and local date anchors respect US daylight saving', () => {
  const october = parseNasdaqEarningsDate(dateBody(), 'AAPL');
  assert.equal(october.timeCertainty, 'provider-estimated');
  assert.equal(october.startsAt, '2026-10-29T04:00:00.000Z');
  const winter = parseNasdaqEarningsDate(
    dateBody('AAPL', '11/18/2026'),
    'AAPL',
  );
  assert.equal(winter.startsAt, '2026-11-18T05:00:00.000Z');
  assert.equal(october.provider, 'Nasdaq / Zacks Investment Research');
});
void test('wrong symbols, changed schemas and impossible dates fail; unavailable dates are explicit observations', () => {
  assert.throws(() => parseNasdaqEarningsDate(dateBody('MSFT'), 'AAPL'));
  assert.throws(() =>
    parseNasdaqEarningsDate(dateBody('AAPL', '02/30/2026'), 'AAPL'),
  );
  assert.throws(() =>
    parseNasdaqEarningsDate(
      {
        status: { rCode: 200 },
        data: {
          heading: 'AAPL Earnings Date',
          reportText: 'Unexpected date 2026-10-29',
        },
      },
      'AAPL',
    ),
  );
  assert.equal(
    parseNasdaqEarningsDate(
      {
        ...dateBody(),
        data: {
          heading: 'AAPL Earnings Date',
          reportText: 'Data is not available',
        },
      },
      'AAPL',
    ).status,
    'no-data',
  );
  for (const text of [
    "Our vendor hasn't provided us with the upcoming earnings report date.",
    'Company is estimated to report earnings on  TBA.',
  ]) {
    assert.equal(
      parseNasdaqEarningsDate(
        {
          ...dateBody(),
          data: {
            heading: 'AAPL Earnings Date',
            reportText: text,
            announcement: 'Earnings announcement* for AAPL: Oct 29, 2026',
          },
        },
        'AAPL',
      ).status,
      'no-data',
    );
  }
  assert.throws(() =>
    parseNasdaqEarningsForecast(
      { ...forecastBody(), data: { ...forecastBody().data, symbol: 'msft' } },
      'AAPL',
    ),
  );
});
void test('quarterly forecasts preserve provider numbers without inventing publication, fiscal boundaries or GAAP compatibility', () => {
  const result = parseNasdaqEarningsForecast(forecastBody(), 'AAPL');
  assert.equal(result.forecasts.length, 1);
  assert.equal(result.forecasts[0].value, 1.98);
  assert.equal(result.forecasts[0].periodEndMonth, '2026-09');
  assert.equal(result.forecasts[0].unit, 'USD/share');
  assert.equal(result.publishedAt, null);
  assert.equal(result.asOf, null);
  assert.equal(result.forecasts[0].accountingBasis, 'unknown');
  assert.equal(result.forecasts[0].comparisonEligible, false);
  assert.throws(() =>
    validateEventFact({
      ...result.forecasts[0],
      role: 'consensus',
      provider: result.provider,
    }),
  );
  assert.throws(() =>
    parseNasdaqEarningsForecast(
      forecastBody([
        { fiscalEnd: 'Unknown', consensusEPSForecast: 2, noOfEstimates: 3 },
      ]),
      'AAPL',
    ),
  );
  assert.throws(() =>
    parseNasdaqEarningsForecast(
      forecastBody([
        { fiscalEnd: 'Sep 2026', consensusEPSForecast: 2, noOfEstimates: 0 },
      ]),
      'AAPL',
    ),
  );
});
void test('domestic collector accepts only marked estimates; unreported monetary scales stay original units', () => {
  const result = parseNaverEarningsForecast(naverBody, '005930.KS');
  assert.equal(result.forecasts.length, 3);
  assert.deepEqual(
    result.forecasts.map((f) => f.value),
    [200, -10, 0],
  );
  assert(
    result.forecasts.every(
      (f) => f.unit === 'provider-unit' && !f.comparisonEligible,
    ),
  );
  assert.throws(() => parseNaverEarningsForecast(naverBody, '000660.KS'));
});
void test('DART exact financial-results IR schedules use Korean time; unrelated IR and conflicting dates are rejected', () => {
  const schedule = parseDartEarningsSchedule(xml(), context);
  assert.equal(schedule.startsAt, '2026-10-29T01:00:00.000Z');
  assert.equal(schedule.timeCertainty, 'company-confirmed');
  assert.equal(
    parseDartEarningsSchedule(xml('회사 소개 및 사업 현황 설명'), context),
    null,
  );
  assert.equal(
    parseDartEarningsSchedule(xml(undefined, '2026-10-29 2026-10-30'), context),
    null,
  );
  assert.equal(
    parseDartEarningsSchedule(xml(undefined, undefined, ''), context)
      .timeCertainty,
    'date-only',
  );
  assert.throws(() =>
    parseDartEarningsSchedule(xml(), {
      ...context,
      sourceUrl: 'https://dart.fss.or.kr.evil.test/document',
    }),
  );
});
void test('an estimated release triggers the existing whole-day hold without making a positive research candidate', () => {
  const now = Date.parse('2026-10-29T14:00Z');
  const schedule = {
    ...parseNasdaqEarningsDate(dateBody(), 'AAPL'),
    id: 'date',
    symbol: 'AAPL',
    url: 'https://www.nasdaq.com/market-activity/stocks/aapl/earnings',
    category: 'earnings',
    firstSeenAt: '2026-10-02T12:00:00Z',
  };
  const result = assessEventIntelligence({
    instrument: { symbol: 'AAPL', currency: 'USD', synthetic: false },
    schedules: [schedule],
    coverage: [
      {
        sourceId: 'sec-filings',
        symbol: 'AAPL',
        role: 'stock-disclosure',
        countryCode: 'US',
        status: 'connected',
      },
      {
        sourceId: 'bls-release-calendar',
        role: 'calendar',
        countryCode: 'US',
        status: 'connected',
      },
    ],
    eventRisk: { status: 'clear' },
    now,
  });
  assert.equal(result.status, 'hold');
  assert.equal(result.entryAllowed, false);
  assert.equal(result.positiveCandidateCount, 0);
  assert(result.upcoming[0].active);
  assert.equal(result.upcoming[0].windowEnd, '2026-10-30T04:00:00.000Z');
});
void test('collection records receipt after response, spaces requests and limits writes to independent earnings tables', async () => {
  let at = Date.parse('2026-10-02T12:00Z');
  const writes = [];
  const sleeps = [];
  const client = {
    query: async (sql, values) => {
      writes.push({ sql, values });
      return { rows: [] };
    },
    release: () => {},
  };
  const pool = {
    query: async (sql) => ({
      rows: sql.includes('FROM paper_trading_sessions')
        ? [{ payload: { instruments: [{ symbol: 'AAPL', currency: 'USD' }] } }]
        : [],
    }),
    connect: async () => client,
  };
  const result = await collectPublicEarnings(
    {
      pool,
      now: () => at,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetchPage: async () => {
        at += 10000;
        return { body: forecastBody(), bytes: 123 };
      },
    },
    {
      sourceId: EARNINGS_PROVIDERS.usForecast,
      currency: 'USD',
      kind: 'forecast',
      parser: parseNasdaqEarningsForecast,
      path: (symbol) =>
        `https://api.nasdaq.com/api/analyst/${symbol}/earnings-forecast`,
    },
  );
  assert.equal(result.response.bytes, 123);
  assert.deepEqual(sleeps, [1000]);
  const write = writes.find((w) =>
    w.sql.includes('INSERT INTO market_earnings_observations'),
  );
  assert.equal(write.values[5].toISOString(), '2026-10-02T12:00:10.000Z');
  assert(
    !writes.some((w) =>
      /UPDATE paper_trading_sessions|market_event_evidence|broker_order/.test(
        w.sql,
      ),
    ),
  );
});
void test('a single provider failure preserves other stock observations and surfaces a partial collection error', async () => {
  const writes = [];
  const client = {
    query: async (sql, values) => {
      writes.push({ sql, values });
      return { rows: [] };
    },
    release: () => {},
  };
  const pool = {
    query: async (sql, values) => {
      if (sql.includes('FROM paper_trading_sessions'))
        return {
          rows: [
            {
              payload: {
                instruments: [
                  { symbol: 'AAPL', currency: 'USD' },
                  { symbol: 'MSFT', currency: 'USD' },
                ],
              },
            },
          ],
        };
      writes.push({ sql, values });
      return { rows: [] };
    },
    connect: async () => client,
  };
  await assert.rejects(
    collectPublicEarnings(
      {
        pool,
        sleep: async () => {},
        fetchPage: async (url) => {
          if (url.includes('MSFT')) throw new Error('fixture');
          return { body: forecastBody() };
        },
      },
      {
        sourceId: EARNINGS_PROVIDERS.usForecast,
        currency: 'USD',
        kind: 'forecast',
        parser: parseNasdaqEarningsForecast,
        path: (symbol) => `https://api.nasdaq.com/${symbol}`,
      },
    ),
    /partial_failure:1\/2/,
  );
  assert(
    writes.some(
      (w) =>
        w.sql.includes('market_earnings_observations') &&
        w.values[2] === 'AAPL',
    ),
  );
  assert(
    writes.some(
      (w) => w.sql.includes("'unavailable'") && w.values[1] === 'MSFT',
    ),
  );
});
