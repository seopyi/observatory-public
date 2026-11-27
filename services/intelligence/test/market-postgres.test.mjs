import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

async function withPayloadProjectionFixture(run) {
  const { default: pg } = await import('pg');
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const schema = `payload_projection_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    options: `-c search_path=${schema}`,
  });
  try {
    const sql = await readFile(
      new URL('../schema.sql', import.meta.url),
      'utf8',
    );
    await pool.query(sql);
    await run(pool, sql);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
}

void test(
  'PostgreSQL trims only identical archived comparison copies and preserves dashboard rows, counts and unarchived evidence on restart',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    await withPayloadProjectionFixture(async (pool) => {
      const { initializeMarketTrading } =
        await import('../src/trading/market-store.mjs');
      const { withTransaction } = await import('../src/db.mjs');
      const { compactArchivedComparisonHistory } =
        await import('../src/trading/comparison-history-store.mjs');
      await initializeMarketTrading(pool);
      const read = async () =>
        (
          await pool.query(
            "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0].payload;
      const state = await read();
      const child = state.comparisons['observation-baseline'];
      const rows = (field) =>
        Array.from({ length: 30 }, (_, i) => ({
          id: `test-${field}-${i}`,
          evidence: { original: 'x'.repeat(4096), sequence: i },
        }));
      child.orders = rows('order');
      child.orderCount = 61;
      child.events = rows('event');
      state.orders = rows('root');
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
        [JSON.stringify(state)],
      );
      for (const [field, table] of [
        ['orders', 'paper_trading_orders'],
        ['events', 'paper_trading_events'],
      ]) {
        const data = child[field].map((r, i) =>
          field === 'events' && i === 23
            ? { ...r, evidence: { modified: true } }
            : r,
        );
        await pool.query(
          `INSERT INTO ${table}(id,session_id,payload) SELECT entry->>'id','market-v1',entry FROM jsonb_array_elements($1::jsonb) entry`,
          [JSON.stringify(data)],
        );
      }
      await initializeMarketTrading(pool);
      const after = await read();
      const compact = after.comparisons['observation-baseline'];
      assert.deepEqual(compact.orders, child.orders.slice(0, 12));
      assert.equal(compact.orderCount, 61);
      assert.deepEqual(
        compact.events,
        child.events,
        'a mismatched archive keeps every embedded event',
      );
      assert.deepEqual(after.orders, state.orders);
      assert.deepEqual(
        (
          await pool.query(
            "SELECT payload FROM paper_trading_orders ORDER BY (payload#>>'{evidence,sequence}')::int",
          )
        ).rows.map((r) => r.payload),
        child.orders,
      );
      await pool.query(
        "DELETE FROM paper_trading_events WHERE id='test-event-23'",
      );
      assert.equal(
        await withTransaction(pool, (client) =>
          compactArchivedComparisonHistory(client, after),
        ),
        false,
        'a missing archive retains the evidence',
      );
      await initializeMarketTrading(pool);
      assert.deepEqual(
        await read(),
        after,
        'already compacted histories are restart-safe',
      );
    });
  },
);

void test(
  'PostgreSQL payload projection backfill preserves hot broker state and stale older-writer caches fall back safely',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    await withPayloadProjectionFixture(async (pool, sql) => {
      let payload = {
        id: 'market-v1',
        brokerPaper: {
          marker: 'embedded',
          orders: ['preserve-order'],
          liveExecution: false,
        },
        hybridExperiment: { marker: 'embedded' },
        instruments: [],
        benchmarks: [],
      };
      await pool.query(
        'INSERT INTO paper_trading_sessions(id,payload) VALUES($1,$2::jsonb)',
        ['market-v1', JSON.stringify(payload)],
      );
      await pool.query(
        'UPDATE paper_trading_sessions SET broker_payload=\'{"marker":"hot","orders":["preserve-order"],"liveExecution":false}\'::jsonb,broker_context=jsonb_set(broker_context,\'{hybridExperiment}\',\'{"marker":"hot"}\'::jsonb),broker_revision=broker_revision+1,market_payload_projection=NULL WHERE id=\'market-v1\'',
      );
      const read = async () =>
        (
          await pool.query(
            "SELECT payload,broker_payload,broker_context,market_revision,broker_revision,updated_at FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0];
      const before = await read();
      await pool.query(sql);
      assert.deepEqual(
        await read(),
        before,
        'metadata migration cannot rewrite the ledger, revisions, budget or receipt times',
      );
      const projected = (
        await pool.query(
          "SELECT market_payload_projection AS p FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].p;
      assert.equal(
        projected.brokerPaper.marker,
        'embedded',
        'the cache represents the embedded snapshot, not the authoritative hot book',
      );
      assert.equal(projected.revision, Number(before.market_revision));
      await pool.query(sql);
      assert.deepEqual(await read(), before, 'migration is idempotent');
      const currentDefinition = (
        await pool.query(
          "SELECT pg_get_functiondef('sync_paper_trading_payload()'::regprocedure) AS definition",
        )
      ).rows[0].definition;
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
        [JSON.stringify({ ...payload, tick: 1 })],
      );
      assert.equal((await read()).broker_payload.marker, 'hot');
      assert.equal(
        (await read()).broker_context.hybridExperiment.marker,
        'hot',
      );

      await pool.query(
        await readFile(
          new URL('./fixtures/market-payload-trigger-v1.sql', import.meta.url),
          'utf8',
        ),
      );
      payload = {
        ...payload,
        tick: 2,
        brokerPaper: { marker: 'legacy' },
        hybridExperiment: { marker: 'legacy' },
      };
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
        [JSON.stringify(payload)],
      );
      await pool.query(
        'UPDATE paper_trading_sessions SET broker_payload=\'{"marker":"new-hot"}\'::jsonb,broker_context=jsonb_set(broker_context,\'{hybridExperiment}\',\'{"marker":"new-hot"}\'::jsonb),broker_revision=broker_revision+1 WHERE id=\'market-v1\'',
      );
      await pool.query(currentDefinition);
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
        [JSON.stringify({ ...payload, tick: 3 })],
      );
      const restored = await read();
      assert.equal(restored.broker_payload.marker, 'new-hot');
      assert.equal(restored.broker_context.hybridExperiment.marker, 'new-hot');
      const cache = (
        await pool.query(
          "SELECT market_payload_projection AS p FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].p;
      assert.equal(cache.revision, Number(restored.market_revision));
      assert.equal(cache.brokerPaper.marker, 'legacy');
    });
  },
);

void test(
  'PostgreSQL payload projection retains legacy distinctions between missing keys and explicit JSON null',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    await withPayloadProjectionFixture(async (pool) => {
      const current = (
        await pool.query(
          "SELECT pg_get_functiondef('sync_paper_trading_payload()'::regprocedure) AS definition",
        )
      ).rows[0].definition;
      const legacy = await readFile(
        new URL('./fixtures/market-payload-trigger-v1.sql', import.meta.url),
        'utf8',
      );
      const values = [undefined, null, { marker: 'value' }];
      for (const from of values)
        for (const to of values) {
          const apply = async (definition) => {
            await pool.query(definition);
            await pool.query(
              "DELETE FROM paper_trading_sessions WHERE id='market-v1'",
            );
            const root = { id: 'market-v1', instruments: [], benchmarks: [] };
            await pool.query(
              'INSERT INTO paper_trading_sessions(id,payload) VALUES($1,$2::jsonb)',
              [
                'market-v1',
                JSON.stringify({
                  ...root,
                  brokerPaper: from,
                  hybridExperiment: from,
                }),
              ],
            );
            await pool.query(
              "UPDATE paper_trading_sessions SET broker_payload='{\"hot\":true}'::jsonb,broker_context=jsonb_set(broker_context,'{hybridExperiment}','{\"hot\":true}'::jsonb) WHERE id='market-v1'",
            );
            await pool.query(
              "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
              [
                JSON.stringify({
                  ...root,
                  brokerPaper: to,
                  hybridExperiment: to,
                }),
              ],
            );
            return (
              await pool.query(
                "SELECT payload,broker_payload,broker_context,market_revision,broker_revision FROM paper_trading_sessions WHERE id='market-v1'",
              )
            ).rows[0];
          };
          assert.deepEqual(await apply(current), await apply(legacy));
        }
    });
  },
);

void test(
  'PostgreSQL payload projection avoids repeatedly expanding the old toasted research document',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const bulkBytes = 4 * 1024 * 1024;
    const payload = {
      id: 'market-v1',
      brokerPaper: { marker: 'embedded' },
      hybridExperiment: { marker: 'embedded' },
      instruments: [],
      benchmarks: [],
      bulk: 'x'.repeat(bulkBytes),
    };
    const measure = async (legacy) => {
      let peak;
      await withPayloadProjectionFixture(async (pool) => {
        if (legacy)
          await pool.query(
            await readFile(
              new URL(
                './fixtures/market-payload-trigger-v1.sql',
                import.meta.url,
              ),
              'utf8',
            ),
          );
        await pool.query(`CREATE TABLE memory_samples(bytes bigint);
        CREATE FUNCTION payload_memory_probe(value jsonb) RETURNS jsonb AS $$
        BEGIN
          INSERT INTO memory_samples SELECT SUM(total_bytes) FROM pg_backend_memory_contexts;
          RETURN value;
        END; $$ LANGUAGE plpgsql`);
        const original = (
          await pool.query(
            "SELECT pg_get_functiondef('sync_paper_trading_payload()'::regprocedure) AS definition",
          )
        ).rows[0].definition;
        const instrumented = original
          .replaceAll(
            "OLD.payload->'brokerPaper'",
            "payload_memory_probe(OLD.payload->'brokerPaper')",
          )
          .replaceAll(
            "OLD.payload->'hybridExperiment'",
            "payload_memory_probe(OLD.payload->'hybridExperiment')",
          )
          .replaceAll(
            "old_projection->'brokerPaper'",
            "payload_memory_probe(old_projection->'brokerPaper')",
          )
          .replaceAll(
            "old_projection->'hybridExperiment'",
            "payload_memory_probe(old_projection->'hybridExperiment')",
          );
        await pool.query(instrumented);
        await pool.query(
          'INSERT INTO paper_trading_sessions(id,payload) VALUES($1,$2::jsonb)',
          ['market-v1', JSON.stringify(payload)],
        );
        await pool.query(
          'UPDATE paper_trading_sessions SET broker_payload=\'{"marker":"current"}\'::jsonb,broker_context=jsonb_set(broker_context,\'{hybridExperiment}\',\'{"marker":"current"}\'::jsonb) WHERE id=\'market-v1\'',
        );
        await pool.query('TRUNCATE memory_samples');
        await pool.query(
          "UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id='market-v1'",
          [JSON.stringify({ ...payload, marketTick: 1 })],
        );
        peak = Number(
          (await pool.query('SELECT MAX(bytes) AS peak FROM memory_samples'))
            .rows[0].peak,
        );
        assert.ok(peak > 0);
        const row = (
          await pool.query(
            "SELECT broker_payload,broker_context FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0];
        assert.deepEqual(row.broker_payload, { marker: 'current' });
        assert.deepEqual(row.broker_context.hybridExperiment, {
          marker: 'current',
        });
      });
      return peak;
    };
    const legacyPeak = await measure(true),
      cachedPeak = await measure(false);
    process.stdout.write(
      `[payload-projection] fixture=${bulkBytes} legacy=${legacyPeak} projected=${cachedPeak} bytes\n`,
    );
    assert.ok(
      legacyPeak - cachedPeak >= bulkBytes / 2,
      'avoiding old-document decompression must measurably reduce live PostgreSQL memory',
    );
  },
);

void test(
  'PostgreSQL collection reads retain monitored and comparison holdings without transferring research history',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { earningsSymbols } =
      await import('../src/adapters/earnings-evidence.mjs');
    const { collectSecFilings } =
      await import('../src/adapters/sec-filings.mjs');
    const { collectSource, registerSources } =
      await import('../src/collector.mjs');
    const { sourceRegistry } = await import('../src/sources.mjs');
    const { refreshDartEventFacts } =
      await import('../src/adapters/dart-event-facts.mjs');
    await withPayloadProjectionFixture(async (pool) => {
      const payload = {
        id: 'market-v1',
        instruments: [
          { symbol: 'AAPL', currency: 'USD', history: 'x'.repeat(1024 * 1024) },
          { symbol: '005930.KS', currency: 'KRW', stockCode: '005930' },
        ],
        positions: [{ symbol: 'ROOT', currency: 'USD' }],
        pending: [{ symbol: 'PEND', currency: 'USD' }],
        comparisons: {
          legacy: {
            positions: [{ symbol: 'COMP', currency: 'USD' }],
            pending: [{ symbol: '067010.KQ', currency: 'KRW' }],
            history: 'y'.repeat(1024 * 1024),
          },
        },
        history: 'z'.repeat(2 * 1024 * 1024),
      };
      await pool.query(
        'INSERT INTO paper_trading_sessions(id,payload) VALUES($1,$2::jsonb)',
        ['market-v1', JSON.stringify(payload)],
      );
      const measured = {
        query: async (...args) => {
          const result = await pool.query(...args);
          assert.ok(
            Buffer.byteLength(JSON.stringify(result.rows)) < 64 * 1024,
            'symbol lookup must not transfer full research or instrument histories into the worker',
          );
          return result;
        },
      };
      assert.deepEqual(await earningsSymbols(measured, 'USD'), [
        'AAPL',
        'ROOT',
        'PEND',
        'COMP',
      ]);
      assert.deepEqual(await earningsSymbols(measured, 'KRW'), [
        '005930.KS',
        '067010.KQ',
      ]);
      assert.deepEqual(
        await refreshDartEventFacts(measured, {}, { apiKey: 'fixture' }),
        { checked: 0, extracted: 0 },
      );
      const now = new Date().toISOString();
      await pool.query(
        "INSERT INTO intraday_runtime(id,payload) VALUES ('global',$1::jsonb)",
        [
          JSON.stringify({
            watch: [{ symbol: 'LIVE', currency: 'USD' }],
            candidates: [{ symbol: 'CAND', currency: 'USD' }],
            universeCheckedAt: now,
          }),
        ],
      );
      const fetched = [];
      const source = {
        ...sourceRegistry().find((s) => s.id === 'sec-filings'),
        collect: (context) =>
          collectSecFilings({
            ...context,
            pool: measured,
            fetchPage: async (url) => {
              fetched.push(url);
              const cik = Number(url.match(/CIK(\d+)/)?.[1]);
              if (cik === 6)
                throw new Error('candidate disclosure unavailable');
              return {
                body: url.endsWith('company_tickers.json')
                  ? JSON.stringify(
                      ['ROOT', 'PEND', 'COMP', 'AAPL', 'LIVE', 'CAND'].map(
                        (ticker, index) => ({
                          ticker,
                          cik_str: index + 1,
                        }),
                      ),
                    )
                  : JSON.stringify({
                      cik,
                      filings: { recent: { accessionNumber: [] } },
                    }),
              };
            },
          }),
      };
      await registerSources(pool, [source]);
      const result = await collectSource(pool, source, {});
      assert.equal(result.outcome, 'success');
      assert.deepEqual(
        fetched
          .filter((url) => url.includes('/submissions/'))
          .map((url) => url.match(/CIK(\d+)/)[1]),
        [
          '0000000001',
          '0000000002',
          '0000000003',
          '0000000004',
          '0000000005',
          '0000000006',
        ],
      );
      const { rows: coverage } = await pool.query(
        "SELECT symbol,status FROM market_event_coverage WHERE symbol IN ('LIVE','CAND') ORDER BY symbol",
      );
      assert.deepEqual(coverage, [
        { symbol: 'CAND', status: 'unavailable' },
        { symbol: 'LIVE', status: 'connected' },
      ]);
      const after = (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].payload;
      assert.deepEqual(
        after,
        payload,
        'collection cannot rewrite any research or account evidence',
      );
    });
  },
);

void test(
  'PostgreSQL market paper: isolated account, concurrent frames, rollback, durable evidence and restart',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeTrading, tradingCommand } =
      await import('../src/trading/store.mjs');
    const {
      initializeMarketTrading,
      commandMarketTrading,
      commitMarketFrame,
      readMarketTrading,
    } = await import('../src/trading/market-store.mjs');
    const {
      createMarketState,
      upgradeEvidenceState,
      marketCommand,
      updateMarketState,
    } = await import('../src/trading/market-engine.mjs');
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, 'DATABASE_URL is required');
    const schema = `market_test_${randomUUID().replaceAll('-', '')}`;
    assert.match(schema, /^market_test_[a-f0-9]+$/);
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const makePool = () =>
      new pg.Pool({
        connectionString: databaseUrl,
        max: 10,
        options: `-c search_path=${schema}`,
      });
    let pool = makePool();
    const at = Date.parse('2026-09-11T15:00:00Z');
    const iso = (time) => new Date(time).toISOString();
    const frame = (time) => ({
      collectedAt: iso(time),
      benchmarks: [
        {
          symbol: '^GSPC',
          name: 'S&P 500',
          synthetic: false,
          state: 'ready',
          price: 105,
          at: iso(time - 1000),
          receivedAt: iso(time),
          maxAgeSeconds: 180,
          sessionEnd: '2026-09-11T20:00:00Z',
          features: {
            asOf: '2026-09-10',
            sma20: 100,
            sma60: 95,
            return20: 2,
            dayChangePct: 1,
            realizedVol20: 15,
          },
        },
      ],
      instruments: [
        {
          symbol: 'AAPL',
          name: 'Apple',
          market: '미국',
          currency: 'USD',
          benchmark: '^GSPC',
          sector: '정보기술',
          entryUniverseAllowed: true,
          features: {
            asOf: '2026-09-10',
            atr14: 2,
            sma20: 100,
            sma60: 95,
            return20: 5,
            return60: 10,
            averageTradingValue20: 1e8,
            extensionAtr: 2.5,
            high20: 106,
          },
          synthetic: false,
          price: 105,
          state: 'ready',
          tradable: true,
          availableQuantity: 1000,
          at: iso(time - 1000),
          receivedAt: iso(time),
          maxAgeSeconds: 180,
          sessionDate: '2026-09-11',
          sessionStart: '2026-09-11T13:30:00Z',
          sessionEnd: '2026-09-11T20:00:00Z',
          provider: 'integration-test-fixture',
          sourceUrl: 'https://example.com/quote/AAPL',
          splits: [],
          bars: [],
          indicators: {
            sma20: 100,
            sma60: 95,
            priorSma20: 99,
            volumeRatio: 1.2,
            asOf: '2026-09-10',
            priceAboveSmaPct: 5,
          },
        },
      ],
    });
    const read = async (id = 'market-v1') =>
      (
        await pool.query(
          'SELECT payload FROM paper_trading_sessions WHERE id=$1',
          [id],
        )
      ).rows[0].payload;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeTrading(pool);
      await tradingCommand(
        pool,
        { action: 'step', requestId: randomUUID() },
        at,
      );
      await tradingCommand(
        pool,
        { action: 'step', requestId: randomUUID() },
        at + 5000,
      );
      await tradingCommand(
        pool,
        { action: 'start', requestId: randomUUID() },
        at + 10000,
      );
      const archive = await read('default');
      assert.equal(archive.orderCount, 1);
      await initializeMarketTrading(pool);
      assert.deepEqual((await read('default')).accounts, archive.accounts);
      assert.deepEqual((await read('default')).orders, archive.orders);
      assert.equal((await read('default')).status, 'paused');
      assert.equal((await read()).accounts.USD.cash, 10000);

      const start = { action: 'start', requestId: randomUUID() };
      await Promise.all(
        Array.from({ length: 20 }, () => commandMarketTrading(pool, start, at)),
      );
      assert.equal(
        (await read()).journal.filter((entry) =>
          entry.message.includes('자동 모의매매 시작'),
        ).length,
        1,
      );
      await assert.rejects(
        commandMarketTrading(pool, { ...start, action: 'stop' }, at),
        /다른 명령/,
      );
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commitMarketFrame(pool, frame(at), at),
        ),
      );
      const queued = await read();
      assert.equal(queued.tick, 1);
      assert.equal(queued.pending.length, 1);
      assert.equal(queued.orderCount, 0);

      // A failed ledger insert must also roll back cash, holdings and the data receipt.
      await pool.query(
        "ALTER TABLE paper_trading_orders ADD CONSTRAINT injected_market_failure CHECK (session_id <> 'market-v1')",
      );
      await assert.rejects(
        commitMarketFrame(pool, frame(at + 60000), at + 60000),
      );
      assert.deepEqual(await read(), queued);
      await pool.query(
        'ALTER TABLE paper_trading_orders DROP CONSTRAINT injected_market_failure',
      );
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commitMarketFrame(pool, frame(at + 60000), at + 60000),
        ),
      );
      const bought = await read();
      assert.equal(bought.tick, 2);
      assert.equal(bought.orderCount, 1);
      assert.equal(bought.positions.length, 1);
      assert.ok(bought.accounts.USD.cash >= 0);
      const ledger = (
        await pool.query(
          "SELECT payload FROM paper_trading_orders WHERE id='market-v1-order-1'",
        )
      ).rows;
      assert.equal(ledger.length, 1);
      assert.equal(bought.comparisons.momentum.orderCount, 1);
      assert.equal(bought.comparisons.breakout.orderCount, 0);
      assert.equal(bought.comparisons['observation-baseline'].orderCount, 1);
      assert.equal(bought.comparisons['swing-position'].orderCount, 1);
      assert.equal(
        (
          await pool.query(
            "SELECT * FROM paper_trading_orders WHERE id LIKE 'market-v1-compare-%'",
          )
        ).rows.length,
        3,
      );
      assert.equal(ledger[0].payload.synthetic, false);
      assert.equal(
        ledger[0].payload.evidence.source,
        'integration-test-fixture',
      );
      assert.ok(
        Date.parse(ledger[0].payload.quote.at) >
          Date.parse(ledger[0].payload.evidence.decisionAt),
      );

      await pool.end();
      pool = makePool();
      await initializeMarketTrading(pool);
      await commandMarketTrading(pool, start, at + 120000);
      await commitMarketFrame(pool, frame(at + 60000), at + 120000);
      assert.deepEqual(await read(), bought);
      assert.deepEqual((await read('default')).orders, archive.orders);

      // Reproduce an existing 14-fill / two-position observation account before
      // the horizon migration. All mutations remain in this disposable schema.
      let deployed = marketCommand(
        upgradeEvidenceState(createMarketState(at), at),
        { action: 'start' },
        at,
      );
      delete deployed.comparisons['swing-position'];
      for (let cycle = 0; cycle < 4; cycle += 1) {
        for (const minute of cycle < 3 ? [0, 1, 31, 32] : [0, 1]) {
          const time = at + (cycle * 33 + minute) * 60_000;
          const currentFrame = frame(time);
          currentFrame.benchmarks[0].features.return20 = -1;
          currentFrame.instruments = ['A', 'B'].map((suffix) => ({
            ...currentFrame.instruments[0],
            symbol: `OBS-${cycle}-${suffix}`,
          }));
          deployed = updateMarketState(deployed, currentFrame, time);
        }
      }
      deployed = JSON.parse(JSON.stringify(deployed));
      const observation = deployed.comparisons['observation-baseline'];
      delete observation.portfolioId;
      delete observation.horizon;
      deployed.strategies = deployed.strategies.filter(
        (item) => item.id !== 'swing-position',
      );
      assert.equal(observation.orderCount, 14);
      assert.equal(observation.positions.length, 2);
      await pool.query('DELETE FROM paper_trading_orders WHERE session_id=$1', [
        'market-v1',
      ]);
      await pool.query('DELETE FROM paper_trading_events WHERE session_id=$1', [
        'market-v1',
      ]);
      for (const account of [
        deployed,
        ...Object.values(deployed.comparisons),
      ]) {
        for (const order of account.orders)
          await pool.query(
            'INSERT INTO paper_trading_orders (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
            [order.id, 'market-v1', JSON.stringify(order)],
          );
        for (const event of account.events)
          await pool.query(
            'INSERT INTO paper_trading_events (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
            [event.id, 'market-v1', JSON.stringify(event)],
          );
      }
      await pool.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id=$2',
        [JSON.stringify(deployed), 'market-v1'],
      );
      const durableOrders = (
        await pool.query(
          'SELECT id, payload FROM paper_trading_orders ORDER BY id',
        )
      ).rows;
      const durableEvents = (
        await pool.query(
          'SELECT id, payload FROM paper_trading_events ORDER BY id',
        )
      ).rows;
      await initializeMarketTrading(pool);
      const migrated = await read();
      assert.deepEqual(migrated.comparisons['observation-baseline'], {
        ...observation,
        orders: observation.orders.slice(0, 12),
        events: observation.events.slice(0, 12),
        portfolioId: 'short-term',
        horizon: 'intraday',
      });
      assert.equal(migrated.comparisons['swing-position'].orderCount, 0);
      assert.equal(
        migrated.comparisons['swing-position'].accounts.USD.cash,
        10000,
      );
      for (const key of [
        'accounts',
        'positions',
        'orders',
        'pending',
        'config',
      ])
        assert.deepEqual(migrated[key], deployed[key]);
      for (const id of ['momentum', 'breakout', 'mean-reversion']) {
        const old = deployed.comparisons[id];
        assert.deepEqual(migrated.comparisons[id], {
          ...old,
          orders: old.orders.slice(0, 12),
          events: old.events.slice(0, 12),
        });
      }
      assert.deepEqual(
        (
          await pool.query(
            'SELECT id, payload FROM paper_trading_orders ORDER BY id',
          )
        ).rows,
        durableOrders,
      );
      assert.deepEqual(
        (
          await pool.query(
            'SELECT id, payload FROM paper_trading_events ORDER BY id',
          )
        ).rows,
        durableEvents,
      );

      await pool.end();
      pool = makePool();
      await initializeMarketTrading(pool);
      assert.deepEqual(
        await read(),
        migrated,
        'a restart never repeats migration or replaces balances',
      );
      const view = await readMarketTrading(pool);
      const shortTerm = view.strategyComparisons.find(
        (item) => item.id === 'observation-baseline',
      );
      const longTerm = view.strategyComparisons.find(
        (item) => item.id === 'swing-position',
      );
      assert.equal(shortTerm.orderCount, 14);
      assert.equal(shortTerm.positionsDetail.length, 2);
      assert.equal(shortTerm.portfolioId, 'short-term');
      assert.equal(longTerm.portfolioId, 'long-term');
      assert.equal(
        longTerm.accounts.find((item) => item.currency === 'USD').equity,
        10000,
      );
      assert.equal(view.comparisons, undefined);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
