import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

test(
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
      for (const id of ['momentum', 'breakout', 'mean-reversion'])
        assert.deepEqual(migrated.comparisons[id], deployed.comparisons[id]);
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
