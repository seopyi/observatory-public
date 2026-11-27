import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditIntradayTrades,
  summarizeIntradayPairs,
  INTRADAY_COMPARISON,
} from '../src/trading/intraday-validation.mjs';
import { readIntradayValidation } from '../src/trading/intraday-validation.mjs';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const at = Date.parse('2026-11-09T01:00:00Z');
const iso = (v) => new Date(v).toISOString();
function pair(id = 'pair') {
  const common = {
    pairId: id,
    symbol: '123456.KQ',
    currency: 'KRW',
    strategyId: 'intraday-vwap-reclaim',
    policyVersion: 'v5',
    configurationKey: 'frozen',
    sessionDate: '2026-11-09',
    signalAt: iso(at),
    barAt: iso(at - 60000),
    holdingMinutes: 20,
    cohort: 'exact',
    plan: {
      entryPrice: 1000,
      stopPrice: 990,
      targetPrice: 1020,
      riskPerShare: 15,
      cost: { feeBps: 5, sellTaxBps: 20, slippageBps: 10, basis: 'assumed' },
    },
    outcome: {
      status: 'closed',
      netR: -0.5,
      exitAt: iso(at + 120000),
      exitPrice: 995,
      actualBrokerFill: false,
    },
  };
  return ['relaxed', 'conservative'].map((variant) => ({
    ...structuredClone(common),
    id: `${id}:${variant}`,
    variant,
    accepted: variant === 'relaxed',
  }));
}
void test('paired comparison counts a shared opportunity once, includes rejected outcomes and isolates policy, market and registration', () => {
  const xs = pair();
  const win = pair('win');
  for (const o of win) {
    o.outcome.netR = 2;
    o.accepted = true;
  }
  const prospective = pair('future');
  for (const o of prospective) {
    o.comparisonVersion = INTRADAY_COMPARISON;
    o.comparisonRegisteredAt = iso(at - 1000);
  }
  const result = summarizeIntradayPairs(
    [...xs, ...win, ...prospective],
    at + 600000,
  );
  const old = result.groups.find((g) => !g.prospective),
    future = result.groups.find((g) => g.prospective);
  assert.equal(old.matchedClosed, 2);
  assert.equal(old.sessions, 1);
  assert.equal(old.control.sumNetR, 1.5);
  assert.equal(old.candidate.sumNetR, 2);
  assert.equal(old.meanPairedDeltaR, 0.25);
  assert.equal(future.matchedClosed, 1);
  assert.equal(result.actualBrokerFills, false);
  assert.equal(result.automaticPromotion, false);
});
void test('gaps, mismatched inputs, duplicate variants, unknown costs and future results cannot create performance evidence', () => {
  const xs = [];
  for (const [id, mutate] of [
    [
      'gap',
      (p) => {
        p[1].outcome.status = 'data_gap';
      },
    ],
    [
      'price',
      (p) => {
        p[1].plan.entryPrice++;
      },
    ],
    [
      'cost',
      (p) => {
        p[1].plan.cost.feeBps++;
      },
    ],
    [
      'result',
      (p) => {
        p[1].outcome.netR++;
      },
    ],
    [
      'future',
      (p) => {
        p[1].outcome.exitAt = iso(at + 900000);
      },
    ],
    [
      'open',
      (p) => {
        for (const o of p) o.outcome.status = 'open';
      },
    ],
    [
      'duplicate',
      (p) => {
        p.push(structuredClone(p[0]));
      },
    ],
  ]) {
    const p = pair(id);
    mutate(p);
    xs.push(...p);
  }
  const g = summarizeIntradayPairs(xs, at + 600000).groups[0];
  assert.equal(g.matchedClosed, 0);
  assert.equal(g.dataGaps, 1);
  assert.equal(g.pending, 1);
  assert.equal(g.invalidPairs, 5);
  assert.equal(g.meanPairedDeltaR, null);
});
function trade() {
  return {
    id: 't',
    status: 'closed',
    currency: 'KRW',
    symbol: '123456.KQ',
    sessionDate: '2026-11-09',
    policyVersion: 'v5',
    configurationKey: 'frozen',
    strategyId: 'intraday-vwap-reclaim',
    signalAt: iso(at),
    plan: {
      stopPrice: 990,
      targetPrice: 1020,
      cost: { feeBps: 5, sellTaxBps: 20 },
    },
    signalEvidence: {
      barAt: iso(at - 60000),
      triggerPrice: 999,
      plan: { targetPrice: 1020 },
    },
    outcome: { exitKind: 'stop', requestedAt: iso(at + 60000) },
    orders: [
      {
        clientOrderId: 'buy',
        leg: 'entry',
        createdAt: iso(at),
        riskSnapshot: { brokerQuotePrice: 1000 },
      },
      {
        clientOrderId: 'sell',
        leg: 'exit',
        createdAt: iso(at + 62000),
        history: [{ from: 'unknown', to: 'filled' }],
      },
    ],
    executions: [
      {
        executionId: 'b',
        clientOrderId: 'buy',
        price: 1000,
        quantity: 1,
        fee: 0,
        at: iso(at + 5000),
      },
      {
        executionId: 's',
        clientOrderId: 'sell',
        price: 987,
        quantity: 1,
        fee: 0,
        at: iso(at + 70000),
      },
    ],
  };
}
void test('loss audit uses attributed fills, frozen costs and signal evidence, with honest fill observation latency', () => {
  const t = trade(),
    r = auditIntradayTrades([t], [], at + 600000).rows[0];
  assert.equal(r.grossPnl, -13);
  assert.equal(r.estimatedNetPnl, -15.9675);
  assert.equal(r.stopOvershootPerShare, 3);
  assert.equal(r.triggerHeldAtSubmission, true);
  assert.equal(r.requestToSubmitMs, 2000);
  assert.equal(r.submitToFillObservedMs, 8000);
  assert.equal(r.cancelFillRace, true);
  assert.equal(r.actualAllInCostsVerified, false);
  const duplicate = trade();
  duplicate.executions.push(structuredClone(duplicate.executions[0]));
  assert.equal(
    auditIntradayTrades([duplicate], [], at + 600000).excluded.length,
    1,
  );
  const partial = trade();
  partial.executions[1].quantity = 0.5;
  assert.equal(auditIntradayTrades([partial], [], at + 600000).rows.length, 0);
});

void test(
  'PostgreSQL validation reads persisted paired records and fills without altering either ledger',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const schema = `validation_${randomUUID().replaceAll('-', '')}`;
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
      for (const o of pair())
        await pool.query(
          `INSERT INTO intraday_observations
        (id,policy_version,configuration_key,symbol,session_date,payload) VALUES($1,$2,$3,$4,$5,$6)`,
          [
            o.id,
            o.policyVersion,
            o.configurationKey,
            o.symbol,
            o.sessionDate,
            JSON.stringify(o),
          ],
        );
      const t = trade();
      t.sourceObservationId = 'pair:relaxed';
      await pool.query(
        `INSERT INTO intraday_broker_trades
        (id,strategy_id,policy_version,configuration_key,session_date,currency,payload) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          t.id,
          t.strategyId,
          t.policyVersion,
          t.configurationKey,
          t.sessionDate,
          t.currency,
          JSON.stringify(t),
        ],
      );
      const before = (
        await pool.query('SELECT payload FROM intraday_broker_trades')
      ).rows;
      const result = await readIntradayValidation(pool, at + 600000);
      assert.equal(result.tradeAudit.rows.length, 1);
      assert.equal(result.pairedComparison.groups[0].matchedClosed, 1);
      assert.deepEqual(
        (await pool.query('SELECT payload FROM intraday_broker_trades')).rows,
        before,
      );
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
