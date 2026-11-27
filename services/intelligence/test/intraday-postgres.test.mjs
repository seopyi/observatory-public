import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  initializeMarketTrading,
  commandBrokerPaper,
  readMarketTrading,
  commandMarketTrading,
} from '../src/trading/market-store.mjs';
import { commitIntradayFrame } from '../src/trading/intraday-store.mjs';
import { withTransaction } from '../src/db.mjs';
import {
  readBrokerState,
  persistBrokerState,
} from '../src/trading/broker-state-store.mjs';
import { syncBrokerIntraday } from '../src/trading/broker-intraday.mjs';
import { UNIVERSE_WORK_LOCK } from '../src/trading/universe-store.mjs';
import { BROKER_WORK_LOCK } from '../src/trading/broker-paper-orchestrator.mjs';
import { acquireClient, releaseClient } from '../src/db.mjs';
import { ensureBrokerPaperBook } from '../src/trading/broker-paper.mjs';

void test(
  'PostgreSQL paired observations: concurrent commits, durable rejection results, rollback, restart and preserved broker ledger',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `intraday_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    const now = Date.parse('2026-10-06T00:11:05Z'),
      iso = (at) => new Date(at).toISOString();
    const a = {
      symbol: '123456.KQ',
      name: 'fixture',
      currency: 'KRW',
      exchange: 'KRX',
      market: 'KR',
      price: 1000,
      tradingValue: 1e8,
      at: iso(now),
      provider: 'KIS paper WebSocket',
      bid: 999,
      ask: 1001,
      bidSize: 1,
      askSize: 1,
      bookAt: iso(now),
      bars: Array.from({ length: 6 }, (_, i) => ({
        at: iso(now - 65_000 - (5 - i) * 60_000),
        open: 994,
        high: i === 5 ? 1002 : 998,
        low: 985,
        close: i === 5 ? 1000 : 995,
        volume: i === 5 ? 200 : 100,
        exactVwap: 997,
      })),
    };
    const universe = { checkedAt: iso(now), rows: [a] };
    const read = async () =>
      (
        await pool.query(
          "SELECT payload || jsonb_build_object('brokerPaper',COALESCE(broker_payload,payload->'brokerPaper'),'intraday',COALESCE((SELECT payload FROM intraday_runtime WHERE id='global'),payload->'intraday')) AS payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].payload;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const before = await read();
      await commandBrokerPaper(
        pool,
        {
          action: 'broker_start_intraday',
          requestId: randomUUID(),
          actor: 'test',
          reason: 'isolated fixture',
        },
        now,
      );
      const revision = (
        await pool.query(
          "SELECT xmin::text AS revision FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].revision;
      await Promise.all(
        Array.from({ length: 3 }, () =>
          commitIntradayFrame(pool, [a], { universe, now }),
        ),
      );
      assert.equal(
        (await pool.query('SELECT count(*) FROM intraday_observations')).rows[0]
          .count,
        '2',
      );
      assert.equal((await read()).intraday.counts.signals, 2);
      assert.equal(
        (
          await pool.query(
            "SELECT xmin::text AS revision FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0].revision,
        revision,
        'observation ticks must not rewrite the large account row',
      );
      assert.equal(
        (await readMarketTrading(pool)).intradayExperiment.counts.signals,
        2,
      );
      assert.deepEqual(
        (await read()).brokerPaper.accountBaselines,
        before.brokerPaper?.accountBaselines ?? {},
      );
      const rows = (await read()).intraday.observations;
      assert.ok(
        rows.every(
          (r) =>
            r.outcomePolicy === 'completed-window-v2' &&
            r.comparisonVersion === 'intraday-admission-paired-v1' &&
            r.comparisonRegisteredAt === iso(now),
        ),
      );
      const target = rows[0].plan.targetPrice;
      const future = {
        at: '2026-10-06T00:12:00.000Z',
        open: 1001,
        high: target + 1,
        low: 1000,
        close: target,
        volume: 100,
      };
      await commitIntradayFrame(
        pool,
        [{ ...a, bars: [...a.bars, future], at: iso(now + 120_000) }],
        { universe, now: now + 120_000 },
      );
      const archived = (
        await pool.query(
          'SELECT payload FROM intraday_observations ORDER BY id',
        )
      ).rows.map((r) => r.payload);
      assert.ok(
        archived.every(
          (r) => r.outcome.status === 'closed' && r.outcome.netR > 0,
        ),
      );
      assert.ok(archived.some((r) => !r.accepted));
      assert.equal(
        (await readMarketTrading(pool)).intradayExperiment.counts.closed,
        2,
        'runtime-only changes invalidate the public cache',
      );
      const safe = await read();
      await pool.query(
        "ALTER TABLE intraday_market_bars ADD CONSTRAINT reject_new CHECK (bar_at < '2026-10-06T00:13:00Z') NOT VALID",
      );
      await assert.rejects(
        commitIntradayFrame(
          pool,
          [
            {
              ...a,
              bars: [...a.bars, { ...future, at: '2026-10-06T00:13:00.000Z' }],
              at: iso(now + 180_000),
            },
          ],
          { universe, now: now + 180_000 },
        ),
      );
      assert.deepEqual(
        await read(),
        safe,
        'failed bar archive must roll back the JSON and decision archive together',
      );
      await pool.query(
        'ALTER TABLE intraday_market_bars DROP CONSTRAINT reject_new',
      );
      const other = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      try {
        await initializeMarketTrading(other);
        await commitIntradayFrame(
          other,
          [{ ...a, bars: [...a.bars, future], at: iso(now + 120_000) }],
          { universe, now: now + 120_000 },
        );
        assert.equal(
          (await pool.query('SELECT count(*) FROM intraday_observations'))
            .rows[0].count,
          '2',
        );
        assert.deepEqual((await read()).brokerPaper, safe.brokerPaper);
      } finally {
        await other.end();
      }
      const expired = {
        id: 'expired-fixture',
        currency: 'KRW',
        symbol: '123456.KQ',
        status: 'expired',
        expiresAt: iso(now),
        expiredAt: iso(now),
        outcome: { status: 'expired', at: iso(now), actualBrokerFill: false },
      };
      await withTransaction(pool, async (c) => {
        const s = await readBrokerState(c, { lock: true });
        s.brokerPaper.intraday.trades = [expired];
        await persistBrokerState(c, s);
      });
      const revisionBeforeIdle = (
        await pool.query(
          "SELECT xmin::text AS revision FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].revision;
      for (let tick = 0; tick < 3; tick++)
        await withTransaction(pool, async (client) => {
          const state = await readBrokerState(client, { lock: true });
          syncBrokerIntraday(state, now + 300_000 + tick * 5000);
          assert.equal(await persistBrokerState(client, state), false);
        });
      assert.equal(
        (
          await pool.query(
            "SELECT xmin::text AS revision FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0].revision,
        revisionBeforeIdle,
        'expired candidates must not rewrite the account on every idle tick',
      );
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

void test(
  'PostgreSQL hot broker state preserves research payload, survives full commands/restart, and uses an independent work lock',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `broker_hot_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const before = (
        await pool.query(
          "SELECT market_revision,payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0];
      const initial = await readMarketTrading(pool);
      await withTransaction(pool, async (c) => {
        const s = await readBrokerState(c, { lock: true });
        ensureBrokerPaperBook(s);
        s.brokerPaper.readiness.accountReadReady = true;
        s.brokerPaper.readiness.checkedAt = new Date().toISOString();
        await persistBrokerState(c, s);
      });
      const after = (
        await pool.query(
          "SELECT market_revision,payload,broker_payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0];
      assert.deepEqual(
        after.payload,
        before.payload,
        'hot writes must leave every research ledger unchanged',
      );
      assert.equal(after.market_revision, before.market_revision);
      assert.equal(after.broker_payload.readiness.accountReadReady, true);
      const view = await readMarketTrading(pool);
      assert.notEqual(view, initial);
      assert.equal(view.brokerPaperSafety.readiness.accountReadReady, true);
      await commandMarketTrading(
        pool,
        { action: 'pause', requestId: randomUUID() },
        Date.now(),
      );
      const state = await readBrokerState(pool);
      assert.equal(state.status, 'paused');
      assert.deepEqual(
        state.brokerPaper,
        after.broker_payload,
        'a full command must not replace a newer hot broker book',
      );
      await initializeMarketTrading(pool);
      assert.deepEqual(
        (await readBrokerState(pool)).brokerPaper,
        after.broker_payload,
      );
      const universe = await acquireClient(pool),
        broker = await acquireClient(pool);
      try {
        await universe.query('SELECT pg_advisory_lock($1)', [
          UNIVERSE_WORK_LOCK,
        ]);
        assert.equal(
          (
            await broker.query('SELECT pg_try_advisory_lock($1) AS locked', [
              BROKER_WORK_LOCK,
            ])
          ).rows[0].locked,
          true,
        );
        await broker.query('SELECT pg_advisory_unlock($1)', [BROKER_WORK_LOCK]);
        await universe.query('SELECT pg_advisory_unlock($1)', [
          UNIVERSE_WORK_LOCK,
        ]);
      } finally {
        releaseClient(universe);
        releaseClient(broker);
      }
      const client = await acquireClient(pool);
      const ended = new Promise((resolve) => client.once('end', resolve));
      await admin.query('SELECT pg_terminate_backend($1)', [client.processID]);
      await ended;
      releaseClient(client);
      assert.equal((await pool.query('SELECT 1 AS ok')).rows[0].ok, 1);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

async function isolatedIntradayDatabase(operation) {
  const { default: pg } = await import('pg');
  const schema = `intraday_pipeline_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  try {
    await pool.query(
      await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
    );
    await initializeMarketTrading(pool);
    await commandMarketTrading(pool, {
      action: 'start',
      requestId: randomUUID(),
    });
    await operation(pool);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
}

void test(
  'PostgreSQL watch re-entry restores archived bars after buffer pruning and starts the next session cleanly',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () =>
    isolatedIntradayDatabase(async (pool) => {
      const { createIntradayRunner } =
        await import('../src/trading/intraday-store.mjs');
      let at = Date.parse('2026-10-06T00:07:05Z');
      const asset = {
        symbol: '123456.KQ',
        name: 'fixture',
        currency: 'KRW',
        exchange: 'KRX',
        market: 'KR',
        price: 1000,
        tradingValue: 1e8,
      };
      const seed = async (price) => {
        const start = Math.floor(at / 86_400_000) * 86_400_000;
        const bars = Array.from({ length: 6 }, (_, i) => ({
          at: new Date(start + i * 60_000).toISOString(),
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 100,
        }));
        for (const bar of bars)
          await pool.query(
            'INSERT INTO intraday_market_bars(symbol,bar_at,payload) VALUES ($1,$2,$3)',
            [asset.symbol, bar.at, bar],
          );
        return bars;
      };
      const select = async (row) =>
        pool.query(
          "INSERT INTO paper_market_universe(id,payload) VALUES ('global',$1) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=clock_timestamp()",
          [{ checkedAt: new Date(at).toISOString(), rows: [row] }],
        );
      const read = async () =>
        (
          await pool.query(
            "SELECT payload FROM intraday_runtime WHERE id='global'",
          )
        ).rows[0].payload;
      const firstBars = await seed(1000);
      await select(asset);
      const runner = createIntradayRunner(pool, { now: () => at });
      try {
        await runner();
        const before = (await readBrokerState(pool)).brokerPaper;
        assert.deepEqual(
          (await read()).quotes[asset.symbol].bars.map((b) => b.at),
          firstBars.map((b) => b.at),
        );
        at += 5000;
        await select({ ...asset, symbol: '654321.KQ' });
        await runner();
        assert.equal((await read()).quotes[asset.symbol], undefined);
        at += 5000;
        await select(asset);
        await runner();
        assert.deepEqual(
          (await read()).quotes[asset.symbol].bars.map((b) => b.at),
          firstBars.map((b) => b.at),
          'returning symbols must recover their durable bars without REST or a new tick',
        );
        at += 86_400_000;
        const nextBars = await seed(2000);
        await select(asset);
        await runner();
        const quote = (await read()).quotes[asset.symbol];
        assert.deepEqual(
          quote.bars.map((b) => b.at),
          nextBars.map((b) => b.at),
        );
        assert.ok(quote.bars.every((b) => b.close === 2000));
        assert.equal(
          quote.at,
          null,
          'archived bars must not invent a fresh quote',
        );
        assert.equal(quote.bookAt, null);
        const after = (await readBrokerState(pool)).brokerPaper;
        for (const key of [
          'orders',
          'executions',
          'accountBaselines',
          'baselineCorrections',
          'intraday',
        ])
          assert.deepEqual(after[key], before[key], `preserve broker ${key}`);
        assert.equal(
          (await pool.query('SELECT count(*) FROM intraday_market_bars'))
            .rows[0].count,
          '12',
          'both sessions remain in the archive',
        );
      } finally {
        runner.stop();
        await runner.settled();
      }
    }),
);

void test(
  'PostgreSQL late minute backfill persists below the archive watermark without replacing existing bars or broker records',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () =>
    isolatedIntradayDatabase(async (pool) => {
      const at = Date.parse('2026-10-06T00:22:05Z');
      const asset = {
        symbol: '123456.KQ',
        name: 'fixture',
        currency: 'KRW',
        market: 'KR',
        exchange: 'KRX',
        price: 1000,
        tradingValue: 1e8,
      };
      const complete = Array.from({ length: 21 }, (_, i) => ({
        at: new Date(
          Date.parse('2026-10-06T00:01:00Z') + i * 60000,
        ).toISOString(),
        open: 1000,
        high: 1000,
        low: 1000,
        close: 1000,
        volume: 100,
      }));
      const missing = complete[10];
      const universe = { checkedAt: new Date(at).toISOString(), rows: [asset] };
      await commitIntradayFrame(
        pool,
        [{ ...asset, bars: complete.filter((b) => b.at !== missing.at) }],
        { universe, now: at },
      );
      const before = (await readBrokerState(pool)).brokerPaper;
      const existing = (
        await pool.query(
          'SELECT xmin::text AS revision,payload FROM intraday_market_bars WHERE symbol=$1 AND bar_at=$2',
          [asset.symbol, complete[0].at],
        )
      ).rows[0];
      await commitIntradayFrame(pool, [{ ...asset, bars: complete }], {
        universe,
        now: at + 5000,
      });
      assert.equal(
        (await pool.query('SELECT count(*) FROM intraday_market_bars')).rows[0]
          .count,
        '21',
      );
      await commitIntradayFrame(pool, [{ ...asset, bars: complete }], {
        universe,
        now: at + 10000,
      });
      assert.equal(
        (await pool.query('SELECT count(*) FROM intraday_market_bars')).rows[0]
          .count,
        '21',
      );
      const after = (
        await pool.query(
          'SELECT xmin::text AS revision,payload FROM intraday_market_bars WHERE symbol=$1 AND bar_at=$2',
          [asset.symbol, complete[0].at],
        )
      ).rows[0];
      assert.deepEqual(
        after,
        existing,
        'previously archived bars remain immutable',
      );
      assert.deepEqual((await readBrokerState(pool)).brokerPaper, before);
      assert.equal(
        (
          await pool.query(
            'SELECT payload FROM intraday_market_bars WHERE symbol=$1 AND bar_at=$2',
            [asset.symbol, missing.at],
          )
        ).rows[0].payload.close,
        1000,
      );
    }),
);

void test(
  'PostgreSQL a fresh WebSocket mark with a middle-minute gap requests REST repair and persists the late bar across restart',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () =>
    isolatedIntradayDatabase(async (pool) => {
      const { createIntradayRunner } =
        await import('../src/trading/intraday-store.mjs');
      let at = Date.parse('2026-10-06T00:22:05Z');
      let pending = 2,
        restCalls = 0,
        socket;
      const asset = {
        symbol: '123456.KQ',
        name: 'fixture',
        currency: 'KRW',
        market: 'KR',
        exchange: 'KRX',
        price: 1000,
        brokerSymbol: '123456',
        tradingValue: 1e8,
      };
      const complete = Array.from({ length: 21 }, (_, i) => ({
        at: new Date(
          Date.parse('2026-10-06T00:01:00Z') + i * 60000,
        ).toISOString(),
        open: 1000,
        high: 1000,
        low: 1000,
        close: 1000,
        volume: 100,
      }));
      const missing = complete[10];
      await pool.query(
        "INSERT INTO paper_market_universe(id,payload) VALUES ('global',$1)",
        [{ checkedAt: new Date(at).toISOString(), rows: [asset] }],
      );
      await commitIntradayFrame(
        pool,
        [{ ...asset, bars: complete.filter((b) => b.at !== missing.at) }],
        {
          universe: { checkedAt: new Date(at).toISOString(), rows: [asset] },
          now: at,
        },
      );
      const original = (await readBrokerState(pool)).brokerPaper;
      class Socket extends EventTarget {
        readyState = 0;
        constructor() {
          super();
          socket = this;
        }
        send() {}
        close() {
          this.readyState = 3;
          this.dispatchEvent(new Event('close'));
        }
      }
      const runner = createIntradayRunner(pool, {
        now: () => at,
        WebSocketImpl: Socket,
        adapter: {
          getRealtimeApproval: async () => 'fixture',
          requestBudget: () => ({ pending }),
          getDomesticMinuteBars: async () => {
            restCalls++;
            return complete;
          },
          getQuote: async () => ({
            symbol: asset.symbol,
            price: 1000,
            at: new Date(at).toISOString(),
            provider: 'KIS paper REST',
          }),
        },
      });
      let restarted;
      try {
        await runner();
        assert.equal(
          restCalls,
          0,
          'the existing queue-pressure guard still applies',
        );
        socket.readyState = 1;
        socket.dispatchEvent(new Event('open'));
        at += 5000;
        const fields = Array(47).fill('');
        Object.assign(fields, {
          0: asset.brokerSymbol,
          1: '092210',
          2: '1000',
          6: '997',
          13: '1000',
          14: '997000',
          33: '20261006',
          35: 'N',
        });
        socket.dispatchEvent(
          new MessageEvent('message', {
            data: `0|H0STCNT0|001|${fields.join('^')}`,
          }),
        );
        pending = 0;
        await runner();
        await runner.settled();
        assert.equal(
          restCalls,
          1,
          'a fresh mark and recent last bar cannot hide a missing middle minute',
        );
        at += 5000;
        await runner();
        await runner.settled();
        const archive = (
          await pool.query(
            'SELECT payload FROM intraday_market_bars WHERE symbol=$1 AND bar_at=$2',
            [asset.symbol, missing.at],
          )
        ).rows;
        assert.equal(
          archive.length,
          1,
          'late bars older than archivedThrough must persist',
        );
        assert.equal(archive[0].payload.close, missing.close);
        runner.stop();
        await runner.settled();
        restarted = createIntradayRunner(pool, { now: () => at + 5000 });
        await restarted();
        const runtime = (
          await pool.query(
            "SELECT payload FROM intraday_runtime WHERE id='global'",
          )
        ).rows[0].payload;
        assert.equal(runtime.quotes[asset.symbol].bars.length, 21);
        assert.ok(
          runtime.quotes[asset.symbol].bars.some((b) => b.at === missing.at),
        );
        const after = (await readBrokerState(pool)).brokerPaper;
        for (const key of [
          'orders',
          'executions',
          'accountBaselines',
          'baselineCorrections',
          'intraday',
        ])
          assert.deepEqual(after[key], original[key], `preserve ${key}`);
      } finally {
        runner.stop();
        restarted?.stop();
        await runner.settled();
        await restarted?.settled();
      }
    }),
);

void test(
  'PostgreSQL live frames continue while broker preflight and REST fallback are held; shutdown ignores late fallback',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () =>
    isolatedIntradayDatabase(async (pool) => {
      const { createIntradayRunner } =
        await import('../src/trading/intraday-store.mjs');
      const { startBrokerIntraday } =
        await import('../src/trading/broker-intraday.mjs');
      let at = Date.parse('2026-10-06T00:11:05Z'),
        releaseBroker,
        releaseRest;
      const a = {
        symbol: '123456.KQ',
        name: 'fixture',
        currency: 'KRW',
        exchange: 'KRX',
        market: 'KR',
        brokerSymbol: '123456',
        price: 1000,
        tradingValue: 1e8,
      };
      const universe = { checkedAt: new Date(at).toISOString(), rows: [a] };
      await pool.query(
        "INSERT INTO paper_market_universe(id,payload) VALUES ('global',$1)",
        [universe],
      );
      await withTransaction(pool, async (c) => {
        const s = await readBrokerState(c, { lock: true });
        startBrokerIntraday(
          s,
          { actor: 'test', reason: 'isolated fixture' },
          at,
        );
        s.brokerPaper.intraday.trades = [
          {
            id: 'kis-intraday:held',
            origin: 'broker-intraday',
            symbol: a.symbol,
            currency: 'KRW',
            status: 'awaiting_entry',
            signalAt: new Date(at).toISOString(),
            expiresAt: new Date(at + 60_000).toISOString(),
            outcome: { status: 'open' },
            plan: { stopPrice: 985, targetPrice: 1033 },
          },
        ];
        await persistBrokerState(c, s);
      });
      const brokerHeld = new Promise((r) => {
        releaseBroker = r;
      });
      const restHeld = new Promise((r) => {
        releaseRest = r;
      });
      let brokerCalls = 0,
        restCalls = 0,
        quoteCalls = 0,
        socket;
      class Socket extends EventTarget {
        readyState = 0;
        constructor() {
          super();
          socket = this;
        }
        send() {}
        close() {
          this.dispatchEvent(new Event('error'));
          this.readyState = 3;
          this.dispatchEvent(new Event('close'));
        }
      }
      const runner = createIntradayRunner(pool, {
        now: () => at,
        WebSocketImpl: Socket,
        adapter: {
          getRealtimeApproval: async () => 'fixture',
          getDomesticMinuteBars: async () => {
            restCalls++;
            await restHeld;
            return [];
          },
          getQuote: async () => {
            quoteCalls++;
            return {};
          },
        },
        onBrokerWork: async () => {
          brokerCalls++;
          await brokerHeld;
        },
      });
      try {
        await runner();
        assert.equal(brokerCalls, 1);
        assert.equal(restCalls, 1);
        socket.readyState = 1;
        socket.dispatchEvent(new Event('open'));
        for (let i = 1; i <= 3; i++) {
          at += 5000;
          const f = Array(47).fill('');
          f[0] = a.brokerSymbol;
          f[1] = `0911${String(5 + i * 5).padStart(2, '0')}`;
          f[2] = '1000';
          f[6] = '997';
          f[13] = String(1000 + i);
          f[14] = String(997000 + i * 1000);
          f[33] = '20261006';
          f[35] = 'N';
          socket.dispatchEvent(
            new MessageEvent('message', {
              data: `0|H0STCNT0|001|${f.join('^')}`,
            }),
          );
          await runner();
          const runtime = (
            await pool.query(
              "SELECT payload FROM intraday_runtime WHERE id='global'",
            )
          ).rows[0].payload;
          assert.equal(runtime.updatedAt, new Date(at).toISOString());
          assert.equal(runtime.quotes[a.symbol].at, new Date(at).toISOString());
        }
        assert.equal(brokerCalls, 1, 'one broker task remains in flight');
        assert.equal(restCalls, 1, 'one fallback remains in flight');
        assert.equal(runner.busy(), true);
        socket.dispatchEvent(new Event('error'));
        assert.equal(runner.status().state, 'disconnected');
        assert.equal(runner.status().reconnects, 1);
        at += 7000;
        await runner();
        assert.equal(runner.status().state, 'connecting');
        assert.equal(runner.status().reconnects, 1);
        assert.equal(brokerCalls, 1);
        assert.equal(restCalls, 1);
        const safe = (await readBrokerState(pool)).brokerPaper;
        assert.equal(safe.orders.length, 0);
        assert.equal(safe.executions.length, 0);
        runner.stop();
        releaseRest();
        releaseBroker();
        await runner.settled();
        assert.equal(
          quoteCalls,
          0,
          'stopped fallback must not continue to a quote or mutate the buffer',
        );
        assert.equal(runner.busy(), false);
      } finally {
        runner.stop();
        releaseRest();
        releaseBroker();
        await runner.settled();
      }
    }),
);

for (const strategyId of [
  'intraday-vwap-reclaim',
  'intraday-orb',
  'intraday-ema-pullback',
]) {
  void test(
    `PostgreSQL intraday lifecycle ${strategyId}: durable buy, official fill, holding exit, durable sell and no duplicate orders`,
    { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
    async () =>
      isolatedIntradayDatabase(async (pool) => {
        const { createKisPaperAdapter } =
          await import('../src/trading/kis-paper-adapter.mjs');
        const { createBrokerPaperOrderRunner } =
          await import('../src/trading/broker-paper-orchestrator.mjs');
        const { refreshBrokerPaperState } =
          await import('../src/trading/market-store.mjs');
        const {
          configureBrokerPaper,
          recordBrokerPaperObservation,
          establishBrokerPaperBaseline,
          reconcileBrokerAccount,
        } = await import('../src/trading/broker-paper.mjs');
        const { startBrokerIntraday } =
          await import('../src/trading/broker-intraday.mjs');
        let at = Date.parse('2026-10-06T00:11:05Z'),
          cash = 10_000_000,
          position = 0,
          price = 1000,
          bid = 999,
          ask = 1001;
        if (strategyId === 'intraday-orb') at += 60000;
        if (strategyId === 'intraday-ema-pullback') {
          at += 10 * 60000;
          price = 1020;
          bid = 1019;
          ask = 1021;
        }
        const { registerSources } = await import('../src/collector.mjs');
        const { sourceRegistry } = await import('../src/sources.mjs');
        await registerSources(
          pool,
          sourceRegistry({ DART_API_KEY: 'fixture' }),
        );
        await pool.query(
          'UPDATE intelligence_sources SET last_success_at=$1,consecutive_failures=0',
          [new Date(at)],
        );
        const initialAsk = ask;
        const holdingMinutes =
          strategyId === 'intraday-orb'
            ? 30
            : strategyId === 'intraday-ema-pullback'
              ? 15
              : 20;
        const iso = () => new Date(at).toISOString();
        const executions = [],
          posts = [];
        let executionQueryDelayMs = 0;
        const a = {
          symbol: '123456.KQ',
          name: 'fixture',
          currency: 'KRW',
          market: 'KR',
          exchange: 'KRX',
          brokerSymbol: '123456',
          price,
          tradingValue: 1e8,
          at: iso(),
          provider: 'KIS paper WebSocket',
          bid,
          ask,
          bidSize: 10,
          askSize: 10,
          bookAt: iso(),
          bars: Array.from({ length: 6 }, (_, i) => ({
            at: new Date(at - 65_000 - (5 - i) * 60_000).toISOString(),
            open: 994,
            high: i === 5 ? 1002 : 998,
            low: 985,
            close: i === 5 ? 1000 : 995,
            volume: i === 5 ? 200_000 : 100_000,
            exactVwap: 997,
          })),
        };
        if (strategyId === 'intraday-orb') {
          a.bars = Array.from({ length: 12 }, (_, i) => ({
            at: new Date(
              Date.parse('2026-10-06T00:00:00Z') + i * 60000,
            ).toISOString(),
            open: i === 11 ? 997 : 994,
            high: i === 11 ? 1002 : 998,
            low: i === 11 ? 997 : 985,
            close: i === 11 ? 1000 : i === 10 ? 997 : 995,
            volume: i === 11 ? 200000 : 100000,
            exactVwap: 990,
          }));
        }
        if (strategyId === 'intraday-ema-pullback') {
          a.bars = Array.from({ length: 21 }, (_, i) => ({
            at: new Date(
              Date.parse('2026-10-06T00:00:00Z') + i * 60000,
            ).toISOString(),
            open: 999 + i,
            high: 1001 + i,
            low: 998 + i,
            close: 1000 + i,
            volume: 100000,
            exactVwap: 990,
          }));
          Object.assign(a.bars[19], {
            open: 1018,
            low: 1010,
            high: 1020,
            close: 1018,
          });
          Object.assign(a.bars[20], {
            open: 1018,
            low: 1018,
            high: 1021,
            close: 1020,
            volume: 200000,
          });
        }
        const universe = { checkedAt: iso(), rows: [a] };
        const references = () => ({
          '^KQ11': {
            at: iso(),
            provider: 'KIS paper WebSocket',
            return5Pct: 0.1,
            dayChangePct: 0.5,
          },
        });
        await withTransaction(pool, async (c) => {
          const s = await readBrokerState(c, { lock: true });
          const b = ensureBrokerPaperBook(s, at);
          configureBrokerPaper(
            b,
            {
              credentialsConfigured: true,
              approvedMarketData: true,
              paperSubmissionEnabled: true,
              brokerConnected: true,
              accountReadReady: true,
              adapterId: 'KIS-paper-fixture',
            },
            at,
          );
          recordBrokerPaperObservation(
            b,
            {
              accountId: 'paper-krw',
              currency: 'KRW',
              market: 'KR',
              cash,
              positions: [],
              openOrders: [],
              executions: [],
              observedAt: at,
            },
            at,
          );
          establishBrokerPaperBaseline(
            b,
            {
              accountId: 'paper-krw',
              actor: 'test',
              reason: 'isolated fixture',
            },
            at,
          );
          reconcileBrokerAccount(
            b,
            {
              accountId: 'paper-krw',
              internal: { cash, positions: [], openOrders: [] },
              broker: { cash, positions: [], openOrders: [] },
            },
            at,
          );
          startBrokerIntraday(
            s,
            { actor: 'test', reason: 'isolated fixture' },
            at,
          );
          await persistBrokerState(c, s);
        });
        const originalBaseline = (await readBrokerState(pool)).brokerPaper
          .accountBaselines;
        const json = (body) =>
          new Response(JSON.stringify(body), {
            headers: { 'content-type': 'application/json' },
          });
        const adapter = createKisPaperAdapter({
          appKey: 'fixture',
          appSecret: 'fixture',
          account: '12345678',
          accountProductCode: '01',
          submissionEnabled: true,
          now: () => at,
          scheduleRequest: async (send) => send(),
          fetchImpl: async (url, init) => {
            const u = new URL(url);
            if (u.pathname === '/oauth2/tokenP')
              return json({ access_token: 'fixture', expires_in: 86400 });
            if (u.pathname.endsWith('chk-holiday'))
              return json({
                rt_cd: '0',
                output: [
                  {
                    bass_dt: '20261006',
                    opnd_yn: 'Y',
                    tr_day_yn: 'Y',
                    bzdy_yn: 'Y',
                  },
                ],
              });
            if (u.pathname.endsWith('inquire-price'))
              return json({
                rt_cd: '0',
                output: { stck_prpr: String(price), aspr_unit: '1' },
              });
            if (u.pathname.endsWith('order-cash')) {
              const body = JSON.parse(init.body);
              assert.equal(body.ORD_QTY, '1');
              const b = (await readBrokerState(pool)).brokerPaper;
              assert.equal(
                b.orders.find((o) => o.state === 'submitting')?.state,
                'submitting',
                'commit before the external POST',
              );
              assert.equal(
                b.executions.length,
                posts.length,
                'acknowledgement cannot fabricate a fill',
              );
              posts.push({
                body,
                side: init.headers.tr_id === 'VTTC0012U' ? 'buy' : 'sell',
                id: String(100 + posts.length),
              });
              return json({
                rt_cd: '0',
                output: { ODNO: posts.at(-1).id, KRX_FWDG_ORD_ORGNO: '91234' },
              });
            }
            if (u.pathname.endsWith('inquire-daily-ccld')) {
              if (u.searchParams.get('CCLD_DVSN') === '01')
                at += executionQueryDelayMs;
              return json({
                rt_cd: '0',
                output1:
                  u.searchParams.get('CCLD_DVSN') === '01' ? executions : [],
              });
            }
            if (u.pathname.endsWith('inquire-balance'))
              return json({
                rt_cd: '0',
                output1: position
                  ? [
                      {
                        pdno: '123456',
                        hldg_qty: '1',
                        pchs_avg_pric: '1001',
                        prpr: String(price),
                      },
                    ]
                  : [],
                output2: [
                  { prvs_rcdl_excc_amt: String(cash), thdt_tlex_amt: '0' },
                ],
              });
            assert.fail(`unexpected KIS fixture path ${u.pathname}`);
          },
        });
        const setBook = () =>
          adapter.setRealtimeBook({
            ...a,
            kind: 'book',
            at: iso(),
            bid,
            ask,
            bidSize: 10,
            askSize: 10,
          });
        await commitIntradayFrame(pool, [a], {
          universe,
          references: references(),
          now: at,
        });
        assert.equal(
          (await readBrokerState(pool)).brokerPaper.intraday.trades.length,
          1,
        );
        setBook();
        const run = createBrokerPaperOrderRunner(pool, adapter, {
          now: () => at,
        });
        const buy = await run();
        assert.equal(buy?.state, 'accepted', JSON.stringify(buy));
        await run();
        assert.equal(posts.length, 1);
        let b = (await readBrokerState(pool)).brokerPaper;
        assert.equal(b.executions.length, 0);
        assert.equal(b.intraday.trades[0].filledAt, undefined);
        const fill = async () => {
          const p = posts.at(-1),
            fillPrice = Number(p.body.ORD_UNPR);
          cash += p.side === 'buy' ? -fillPrice : fillPrice;
          position = p.side === 'buy' ? 1 : 0;
          executions.push({
            odno: p.id,
            ord_dt: '20261006',
            ord_tmd: new Date(at + 9 * 3600000)
              .toISOString()
              .slice(11, 19)
              .replaceAll(':', ''),
            pdno: '123456',
            sll_buy_dvsn_cd: p.side === 'buy' ? '02' : '01',
            tot_ccld_qty: '1',
            avg_prvs: String(fillPrice),
            tot_fee: '0',
          });
          at += 1000;
          const queryStartedAt = at;
          executionQueryDelayMs = 5000;
          await refreshBrokerPaperState(pool, adapter, at, {
            clock: () => at,
            accounts: [
              {
                accountId: 'paper-krw',
                market: 'KR',
                currency: 'KRW',
                exchange: 'KRX',
              },
            ],
          });
          const persisted = (
            await readBrokerState(pool)
          ).brokerPaper.executions.find((e) => e.brokerOrderId === p.id);
          assert.equal(
            persisted.at,
            new Date(queryStartedAt + 5000).toISOString(),
          );
          assert.equal(
            persisted.observationTimePolicy,
            'kis-execution-receipt-v2',
          );
          await withTransaction(pool, async (c) => {
            const s = await readBrokerState(c, { lock: true });
            syncBrokerIntraday(s, at);
            await persistBrokerState(c, s);
          });
        };
        await fill();
        b = (await readBrokerState(pool)).brokerPaper;
        assert.equal(b.intraday.trades[0].status, 'open');
        assert.equal(b.intraday.trades[0].strategyId, strategyId);
        assert.equal(b.intraday.trades[0].entryPrice, initialAsk);
        assert.equal(b.executions.length, 1);
        const firstFillAt = b.executions[0].at;
        assert.equal(b.reconciliation['paper-krw'].status, 'matched');
        at += holdingMinutes * 60_000 + 1000;
        price = initialAsk + 8;
        bid = initialAsk + 7;
        ask = initialAsk + 9;
        setBook();
        await refreshBrokerPaperState(pool, adapter, at, {
          clock: () => at,
          accounts: [
            {
              accountId: 'paper-krw',
              market: 'KR',
              currency: 'KRW',
              exchange: 'KRX',
            },
          ],
        });
        assert.equal(
          (await readBrokerState(pool)).brokerPaper.executions[0].at,
          firstFillAt,
          'repeated queries preserve the first observed fill time',
        );
        await commitIntradayFrame(
          pool,
          [{ ...a, price, bid, ask, at: iso(), bookAt: iso() }],
          { universe, references: references(), now: at },
        );
        b = (await readBrokerState(pool)).brokerPaper;
        assert.equal(b.intraday.trades[0].outcome.exitKind, 'holding_limit');
        const sell = await run();
        assert.equal(sell?.state, 'accepted', JSON.stringify(sell));
        assert.equal(posts.at(-1).side, 'sell');
        assert.equal(posts.at(-1).body.ORD_UNPR, String(initialAsk + 7));
        await run();
        assert.equal(posts.length, 2);
        await fill();
        b = (await readBrokerState(pool)).brokerPaper;
        assert.equal(b.intraday.trades[0].status, 'closed');
        assert.equal(b.intraday.trades[0].outcome.actualBrokerFill, true);
        assert.equal(b.executions.length, 2);
        assert.equal(b.reconciliation['paper-krw'].status, 'matched');
        assert.equal(cash, 10_000_007);
        assert.deepEqual(b.accountBaselines, originalBaseline);
        const evidence = (
          await pool.query('SELECT payload FROM intraday_broker_trades')
        ).rows[0].payload;
        assert.equal(evidence.status, 'closed');
        assert.equal(evidence.executions.length, 2);
        assert.equal(evidence.orders.length, 2);
        const { createPortfolioTradingReader } =
          await import('../src/trading/portfolio-view.mjs');
        const readPortfolio = createPortfolioTradingReader(pool, async () => ({
          ...(await readMarketTrading(pool)),
          instruments: [],
        }));
        const visible = (await readPortfolio()).accounts.find(
          (a) => a.id === 'kis-paper',
        );
        const activity = visible.intradayTrades.find(
          (t) => t.id === evidence.id,
        );
        assert.equal(activity.status, 'closed');
        assert.equal(activity.name, evidence.name);
        assert.equal(activity.strategyId, strategyId);
        assert.equal(activity.sessionDate, '2026-10-06');
        assert.equal(activity.fills, 2);
        assert.equal(activity.grossRealizedPnl, 7);
        assert.equal(
          visible.orders[0].name,
          evidence.name,
          'archived names survive watch rotation',
        );
        assert.deepEqual(
          (await readBrokerState(pool)).brokerPaper,
          b,
          'portfolio reads preserve the canonical book',
        );
        const { refreshIntradayReview } =
          await import('../src/trading/intraday-review.mjs');
        await withTransaction(pool, async (c) => {
          const s = await readBrokerState(c, { lock: true });
          await refreshIntradayReview(c, s, at + 61000, [
            '2026-10-06',
            '2026-10-05',
          ]);
          const group = s.intraday.review.groups.find(
            (g) =>
              g.strategyId === strategyId &&
              g.configurationKey === s.brokerPaper.intraday.configurationKey,
          );
          assert.equal(group.filled, 1);
          assert.equal(group.closed, 1);
          assert.equal(group.grossRealizedPnl, 7);
          assert.equal(group.blocks.broker_order_accepted, undefined);
          assert.equal(group.averageFillObservationLatencyMs, 6000);
          assert.equal(group.unverifiedFillObservationTimes, 0);
          assert.equal(group.netExpectedReturn, null);
        });

        await run();
        assert.equal(posts.length, 2);
      }),
  );
}

void test(
  'PostgreSQL account reconciliation uses receipt time after delayed quote and balance reads, so a fresh paper gap is not misclassified as future data',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () =>
    isolatedIntradayDatabase(async (pool) => {
      const { refreshBrokerPaperState } =
        await import('../src/trading/market-store.mjs');
      const {
        configureBrokerPaper,
        recordBrokerPaperObservation,
        establishBrokerPaperBaseline,
        planBrokerPaperOrder,
        beginBrokerSubmission,
        acceptBrokerOrder,
      } = await import('../src/trading/broker-paper.mjs');
      const start = Date.parse('2026-10-06T00:11:05Z');
      let at = start,
        cash = 100000;
      const executions = [];
      await withTransaction(pool, async (c) => {
        const s = await readBrokerState(c, { lock: true }),
          b = ensureBrokerPaperBook(s, at);
        configureBrokerPaper(
          b,
          {
            credentialsConfigured: true,
            approvedMarketData: true,
            paperSubmissionEnabled: true,
            brokerConnected: true,
            accountReadReady: true,
            adapterId: 'kis-paper-v1',
          },
          at,
        );
        recordBrokerPaperObservation(
          b,
          {
            accountId: 'paper-usd',
            currency: 'USD',
            market: 'US',
            cash,
            positions: [],
            openOrders: [],
            executions: [],
            observedAt: at,
          },
          at,
        );
        establishBrokerPaperBaseline(
          b,
          { accountId: 'paper-usd', actor: 'test', reason: 'isolated fixture' },
          at,
        );
        b.usExperiment = {
          enabled: true,
          maximumSharesPerOrder: 1,
          config: { maxPositions: 2 },
        };
        const { order } = planBrokerPaperOrder(
          b,
          {
            session: '2026-10-05',
            accountId: 'paper-usd',
            strategyId: 'swing-position',
            symbol: 'AAPL',
            side: 'buy',
            market: 'US',
            currency: 'USD',
            exchange: 'NASD',
            leg: 'entry',
            signalAt: new Date(at).toISOString(),
            quoteAt: new Date(at).toISOString(),
            quantity: 1,
            orderType: 'limit',
            limitPrice: 331.42,
          },
          at,
        );
        beginBrokerSubmission(b, order.clientOrderId, at);
        acceptBrokerOrder(b, order.clientOrderId, 'test-us-order', at);
        const execution = {
          executionId: 'test-us-execution',
          sourceExecutionId: 'test-us-execution',
          clientOrderId: order.clientOrderId,
          brokerOrderId: 'test-us-order',
          symbol: 'AAPL',
          side: 'buy',
          quantity: 1,
          price: 331.42,
          fee: 0,
          at: new Date(at + 1000).toISOString(),
        };
        executions.push(execution);
        await persistBrokerState(c, s);
      });
      cash = 99665.27;
      const accounts = [
        {
          accountId: 'paper-usd',
          market: 'US',
          currency: 'USD',
          exchange: 'NASD',
        },
      ];
      const adapter = {
        environment: 'paper',
        getQuote: async () => ({}),
        getMarketStatus: async () => ({}),
        getAccount: async () => {
          at += 2000;
          return {
            cash,
            cashBasis: 'paper-buying-power',
            positions: [{ symbol: 'AAPL', quantity: 1 }],
            checkedAt: new Date(at).toISOString(),
          };
        },
        submitOrder: async () => ({}),
        cancelOrder: async () => ({}),
        getOrderByClientId: async () => ({}),
        listOpenOrders: async () => [],
        listExecutions: async () => executions,
        health: async () => ({ ok: true }),
      };
      for (const offset of [7000, 17000, 27000]) {
        at = start + offset;
        await refreshBrokerPaperState(pool, adapter, at, {
          accounts,
          clock: () => at,
        });
      }
      const before = (await readBrokerState(pool)).brokerPaper;
      assert.equal(before.reconciliation['paper-usd'].status, 'operational');
      cash += 1.59;
      const beforeQuote = at;
      at += 3000;
      const [result] = await refreshBrokerPaperState(
        pool,
        adapter,
        beforeQuote,
        { accounts, clock: () => at },
      );
      const after = (await readBrokerState(pool)).brokerPaper;
      assert.equal(result.status, 'checking');
      assert.equal(result.cashReview.amount, 1.72);
      assert.equal(result.cashReview.confirmations, 1);
      assert.equal(result.at, after.observations['paper-usd'].observedAt);
      assert.deepEqual(after.accountBaselines, before.accountBaselines);
      assert.deepEqual(after.executions, before.executions);
    }),
);
