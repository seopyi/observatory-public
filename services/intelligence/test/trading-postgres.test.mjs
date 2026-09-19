import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

test(
  'PostgreSQL: concurrent commands, rollback, reconnect, and durable trading ledger',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeTrading, tradingCommand, tickTrading } =
      await import('../src/trading/store.mjs');
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, 'DATABASE_URL is required');
    const schema = `paper_test_${randomUUID().replaceAll('-', '')}`;
    assert.match(schema, /^paper_test_[a-f0-9]+$/);
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const makePool = () =>
      new pg.Pool({
        connectionString: databaseUrl,
        max: 10,
        options: `-c search_path=${schema}`,
      });
    let pool = makePool();
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeTrading(pool);
      const at = Date.now() + 10000;
      const command = { action: 'step', requestId: randomUUID() };
      await Promise.all(
        Array.from({ length: 20 }, () => tradingCommand(pool, command, at)),
      );
      let row = (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='default'",
        )
      ).rows[0].payload;
      assert.equal(row.tick, 1);
      assert.equal(
        (await pool.query('SELECT * FROM paper_trading_commands')).rows.length,
        1,
      );
      await assert.rejects(
        tradingCommand(pool, { ...command, action: 'start' }, at),
        /다른 명령/,
      );

      // An injected ledger failure must also roll back cash, positions, tick and request receipt.
      await pool.query(
        "ALTER TABLE paper_trading_orders ADD CONSTRAINT injected_failure CHECK (id = 'never')",
      );
      const second = { action: 'step', requestId: randomUUID() };
      await assert.rejects(tradingCommand(pool, second, at + 5000));
      row = (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='default'",
        )
      ).rows[0].payload;
      assert.equal(row.tick, 1);
      assert.equal(row.accounts.USD.cash, 10000);
      assert.equal(row.positions.length, 0);
      await pool.query(
        'ALTER TABLE paper_trading_orders DROP CONSTRAINT injected_failure',
      );
      await tradingCommand(pool, second, at + 5000);
      assert.equal(
        (await pool.query('SELECT * FROM paper_trading_orders')).rows.length,
        1,
      );

      // Reconnect and retry after a committed response was "lost".
      await pool.end();
      pool = makePool();
      await initializeTrading(pool);
      await tradingCommand(pool, second, at + 10000);
      assert.equal(
        (await pool.query('SELECT * FROM paper_trading_orders')).rows.length,
        1,
      );
      await tradingCommand(
        pool,
        { action: 'start', requestId: randomUUID() },
        at + 10000,
      );
      await Promise.all(
        Array.from({ length: 8 }, () => tickTrading(pool, at + 15000)),
      );
      row = (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='default'",
        )
      ).rows[0].payload;
      assert.equal(row.tick, 3);
      assert.ok(row.accounts.USD.cash >= 0);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
