import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

void test(
  'public earnings snapshots persist first receipt, revisions and date withdrawal without becoming comparable facts',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeSchema } = await import('../src/db.mjs');
    const { registerSources } = await import('../src/collector.mjs');
    const { sourceRegistry } = await import('../src/sources.mjs');
    const {
      saveEarningsObservation,
      EARNINGS_PROVIDERS,
      collectDartEarningsCalendar,
    } = await import('../src/adapters/earnings-evidence.mjs');
    const { readEventInputs } =
      await import('../src/trading/event-intelligence-store.mjs');
    const schema = `earnings_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    let pool;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      await initializeSchema(pool);
      await registerSources(pool, sourceRegistry({ DART_API_KEY: 'fixture' }));
      const now = Date.now(),
        iso = (value) => new Date(value).toISOString();
      await pool.query(
        "UPDATE intelligence_sources SET last_success_at=$1 WHERE kind='earnings-data'",
        [new Date(now)],
      );
      const forecast = {
        sourceId: EARNINGS_PROVIDERS.usForecast,
        symbol: 'AAPL',
        kind: 'forecast',
        knownAt: iso(now),
        payload: {
          status: 'observed',
          provider: 'fixture',
          sourceUrl:
            'https://www.nasdaq.com/market-activity/stocks/aapl/earnings',
          publishedAt: null,
          asOf: null,
          forecasts: [
            {
              metric: 'eps',
              value: 1.98,
              periodEndMonth: '2026-09',
              comparisonEligible: false,
            },
          ],
        },
      };
      const receipts = await Promise.all(
        Array.from({ length: 3 }, () =>
          saveEarningsObservation(pool, forecast),
        ),
      );
      assert(
        receipts.every(
          (row) => row.id === receipts[0].id && row.knownAt === iso(now),
        ),
      );
      assert.equal(
        (await readEventInputs(pool, ['AAPL'], now - 1)).earnings.rows.length,
        0,
      );
      const schedule = {
        sourceId: EARNINGS_PROVIDERS.calendar,
        symbol: 'AAPL',
        kind: 'schedule',
        knownAt: iso(now),
        payload: {
          status: 'observed',
          title: 'AAPL estimated release',
          date: '2026-10-29',
          startsAt: iso(now + 30 * 60000),
          timeCertainty: 'provider-estimated',
          sourceUrl:
            'https://www.nasdaq.com/market-activity/stocks/aapl/earnings',
          forecasts: [],
        },
      };
      await saveEarningsObservation(pool, schedule);
      await saveEarningsObservation(pool, {
        ...schedule,
        knownAt: iso(now + 1000),
        payload: { ...schedule.payload, startsAt: iso(now + 60 * 60000) },
      });
      await pool.end();
      pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      const current = await readEventInputs(pool, ['AAPL'], now + 2000);
      assert.equal(current.facts.size, 0);
      assert.equal(current.schedules.length, 1);
      assert.equal(current.schedules[0].startsAt, iso(now + 60 * 60000));
      assert.equal(current.schedules[0].firstSeenAt, iso(now + 1000));
      assert.equal(
        current.earnings.providers.find(
          (p) => p.sourceId === EARNINGS_PROVIDERS.usForecast,
        ).status,
        'connected',
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) count FROM market_earnings_observations',
          )
        ).rows[0].count,
        '3',
      );
      await saveEarningsObservation(pool, {
        ...schedule,
        knownAt: iso(now + 3000),
        payload: { status: 'no-data', startsAt: null, forecasts: [] },
      });
      const withdrawn = await readEventInputs(pool, ['AAPL'], now + 4000);
      assert.equal(withdrawn.schedules.length, 0);
      assert.equal(
        withdrawn.earnings.coverage.find(
          (c) => c.sourceId === EARNINGS_PROVIDERS.calendar,
        ).status,
        'no-data',
      );
      const stale = await readEventInputs(pool, ['AAPL'], now + 3 * 21600000);
      assert.equal(
        stale.earnings.providers.find(
          (p) => p.sourceId === EARNINGS_PROVIDERS.usForecast,
        ).status,
        'partial',
      );
      await pool.query(
        "INSERT INTO paper_trading_sessions (id,payload) VALUES ('market-v1',$1::jsonb)",
        [
          JSON.stringify({
            instruments: [
              { symbol: '005930.KS', currency: 'KRW' },
              { symbol: '000660.KS', currency: 'KRW' },
            ],
          }),
        ],
      );
      await collectDartEarningsCalendar(
        {
          pool,
          fetchPage: async () => {
            throw new Error('No unprocessed IR documents should be fetched');
          },
        },
        { apiKey: 'fixture', now: () => now + 5000 },
      );
      const domestic = await readEventInputs(
        pool,
        ['005930.KS', '000660.KS'],
        now + 6000,
      );
      assert.equal(domestic.schedules.length, 0);
      assert.equal(
        domestic.earnings.coverage.filter(
          (row) =>
            row.sourceId === EARNINGS_PROVIDERS.krCalendar &&
            row.status === 'no-data',
        ).length,
        2,
      );
    } finally {
      await pool?.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

void test(
  'event evidence survives retries and restart; the production runner loads schedules, per-stock coverage and immutable facts',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeSchema } = await import('../src/db.mjs');
    const { registerSources } = await import('../src/collector.mjs');
    const { sourceRegistry } = await import('../src/sources.mjs');
    const { saveEventEvidence, readEventInputs } =
      await import('../src/trading/event-intelligence-store.mjs');
    const { initializeMarketTrading, createMarketRunner, readMarketTrading } =
      await import('../src/trading/market-store.mjs');
    const schema = `event_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    let pool;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      const makePool = () =>
        new pg.Pool({
          connectionString: process.env.DATABASE_URL,
          options: `-c search_path=${schema}`,
        });
      pool = makePool();
      await pool.query(
        'CREATE TABLE market_event_extractions (item_id TEXT PRIMARY KEY,status TEXT NOT NULL,document_hash TEXT,checked_at TIMESTAMPTZ NOT NULL)',
      );
      await pool.query(
        "INSERT INTO market_event_extractions VALUES ('legacy-cache','extracted',NULL,NOW())",
      );
      await initializeSchema(pool);
      await initializeSchema(pool);
      const migrated = (
        await pool.query(
          "SELECT status,parser_version,proposals FROM market_event_extractions WHERE item_id='legacy-cache'",
        )
      ).rows[0];
      assert.equal(migrated.status, 'extracted');
      assert.equal(migrated.parser_version, 'dart-facts-v1');
      assert.deepEqual(migrated.proposals, []);
      await registerSources(pool, sourceRegistry({}));
      await initializeMarketTrading(pool);
      const now = Date.now();
      const iso = (at) => new Date(at).toISOString();
      const input = {
        symbol: 'AAPL',
        eventId: 'forecast-q4',
        kind: 'facts',
        facts: [
          {
            metric: 'eps',
            value: 1.5,
            role: 'consensus',
            unit: 'USD/share',
            period: '2026-07-01/2026-09-30',
            scope: 'consolidated',
            publishedAt: iso(now - 3600_000),
            sourceUrl: 'https://example.com/consensus',
            evidence: 'EPS consensus: 1.5 USD/share',
            provider: 'fixture',
          },
        ],
      };
      const original = await saveEventEvidence(pool, input, now);
      const retries = await Promise.all(
        Array.from({ length: 5 }, () =>
          saveEventEvidence(pool, input, now + 1000),
        ),
      );
      assert.ok(retries.every((row) => row.knownAt === original.knownAt));
      const schedule = {
        symbol: 'AAPL',
        eventId: 'earnings-q4',
        kind: 'schedule',
        title: 'Apple earnings',
        startsAt: iso(now + 30 * 60_000),
        publishedAt: iso(now - 1000),
        timeCertainty: 'company-confirmed',
        sourceUrl: 'https://example.com/ir',
      };
      await saveEventEvidence(pool, schedule, now);
      await pool.query(
        "UPDATE intelligence_sources SET last_success_at=$1,consecutive_failures=0 WHERE source_id IN ('sec-filings','bea-economic-calendar','bls-release-calendar','fed-fomc-calendar')",
        [new Date(now)],
      );
      await pool.query(
        "INSERT INTO market_event_coverage VALUES ('AAPL','sec-filings','connected',$1)",
        [new Date(now)],
      );
      await pool.end();
      pool = makePool();
      const inputs = await readEventInputs(pool, ['AAPL'], now + 2000);
      assert.equal(inputs.facts.get('AAPL')[0].knownAt, original.knownAt);
      assert.equal(inputs.schedules.length, 1);
      const run = createMarketRunner(pool, {
        now: () => now + 2000,
        collect: async () => ({
          collectedAt: iso(now + 2000),
          benchmarks: [],
          instruments: [
            {
              symbol: 'AAPL',
              name: 'Apple',
              currency: 'USD',
              market: '미국',
              synthetic: false,
              state: 'ready',
              price: 100,
              tradable: true,
              availableQuantity: 100,
              at: iso(now + 1000),
              receivedAt: iso(now + 2000),
              maxAgeSeconds: 180,
              sessionDate: '2026-10-02',
              provider: 'fixture',
              bars: [],
              splits: [],
            },
          ],
        }),
      });
      await run();
      const view = await readMarketTrading(pool);
      assert.equal(view.instruments[0].eventIntelligence.status, 'hold');
      assert.equal(view.instruments[0].eventIntelligence.entryAllowed, false);
      assert.equal(view.instruments[0].eventRisk.status, 'clear');
      assert.equal(
        view.instruments[0].eventIntelligence.upcoming[0].title,
        'Apple earnings',
      );
      assert.equal(view.orderCount, 0);
      assert.equal(view.eventStudy.automaticPromotion, false);
      assert.equal(
        view.instruments[0].eventIntelligence.newsEvidence.policyVersion,
        'news-evidence-v1',
      );
      assert.equal(
        view.instruments[0].eventIntelligence.newsEvidence.automaticPromotion,
        false,
      );
      assert(
        view.instruments[0].eventIntelligence.newsEvidence.models.every(
          (model) => !model.researchEntryAllowed,
        ),
      );
      assert.equal(view.eventStudy.newsModels.models.length, 3);
      assert(
        view.eventStudy.newsModels.models.every(
          (model) => model.verdict === 'insufficient_evidence',
        ),
      );
    } finally {
      await pool?.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
