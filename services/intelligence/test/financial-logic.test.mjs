import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  parseDartFinancials,
  saveFinancialReport,
  readFinancialReports,
  collectDartFinancials,
} from '../src/adapters/dart-financials.mjs';
import {
  assessFinancials,
  financialEntryCheck,
} from '../src/trading/financial-assessment.mjs';
import {
  intradayEventBlockers,
  enrichIntradayEvents,
} from '../src/trading/intraday-events.mjs';
import {
  capturePositionStudy,
  advancePositionStudies,
} from '../src/trading/position-study.mjs';
import {
  summarizeHorizonReview,
  readMultiHorizonReview,
} from '../src/trading/multi-horizon-review.mjs';
import { archivePositionEvidence } from '../src/trading/position-evidence-store.mjs';

const now = Date.parse('2026-11-05T01:00:00Z'),
  iso = (n) => new Date(n).toISOString();
const identity = {
  symbol: '005930.KS',
  companyCode: '00126380',
  year: '2026',
  reportCode: '11012',
  filingId: '20260814003699',
};
function fixture() {
  const common = {
    stock_code: '005930',
    corp_code: '00126380',
    bsns_year: '2026',
    reprt_code: '11012',
    rcept_no: identity.filingId,
    currency: 'KRW',
    fs_div: 'CFS',
  };
  const major = {
    status: '000',
    list: [
      ...[
        ['매출액', '1200', '1000'],
        ['영업이익', '200', '100'],
      ].map(([name, current, previous]) => ({
        ...common,
        sj_div: 'IS',
        account_nm: name,
        thstrm_dt: '2026.01.01 ~ 2026.06.30',
        frmtrm_dt: '2025.01.01 ~ 2025.06.30',
        thstrm_amount: '999999',
        frmtrm_amount: '1',
        thstrm_add_amount: current,
        frmtrm_add_amount: previous,
      })),
      ...[
        ['자산총계', '2000'],
        ['부채총계', '800'],
        ['자본총계', '1200'],
      ].map(([name, amount]) => ({
        ...common,
        sj_div: 'BS',
        account_nm: name,
        thstrm_dt: '2026.06.30 현재',
        thstrm_amount: amount,
      })),
    ],
  };
  const full = {
    status: '000',
    list: [
      {
        ...common,
        sj_div: 'CF',
        account_id: 'ifrs-full_CashFlowsFromUsedInOperatingActivities',
        thstrm_amount: '250',
      },
    ],
  };
  return { major, full };
}
function report() {
  const { major, full } = fixture();
  return {
    ...parseDartFinancials(major, full, identity),
    id: 'fixture',
    knownAt: iso(now),
    checkedAt: iso(now),
    coverageStatus: 'connected',
  };
}

void test('official cumulative earnings never use the three-month amount and preserve explicit scope, dates and units', () => {
  const r = report();
  assert.equal(r.revenue.current, 1200);
  assert.equal(r.operatingIncome.previous, 100);
  assert.equal(r.basis, 'year-to-date');
  assert.equal(r.operatingCashFlow, 250);
  assert.equal(r.scope, 'consolidated');
  const a = assessFinancials(r, now);
  assert(Math.abs(a.revenueGrowthPct - 20) < 1e-8);
  assert(a.eligible.swing && a.eligible.longterm);
  assert.equal(a.consensusSurprise, null);
  assert.equal(a.valuation, null);
});
void test('inconsistent periods, currencies, fiscal calendars, identities and cashflow revisions never silently mix', () => {
  for (const mutate of [
    (f) => (f.major.list[0].frmtrm_dt = '2025.01.01 ~ 2025.03.31'),
    (f) => (f.major.list[0].currency = 'USD'),
    (f) => (f.major.list[0].stock_code = '000660'),
    (f) =>
      f.major.list.forEach(
        (r) => r.sj_div === 'IS' && (r.thstrm_dt = '2026.04.01 ~ 2026.06.30'),
      ),
    (f) => (f.full.list[0].rcept_no = '20260814000001'),
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => parseDartFinancials(f.major, f.full, identity));
  }
  const f = fixture();
  f.major.list.push({ ...f.major.list[0] });
  assert.throws(() => parseDartFinancials(f.major, f.full, identity));
});
void test('missing cumulative data or ambiguous CF stays unavailable; a real loss-to-profit change is distinct from surprise', () => {
  const f = fixture();
  delete f.major.list[0].thstrm_add_amount;
  assert.throws(() => parseDartFinancials(f.major, f.full, identity));
  const r = report();
  r.operatingCashFlow = null;
  let a = assessFinancials(r, now);
  assert(a.eligible.swing);
  assert(!a.eligible.longterm);
  r.operatingIncome.previous = -50;
  a = assessFinancials(r, now);
  assert(a.eligible.swing);
  assert.equal(a.operatingGrowthPct, null);
  assert.equal(a.consensusSurprise, null);
  r.equity = -5;
  assert(!assessFinancials(r, now).eligible.longterm);
});
void test('future receipt, old reports, failed refreshes and stale assessment cannot authorize entry', () => {
  for (const change of [
    { knownAt: iso(now + 1) },
    { checkedAt: iso(now - 25 * 3600000) },
    { coverageStatus: 'unavailable' },
    { period: { end: '2025-12-31' } },
  ])
    assert(!assessFinancials({ ...report(), ...change }, now).eligible.swing);
  const instrument = { financialAssessment: assessFinancials(report(), now) };
  assert(financialEntryCheck(instrument, 'swing', now).passed);
  assert(!financialEntryCheck(instrument, 'swing', now + 120001).passed);
});
void test('dynamic intraday symbols receive their own disclosure evidence, even outside the regular daily frame', () => {
  const context = {
    knownAt: now,
    symbols: ['005930.KS'],
    news: [],
    events: [
      {
        id: 'dilution',
        sourceId: 'opendart-disclosures',
        official: true,
        kind: 'disclosure',
        stockCode: '005930',
        reportName: '유상증자결정',
        title: '삼성전자 유상증자결정',
        url: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261105000001',
        firstSeenAt: iso(now - 1000),
        publishedAt: iso(now - 3600000),
      },
    ],
    coverage: { status: 'connected', checkedAt: iso(now) },
    inputs: {
      facts: new Map(),
      coverage: [
        {
          countryCode: 'KR',
          role: 'disclosure',
          status: 'connected',
          checkedAt: iso(now),
        },
      ],
      schedules: [],
    },
  };
  const enriched = enrichIntradayEvents(
    { symbol: '005930.KS', currency: 'KRW' },
    context,
    null,
    now,
  );
  assert.equal(enriched.eventRisk.status, 'blocked');
  assert(
    intradayEventBlockers(enriched, now).includes('halt_or_confirmed_event'),
  );
  assert(
    intradayEventBlockers({}, now, true).includes(
      'event_context_unavailable_or_restricted',
    ),
  );
});
void test('fresh clear intraday decisions expire and upcoming announcement windows are checked again at execution', () => {
  const q = {
    eventRisk: { status: 'clear' },
    eventContextRequired: true,
    eventContextKnownAt: iso(now),
    eventIntelligence: {
      entryAllowed: true,
      assessedAt: iso(now),
      upcoming: [{ windowStart: iso(now + 1000), windowEnd: iso(now + 60000) }],
    },
  };
  assert.deepEqual(intradayEventBlockers(q, now), []);
  assert(intradayEventBlockers(q, now + 1000).length);
  assert(
    intradayEventBlockers(
      { ...q, eventIntelligence: { ...q.eventIntelligence, upcoming: [] } },
      now + 60001,
    ).length,
  );
});
function studyTrade() {
  return {
    configurationKey: 'frozen',
    policyVersion: 'v2',
    horizon: 'swing',
    symbol: '005930.KS',
    sessionDate: '2026-11-05',
    signalAt: iso(now),
    expiresAt: iso(now + 300000),
    exitPolicy: { maxHoldingDays: 30 },
    plan: {
      entryPrice: 100,
      stopPrice: 90,
      targetPrice: 120,
      cost: { feeBps: 5, sellTaxBps: 20, slippageBps: 10 },
    },
  };
}
void test('paired forward observations freeze the financial decision, require a later entry, and use the same stop-first outcome', () => {
  const run = {};
  capturePositionStudy(run, studyTrade(), { eligible: { swing: false } }, now);
  capturePositionStudy(run, studyTrade(), { eligible: { swing: true } }, now);
  assert.equal(run.studies.length, 1);
  const q = {
    symbol: '005930.KS',
    provider: 'KIS Open API paper REST',
    synthetic: false,
    state: 'ready',
    price: 99,
    at: iso(now + 120000),
    intraday: {
      oneMinute: [
        { at: iso(now + 60000), open: 99, high: 101, low: 98, close: 99 },
      ],
    },
  };
  advancePositionStudies(run, [q], now + 120000);
  const o = run.studies[0];
  assert.equal(o.status, 'open');
  assert.equal(o.enhancedAccepted, false);
  q.at = iso(now + 180000);
  q.intraday.oneMinute.push({
    at: iso(now + 120000),
    open: 99,
    high: 130,
    low: 80,
    close: 99,
  });
  advancePositionStudies(run, [q], now + 180000);
  assert.equal(o.status, 'closed');
  assert.equal(o.exitKind, 'stop');
  assert(o.netR < 0);
  const view = summarizeHorizonReview(
    { book: { orders: [], executions: [] }, studies: run.studies },
    now + 180000,
  );
  assert.equal(view.pairedForward[0].earnings.sumNetR, 0);
  assert(view.pairedForward[0].baseline.sumNetR < 0);
  assert.equal(view.promotion.automatic, false);
});
void test('forward gaps are not wins, and intraday decisions after close do not inflate the weekly opportunity funnel', () => {
  const run = {};
  capturePositionStudy(run, studyTrade(), null, now);
  const o = run.studies[0];
  o.status = 'open';
  o.filledAt = iso(now);
  o.plan = o.signalPlan;
  advancePositionStudies(
    run,
    [
      {
        symbol: o.symbol,
        provider: 'KIS Open API paper REST',
        synthetic: false,
        state: 'ready',
        price: 100,
        at: iso(now + 180000),
        intraday: {
          oneMinute: [
            {
              at: iso(now + 120000),
              open: 100,
              high: 130,
              low: 99,
              close: 120,
            },
          ],
        },
      },
    ],
    now + 180000,
  );
  assert.equal(o.status, 'data_gap');
  const view = summarizeHorizonReview(
    {
      book: { orders: [], executions: [] },
      decisions: [
        {
          at: iso(now),
          sessionOpen: false,
          reasons: ['시세'],
          horizon: 'swing',
          policyVersion: 'v2',
        },
      ],
    },
    now,
  );
  assert.equal(view.positionFunnel.length, 0);
  assert.equal(view.promotion.automatic, false);
});
void test('weekly actual results stay separated by policy and subtract frozen assumed costs without claiming verified net profit', () => {
  const book = {
    orders: [
      { clientOrderId: 'b', sourceTradeId: 't', leg: 'entry' },
      { clientOrderId: 's', sourceTradeId: 't', leg: 'exit' },
    ],
    executions: [
      { clientOrderId: 'b', quantity: 1, price: 10000, at: iso(now - 60000) },
      { clientOrderId: 's', quantity: 1, price: 10010, at: iso(now) },
    ],
  };
  const r = summarizeHorizonReview(
    {
      book,
      trades: [
        {
          id: 't',
          currency: 'KRW',
          status: 'closed',
          policyVersion: 'old',
          configurationKey: 'old',
          plan: { cost: { feeBps: 5, sellTaxBps: 20 } },
        },
      ],
    },
    now,
  );
  const g = r.actualBrokerGroups.find((g) => g.policyVersion === 'old');
  assert.equal(g.grossPnl, 10);
  assert(g.estimatedNetPnl < 0);
  assert.equal(g.actualNetPnl, null);
  assert.equal(g.netProfitVerified, false);
});

void test('weekly review includes the active policy with zero trades even when an older policy has fills', () => {
  const book = {
    orders: [],
    executions: [],
    intraday: { policyVersion: 'active-v5', configurationKey: 'current' },
    positionStrategies: {
      policyVersion: 'active-v2',
      configurationKey: 'positions',
      sleeves: {
        swing: { strategyId: 'position-swing' },
        longterm: { strategyId: 'position-longterm' },
      },
    },
  };
  const r = summarizeHorizonReview(
    {
      book,
      trades: [
        {
          id: 'old',
          currency: 'KRW',
          policyVersion: 'old-v4',
          configurationKey: 'old',
          strategyId: 'intraday-orb',
          status: 'expired',
        },
      ],
    },
    now,
  );
  const current = r.actualBrokerGroups.filter(
    (g) => g.policyVersion === 'active-v5',
  );
  assert.equal(current.length, 3);
  assert(
    current.every((g) => g.candidates === 0 && g.estimatedNetWinRate === null),
  );
  assert.equal(
    r.actualBrokerGroups.find((g) => g.policyVersion === 'old-v4').candidates,
    1,
  );
  assert.equal(
    r.actualBrokerGroups.filter((g) => g.policyVersion === 'active-v2').length,
    2,
  );
  assert(current.every((g) => g.actualNetPnl === null && !g.netProfitVerified));
});

void test('weekly funnel excludes legacy weekend clock decisions without modifying the stored evidence', () => {
  const saturday = Date.parse('2026-11-07T01:00:00Z');
  const record = {
    at: iso(saturday),
    sessionOpen: true,
    horizon: 'swing',
    policyVersion: 'v2',
    reasons: ['스윙 추세 조건'],
    day: '2026-11-07',
    symbol: '005930.KS',
  };
  const r = summarizeHorizonReview(
    { book: { orders: [], executions: [] }, decisions: [record] },
    saturday,
  );
  assert.equal(r.positionFunnel.length, 0);
  assert.equal(record.sessionOpen, true);
});

void test(
  'PostgreSQL collects the operational watch, preserves first receipt and revisions, archives decision transitions and survives restart',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeSchema } = await import('../src/db.mjs');
    const schema = `financial_test_${randomUUID().replaceAll('-', '')}`,
      admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    let pool;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      await initializeSchema(pool);
      const { registerSources } = await import('../src/collector.mjs');
      const { sourceRegistry } = await import('../src/sources.mjs');
      await registerSources(pool, sourceRegistry({ DART_API_KEY: 'fixture' }));
      await pool.query(
        "INSERT INTO paper_trading_sessions(id,payload) VALUES('market-v1',$1::jsonb)",
        [
          JSON.stringify({
            brokerPaper: { orders: [], executions: [] },
            instruments: [
              { symbol: identity.symbol, brokerPositionCandidate: true },
            ],
          }),
        ],
      );
      await pool.query(
        "INSERT INTO dart_disclosures(rcept_no,rcept_dt,corp_code,corp_name,corp_cls,stock_code,report_nm) VALUES($1,'2026-08-14',$2,'fixture','Y','005930','반기보고서')",
        [identity.filingId, identity.companyCode],
      );
      const f = fixture();
      await pool.query(
        "INSERT INTO market_financial_coverage(symbol,status,reason,checked_at) VALUES($1,'unavailable','financial_company_code_missing',$2)",
        [identity.symbol, new Date(now)],
      );
      const calls = [];
      await collectDartFinancials(
        {
          pool,
          fetchPage: async (url) => {
            const u = new URL(url);
            calls.push(u.pathname);
            return {
              body: JSON.stringify(
                u.pathname.endsWith('/list.json')
                  ? {
                      status: '000',
                      list: [
                        {
                          report_nm: '반기보고서 (2026.06)',
                          rcept_no: identity.filingId,
                        },
                      ],
                    }
                  : u.pathname.endsWith('fnlttSinglAcnt.json')
                    ? f.major
                    : f.full,
              ),
            };
          },
        },
        { apiKey: 'fixture', now: () => now },
      );
      assert.equal(calls.length, 3);
      const first = (
        await readFinancialReports(pool, [identity.symbol], now)
      ).get(identity.symbol);
      assert.equal(first.operatingCashFlow, 250);
      assert.equal(
        (await readFinancialReports(pool, [identity.symbol], now - 1)).size,
        0,
      );
      const same = await saveFinancialReport(
        pool,
        parseDartFinancials(f.major, f.full, identity),
        now + 1000,
      );
      assert.equal(new Date(same.known_at).toISOString(), iso(now));
      const d = {
        id: 'd',
        horizon: 'swing',
        policyVersion: 'v2',
        day: '2026-11-05',
        symbol: identity.symbol,
        sessionOpen: true,
        stage: 'blocked',
        reasons: ['실적 성장'],
        at: iso(now),
      };
      await archivePositionEvidence(pool, {
        brokerPaper: {
          positionStrategies: { sleeves: { swing: { decisionEvents: [d] } } },
        },
      });
      await archivePositionEvidence(pool, {
        brokerPaper: {
          positionStrategies: { sleeves: { swing: { decisionEvents: [d] } } },
        },
      });
      await pool.end();
      pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int n FROM broker_position_decisions',
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (await readMultiHorizonReview(pool, now)).positionFunnel[0].transitions,
        1,
      );
      f.major.list[0].thstrm_add_amount = '1300';
      await saveFinancialReport(
        pool,
        parseDartFinancials(f.major, f.full, identity),
        now + 2000,
      );
      assert.equal(
        (await readFinancialReports(pool, [identity.symbol], now + 3000)).get(
          identity.symbol,
        ).revenue.current,
        1300,
      );
    } finally {
      await pool?.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
