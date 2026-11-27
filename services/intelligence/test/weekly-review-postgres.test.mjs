import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

test(
  'PostgreSQL weekly review: concurrent commands, atomic reports, restart and rollback',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeMarketTrading, commandMarketTrading, commitMarketFrame } =
      await import('../src/trading/market-store.mjs');
    const { createMarketState, upgradeEvidenceState } =
      await import('../src/trading/market-engine.mjs');
    const { tradingWeek } = await import('../src/trading/weekly-review.mjs');
    const schema = `weekly_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const makePool = () =>
      new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path=${schema}`,
        max: 10,
      });
    let pool = makePool();
    const at = Date.parse('2026-09-21T01:00:00Z');
    const nextWeek = Date.parse(tradingWeek(at).endAt);
    const frame = (time) => ({
      collectedAt: new Date(time).toISOString(),
      instruments: [],
      benchmarks: [],
    });
    const read = async () =>
      (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].payload;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await pool.query(
        'INSERT INTO paper_trading_sessions(id,payload) VALUES ($1,$2::jsonb)',
        [
          'market-v1',
          JSON.stringify(upgradeEvidenceState(createMarketState(at), at)),
        ],
      );
      const initial = await read();
      const command = {
        action: 'strategy_propose',
        requestId: randomUUID(),
        config: { minVolumeRatio: 1.4 },
      };
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commandMarketTrading(pool, command, at),
        ),
      );
      const proposed = await read();
      const proposal = proposed.hybridExperiment.weeklyReview.proposals[0];
      assert.equal(proposed.hybridExperiment.weeklyReview.proposals.length, 1);
      assert.deepEqual(proposed.accounts, initial.accounts);
      assert.deepEqual(proposed.orders, initial.orders);
      await assert.rejects(
        commandMarketTrading(
          pool,
          { ...command, config: { minVolumeRatio: 1.6 } },
          at,
        ),
        /다른 명령/,
      );
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commitMarketFrame(pool, frame(at + 60_000), at + 60_000),
        ),
      );
      const observed = await read();
      assert.equal(observed.tick, 1);
      assert.equal(
        observed.hybridExperiment.weeklyReview.proposals[0].candidate.tick,
        1,
      );
      assert.equal(
        observed.hybridExperiment.weeklyReview.proposals[0].control.tick,
        1,
      );
      assert.equal(
        (await pool.query('SELECT COUNT(*) FROM paper_trading_orders')).rows[0]
          .count,
        '0',
      );

      await pool.query(
        "ALTER TABLE paper_trading_sessions ADD CONSTRAINT injected_weekly_failure CHECK ((payload->>'tick')::integer < 2)",
      );
      await assert.rejects(commitMarketFrame(pool, frame(nextWeek), nextWeek));
      assert.deepEqual(await read(), observed);
      await pool.query(
        'ALTER TABLE paper_trading_sessions DROP CONSTRAINT injected_weekly_failure',
      );
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commitMarketFrame(pool, frame(nextWeek), nextWeek),
        ),
      );
      const saved = await read();
      assert.equal(saved.tick, 2);
      assert.equal(saved.hybridExperiment.weeklyReview.reports.length, 1);
      assert.equal(
        saved.hybridExperiment.weeklyReview.reports[0].partial,
        true,
      );
      await pool.end();
      pool = makePool();
      await initializeMarketTrading(pool);
      await commandMarketTrading(pool, command, nextWeek);
      await commitMarketFrame(pool, frame(nextWeek), nextWeek);
      assert.deepEqual(await read(), saved);

      await assert.rejects(
        commandMarketTrading(
          pool,
          {
            action: 'strategy_apply',
            proposalId: proposal.id,
            requestId: randomUUID(),
          },
          nextWeek,
        ),
        /전진 검증/,
      );
      assert.deepEqual(await read(), saved);
      const cancel = {
        action: 'strategy_cancel',
        proposalId: proposal.id,
        requestId: randomUUID(),
      };
      await Promise.all(
        Array.from({ length: 12 }, () =>
          commandMarketTrading(pool, cancel, nextWeek),
        ),
      );
      const cancelled = await read();
      assert.equal(
        cancelled.hybridExperiment.weeklyReview.proposals[0].status,
        'cancelled',
      );
      assert.equal(
        cancelled.journal.filter((entry) =>
          entry.message.includes('후보 검증을 취소'),
        ).length,
        1,
      );
      await pool.query(
        "ALTER TABLE paper_trading_commands ADD CONSTRAINT injected_receipt_failure CHECK (signature = 'never') NOT VALID",
      );
      await assert.rejects(
        commandMarketTrading(
          pool,
          {
            action: 'strategy_propose',
            config: { minVolumeRatio: 1.6 },
            requestId: randomUUID(),
          },
          nextWeek,
        ),
      );
      assert.deepEqual(await read(), cancelled);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
