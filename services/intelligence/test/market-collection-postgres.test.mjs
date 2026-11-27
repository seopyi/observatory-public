import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  createMarketRunner,
  initializeMarketTrading,
} from '../src/trading/market-store.mjs';
import { createMarketProvider } from '../src/trading/market-data.mjs';
import { createKisRequestScheduler } from '../src/trading/kis-request-scheduler.mjs';
import { ensureBrokerPaperBook } from '../src/trading/broker-paper.mjs';
import { createKisMarketReaders } from '../src/trading/kis-market-readers.mjs';
import { withDeadline } from '../src/lib/deadline.mjs';
import { createKisMarketProvider } from '../src/trading/kis-market-data.mjs';

void test(
  'PostgreSQL collector timeout releases the real advisory lock, retries, and discards late results',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `market_timeout_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    let time = Date.parse('2026-10-01T09:00:00Z');
    let finish;
    let oldSignal;
    let calls = 0;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=jsonb_set(payload,'{marketData,checkedAt}',to_jsonb($1::text)) WHERE id='market-v1'",
        [new Date(time - 60_000).toISOString()],
      );
      const read = async () =>
        (
          await pool.query(
            "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0].payload;
      const before = await read();
      const run = createMarketRunner(pool, {
        now: () => time,
        collectionTimeoutMs: 100,
        collect: (_assets, { signal }) => {
          if (++calls > 1) return { instruments: [], benchmarks: [] };
          oldSignal = signal;
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      });
      await run();
      assert.equal(oldSignal.aborted, true);
      assert.deepEqual(
        await read(),
        before,
        'expired collection must not touch the ledger',
      );
      const lock = (
        await admin.query('SELECT pg_try_advisory_lock(20260912) AS locked')
      ).rows[0].locked;
      assert.equal(
        lock,
        true,
        'another database session can acquire the released lock',
      );
      await admin.query('SELECT pg_advisory_unlock(20260912)');
      time += 5000;
      await run();
      const recovered = await read();
      assert.equal(
        recovered.marketData.checkedAt,
        new Date(time).toISOString(),
      );
      assert.equal(calls, 2);
      finish({ instruments: [], benchmarks: [] });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(
        await read(),
        recovered,
        'late response cannot overwrite the recovered round',
      );
    } finally {
      await admin.query('SELECT pg_advisory_unlock(20260912)');
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

void test(
  'PostgreSQL verified closed US collection keeps the quote and full history without issuing minute calls or rewriting the ledger',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `closed_minutes_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    const time = Date.parse('2026-10-14T05:05:00Z');
    let minuteCalls = 0;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const read = async () =>
        (
          await pool.query(
            "SELECT payload,broker_payload FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0];
      const before = await read();
      const scheduler = createKisRequestScheduler({ account: schema, pool });
      const bars = Array.from({ length: 252 }, (_, i) => {
        const at = new Date(
          Date.parse('2026-10-13T20:00:00Z') - (251 - i) * 86400000,
        ).toISOString();
        return {
          at,
          date: at.slice(0, 10),
          open: 100,
          high: 102,
          low: 99,
          close: 101,
          adjustedClose: 101,
          volume: 1000,
        };
      });
      const provider = createKisMarketProvider({
        now: () => time,
        adapter: {
          getUsDailyBars: ({ signal }) =>
            scheduler.run(async () => bars, { signal }),
          getQuote: ({ signal }) =>
            scheduler.run(
              async () => ({ price: 105, at: new Date(time).toISOString() }),
              { signal },
            ),
          getMarketStatus: async () => ({
            verified: true,
            open: false,
            regularSession: false,
          }),
          getUsMinuteBars: async () => {
            minuteCalls++;
            throw new Error('closed minute query consumed a quota slot');
          },
        },
      });
      const result = await provider.collect({
        symbol: 'AAPL',
        currency: 'USD',
        exchange: 'NASD',
      });
      assert.equal(result.state, 'closed');
      assert.equal(result.brokerPaperEligible, false);
      assert.equal(result.indicators.historyCount, 252);
      assert.equal(result.intraday.receivedAt, null);
      assert.equal(minuteCalls, 0);
      assert.equal(scheduler.status().requests, 2);
      assert.equal(scheduler.status().pending, 0);
      assert.equal(scheduler.status().minimumSpacingMs, 1200);
      assert.deepEqual(await read(), before);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

for (const market of ['KR', 'US']) {
  void test(
    `PostgreSQL ${market} daily pagination resumes after a quota-wait deadline without rereading completed pages or changing the ledger`,
    { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
    async () => {
      const { default: pg } = await import('pg');
      const schema = `daily_resume_${randomUUID().replaceAll('-', '')}`;
      const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
      await admin.query(`CREATE SCHEMA ${schema}`);
      const pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
      });
      const cursors = [];
      try {
        await pool.query(
          await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
        );
        await initializeMarketTrading(pool);
        const read = async () =>
          (
            await pool.query(
              "SELECT payload,broker_payload FROM paper_trading_sessions WHERE id='market-v1'",
            )
          ).rows[0];
        const before = await read();
        const scheduler = createKisRequestScheduler({ account: schema, pool });
        const reader = createKisMarketReaders(
          (_path, { params, signal }) =>
            scheduler.run(
              async () => {
                const cursor = params.BYMD ?? params.FID_INPUT_DATE_2;
                cursors.push(cursor);
                const time = Date.parse(
                  `${cursor.slice(0, 4)}-${cursor.slice(4, 6)}-${cursor.slice(6, 8)}T12:00:00Z`,
                );
                return {
                  body: {
                    output2: Array.from({ length: 100 }, (_, i) => {
                      const date = new Date(time - i * 86400000)
                        .toISOString()
                        .slice(0, 10)
                        .replaceAll('-', '');
                      return {
                        xymd: date,
                        stck_bsop_date: date,
                        open: '100',
                        high: '102',
                        low: '99',
                        clos: '101',
                        tvol: '1000',
                        stck_oprc: '100',
                        stck_hgpr: '102',
                        stck_lwpr: '99',
                        stck_clpr: '101',
                        acml_vol: '1000',
                      };
                    }),
                  },
                };
              },
              { signal },
            ),
          () => Date.parse('2026-10-14T02:05:00Z'),
        );
        const input =
          market === 'US'
            ? { symbol: 'AAPL', exchange: 'NASD' }
            : { symbol: '005930.KS' };
        const collect = (signal) =>
          market === 'US'
            ? reader.getUsDailyBars({ ...input, signal })
            : reader.getDomesticDailyBars({ ...input, signal });
        await assert.rejects(
          withDeadline(collect, {
            timeoutMs: 2000,
            message: 'daily queue deadline',
          }),
          /daily queue deadline/,
        );
        const bars = await collect();
        assert.ok(
          cursors[1] < cursors[0],
          'second cycle continues after the validated first page',
        );
        assert.equal(cursors.length, 3);
        assert.equal(bars.length, 252);
        assert.equal(new Set(bars.map((bar) => bar.date)).size, 252);
        assert.deepEqual(await read(), before);
        assert.equal(scheduler.status().pending, 0);
        assert.equal(scheduler.status().minimumSpacingMs, 1200);
      } finally {
        await pool.end();
        await admin.query(`DROP SCHEMA ${schema} CASCADE`);
        await admin.end();
      }
    },
  );
}

void test(
  'PostgreSQL independent providers finish a full frame, preserve the broker ledger, and keep KIS calls serialized',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `market_providers_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    const time = Date.parse('2026-10-14T02:05:00Z');
    let signalKis;
    const kisStarted = new Promise((resolve) => {
      signalKis = resolve;
    });
    const starts = [];
    let active = 0;
    let maximum = 0;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const read = async () =>
        (
          await pool.query(
            "SELECT payload,broker_payload FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0];
      const seed = ensureBrokerPaperBook((await read()).payload, time);
      seed.orders.push({
        clientOrderId: 'retained-buy',
        accountId: 'paper-krw',
        symbol: '005930.KS',
        side: 'buy',
        currency: 'KRW',
        quantity: 1,
        state: 'filled',
        submitAttempts: 1,
      });
      seed.executions.push({
        executionId: 'retained-fill',
        clientOrderId: 'retained-buy',
        quantity: 1,
        price: 70000,
        at: new Date(time - 60000).toISOString(),
        fees: 0,
      });
      await pool.query(
        "UPDATE paper_trading_sessions SET broker_payload=$1::jsonb,payload=jsonb_set(payload,'{marketData,checkedAt}',to_jsonb($2::text)) WHERE id='market-v1'",
        [JSON.stringify(seed), new Date(time - 60000).toISOString()],
      );
      const before = await read();
      const scheduler = createKisRequestScheduler({
        account: schema,
        pool,
        spacingMs: 0,
      });
      const kis = {
        symbols: ['005930.KS', '000660.KS', 'AAPL', 'MSFT', 'NVDA'],
        supports(asset) {
          return (
            this.symbols.includes(asset.symbol) ||
            ['SPY', '^KS11', '^KQ11'].includes(asset.symbol)
          );
        },
        collect(asset, { signal }) {
          return scheduler.run(
            async () => {
              starts.push(Date.now());
              maximum = Math.max(maximum, ++active);
              signalKis();
              await new Promise((resolve) => setImmediate(resolve));
              active--;
              return {
                ...asset,
                synthetic: false,
                state: 'closed',
                price: 100,
                tradable: false,
                provider: 'KIS Open API paper REST',
                receivedAt: new Date(time).toISOString(),
              };
            },
            { signal },
          );
        },
      };
      const collect = createMarketProvider({
        kisProvider: kis,
        now: () => time,
        fetchImpl: async () => {
          await kisStarted;
          return new Response('{}', { status: 503 });
        },
      });
      const run = createMarketRunner(pool, {
        collect,
        now: () => time,
        collectionTimeoutMs: 20000,
      });
      const result = await run();
      assert.ok(
        result,
        'full collection must complete while public requests wait for KIS to start',
      );
      const after = await read();
      assert.equal(
        after.payload.marketData.checkedAt,
        new Date(time).toISOString(),
      );
      assert.equal(after.payload.instruments.length, 5);
      assert.equal(after.payload.marketData.status, 'partial');
      assert.deepEqual(after.payload.marketData.collectionCoverage, {
        public: { completed: 2, usable: 0, total: 2 },
        kis: { completed: 8, usable: 8, total: 8 },
      });
      assert.ok(
        after.payload.instruments.every(
          (asset) => asset.state === 'closed' && asset.tradable === false,
        ),
      );
      assert.ok(
        after.payload.benchmarks.some(
          (asset) => asset.state === 'error' && asset.price === undefined,
        ),
      );
      assert.deepEqual(
        after.broker_payload,
        before.broker_payload,
        'market collection cannot rewrite orders, fills, baselines or budgets',
      );
      assert.equal(maximum, 1);
      assert.equal(starts.length, 8);
      assert.ok(
        starts.slice(1).every((at, index) => at - starts[index] >= 1150),
      );
      assert.equal(scheduler.status().minimumSpacingMs, 1200);
      assert.equal(scheduler.status().pending, 0);
      const lock = (
        await admin.query('SELECT pg_try_advisory_lock(20260912) AS locked')
      ).rows[0].locked;
      assert.equal(lock, true);
      await admin.query('SELECT pg_advisory_unlock(20260912)');
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
