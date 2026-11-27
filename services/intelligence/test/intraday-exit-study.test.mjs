import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  advanceIntradayExitStudies,
  ensureIntraday,
  INTRADAY_POLICY,
  INTRADAY_CONFIG_KEY,
} from '../src/trading/intraday-engine.mjs';
import {
  INTRADAY_EXIT_COMPARISON,
  INTRADAY_OUTCOME_POLICY,
  summarizeIntradayPairs,
} from '../src/trading/intraday-validation.mjs';
const at = Date.parse('2026-11-09T01:00:05Z');
const iso = (n) => new Date(n).toISOString();
function row() {
  return {
    id: 'original:relaxed',
    pairId: 'original',
    variant: 'relaxed',
    accepted: true,
    symbol: '123456.KQ',
    currency: 'KRW',
    strategyId: 'intraday-ema-pullback',
    policyVersion: INTRADAY_POLICY,
    configurationKey: INTRADAY_CONFIG_KEY,
    sessionDate: '2026-11-09',
    signalAt: iso(at),
    barAt: iso(at - 65000),
    holdingMinutes: 15,
    cohort: 'exact',
    plan: {
      entryPrice: 1000,
      stopPrice: 990,
      targetPrice: 1020,
      riskPerShare: 15,
      cost: { feeBps: 5, sellTaxBps: 20, slippageBps: 10, basis: 'assumed-v1' },
    },
    outcome: { status: 'open', actualBrokerFill: false },
  };
}
function setup() {
  const state = { brokerPaper: { orders: [], executions: [] } };
  ensureIntraday(state, at);
  state.intraday.observations = [row()];
  advanceIntradayExitStudies(state, [], at);
  return state;
}
const bars = [
  { at: '2026-11-09T01:01:00Z', open: 1000, high: 1015, low: 995, close: 1010 },
  { at: '2026-11-09T01:02:00Z', open: 1005, high: 1012, low: 999, close: 1001 },
  { at: '2026-11-09T01:03:00Z', open: 999, high: 1001, low: 985, close: 988 },
];
const asset = (length, now) => ({
  symbol: '123456.KQ',
  currency: 'KRW',
  price: 1000,
  at: iso(now),
  bars: bars.slice(0, length),
});
void test('exit trial freezes the same new signal, survives restart, leaves admission counters and broker orders alone', () => {
  const s = setup(),
    count = JSON.stringify(s.intraday.counts),
    original = JSON.stringify(s.intraday.observations);
  const rows = s.intraday.exitStudies;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].plan, rows[1].plan);
  assert.equal(rows[0].comparisonVersion, INTRADAY_EXIT_COMPARISON);
  assert.equal(rows[0].outcomePolicy, INTRADAY_OUTCOME_POLICY);
  advanceIntradayExitStudies(s, [], at);
  assert.equal(s.intraday.exitStudies.length, 2);
  assert.equal(JSON.stringify(s.intraday.observations), original);
  assert.equal(JSON.stringify(s.intraday.counts), count);
  assert.deepEqual(s.brokerPaper, { orders: [], executions: [] });
  const prior = {};
  ensureIntraday(prior, at + 1000);
  prior.intraday.observations = [row()];
  assert.equal(advanceIntradayExitStudies(prior, [], at + 1000).length, 0);
});
void test('1R protection starts next minute, never uses the same bars high to claim an earlier break-even, and still charges costs', () => {
  const s = setup();
  advanceIntradayExitStudies(s, [asset(1, at + 120000)], at + 120000);
  assert(s.intraday.exitStudies.every((r) => r.outcome.status === 'open'));
  const restarted = JSON.parse(JSON.stringify(s));
  advanceIntradayExitStudies(restarted, [asset(2, at + 180000)], at + 180000);
  const candidate = restarted.intraday.exitStudies.find(
    (r) => r.variant === 'exit-candidate',
  );
  assert.equal(candidate.outcome.reason, 'protected_stop');
  assert.equal(candidate.outcome.exitPrice, 1000);
  assert(
    candidate.outcome.netPnl < 0,
    'entry-price stop is still a loss after fees and slippage',
  );
  advanceIntradayExitStudies(restarted, [asset(3, at + 240000)], at + 240000);
  const comparison = summarizeIntradayPairs(
    restarted.intraday.exitStudies,
    at + 240000,
  ).groups[0];
  assert.equal(comparison.matchedClosed, 1);
  assert.equal(comparison.prospective, true);
  assert.equal(comparison.control.accepted, 1);
  assert.equal(comparison.candidate.accepted, 1);
});
void test('a gap after protection and an ambiguous original stop/1R bar remain conservative', () => {
  const s = setup();
  const gapped = asset(3, at + 240000);
  gapped.bars.splice(1, 1);
  advanceIntradayExitStudies(s, [gapped], at + 240000);
  assert(s.intraday.exitStudies.every((r) => r.outcome.status === 'data_gap'));
  const t = setup(),
    ambiguous = asset(1, at + 120000);
  ambiguous.bars = [{ ...bars[0], low: 985, high: 1025 }];
  advanceIntradayExitStudies(t, [ambiguous], at + 120000);
  assert(
    t.intraday.exitStudies.every(
      (r) => r.outcome.reason === 'stop' && r.outcome.exitPrice === 990,
    ),
  );
});

void test(
  'PostgreSQL live commit archives both exit arms atomically and restores their registration without broker side effects',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeMarketTrading } =
      await import('../src/trading/market-store.mjs');
    const { commitIntradayFrame } =
      await import('../src/trading/intraday-store.mjs');
    const schema = `exit_study_${randomUUID().replaceAll('-', '')}`;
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
      const s = {};
      ensureIntraday(s, at);
      s.intraday.observations = [row()];
      await pool.query(
        "INSERT INTO intraday_runtime(id,payload) VALUES('global',$1)",
        [JSON.stringify(s.intraday)],
      );
      const options = { universe: { rows: [], checkedAt: iso(at) }, now: at };
      await commitIntradayFrame(pool, [], options);
      await commitIntradayFrame(pool, [], options);
      const stored = (
        await pool.query('SELECT payload FROM intraday_observations')
      ).rows.map((r) => r.payload);
      assert.equal(stored.length, 2);
      assert.deepEqual(stored.map((r) => r.variant).sort(), [
        'exit-candidate',
        'exit-control',
      ]);
      const restored = (
        await pool.query(
          "SELECT payload FROM intraday_runtime WHERE id='global'",
        )
      ).rows[0].payload;
      assert.equal(restored.exitStudies.length, 2);
      assert(
        stored.every(
          (r) =>
            r.comparisonRegisteredAt ===
            restored.exitComparisonStudy.registeredAt,
        ),
      );
      const broker = (
        await pool.query(
          "SELECT broker_payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].broker_payload;
      assert.deepEqual(broker.orders, []);
      assert.deepEqual(broker.executions, []);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
