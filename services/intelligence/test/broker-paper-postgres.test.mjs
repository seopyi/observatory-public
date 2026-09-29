import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  configureBrokerPaper,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  recordBrokerPaperObservation,
} from '../src/trading/broker-paper.mjs';
import { createBrokerPaperOrderRunner } from '../src/trading/broker-paper-orchestrator.mjs';

const now = Date.parse('2026-09-27T01:00:00Z');
const iso = (at) => new Date(at).toISOString();

function readyState(signalKey = 'signal-1') {
  const book = createBrokerPaperBook({ now });
  configureBrokerPaper(
    book,
    {
      adapterId: 'postgres-fake-paper',
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
      accountReadReady: true,
    },
    now,
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 1_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    book,
    {
      accountId: 'paper-krw',
      actor: 'postgres-test-operator',
      reason: 'isolated empty paper account',
    },
    now,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: 'paper-krw',
      internal: { cash: 1_000_000, positions: [], openOrders: [] },
      broker: { cash: 1_000_000, positions: [], openOrders: [] },
    },
    now,
  );
  const trade = {
    id: `market:auto-paper:${signalKey}`,
    signalKey,
    symbol: '005930.KS',
    name: '삼성전자',
    currency: 'KRW',
    market: '한국',
    sessionDate: '2026-09-27',
    strategyId: 'validated-strategy',
    policyVersion: 'hybrid-shadow-v3',
    configurationKey: 'config-a',
    status: 'open',
    filledAt: iso(now - 60_000),
    quantity: 10,
    plan: {
      entryPrice: 80_000,
      stopPrice: 75_000,
      targetPrice: 90_000,
      initialRisk: 5_000,
      riskPerShare: 5_000,
      maxQuantity: 10,
      cost: { feeBps: 0, sellTaxBps: 0, slippageBps: 0 },
    },
    outcome: { status: 'open' },
  };
  return {
    id: 'market-v1',
    config: {
      riskPerTradePct: 0.5,
      maxPortfolioRiskPct: 1.5,
      dailyLossPct: 2,
      allocationPct: 10,
      feeBps: 5,
    },
    brokerPaper: book,
    hybridExperiment: { autoPaperTrades: [trade] },
    instruments: [
      {
        symbol: trade.symbol,
        currency: trade.currency,
        market: trade.market,
        exchangeCodes: ['KSC'],
        state: 'ready',
        tradable: true,
        at: iso(now),
        eventRisk: { status: 'clear' },
        assessment: {
          decisionRoute: {
            route: 'AUTO_PAPER',
            strategyId: trade.strategyId,
            policyVersion: trade.policyVersion,
            configurationKey: trade.configurationKey,
          },
        },
      },
    ],
  };
}

function fakeAdapter(submitOrder) {
  return {
    environment: 'paper',
    getMarketStatus: async () => ({ verified: true, open: true }),
    getQuote: async () => ({
      symbol: '005930.KS',
      market: 'KR',
      exchange: 'KRX',
      currency: 'KRW',
      price: 80_000,
      at: iso(now),
      approvedForPaper: true,
    }),
    getAccount: async () => ({}),
    submitOrder,
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => null,
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
}

void test(
  'PostgreSQL broker paper: one durable submit, restart idempotency and ambiguous response lock',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeMarketTrading } =
      await import('../src/trading/market-store.mjs');
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, 'DATABASE_URL is required');
    const schema = `broker_test_${randomUUID().replaceAll('-', '')}`;
    assert.match(schema, /^broker_test_[a-f0-9]+$/);
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const makePool = () =>
      new pg.Pool({
        connectionString: databaseUrl,
        max: 10,
        options: `-c search_path=${schema}`,
      });
    let pool = makePool();
    const saveState = async (state) =>
      pool.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb WHERE id=$2',
        [JSON.stringify(state), 'market-v1'],
      );
    const readState = async () =>
      (
        await pool.query(
          'SELECT payload FROM paper_trading_sessions WHERE id=$1',
          ['market-v1'],
        )
      ).rows[0].payload;
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      await saveState(readyState());

      let submissions = 0;
      const acceptedAdapter = fakeAdapter(async (order) => {
        submissions += 1;
        return {
          brokerOrderId: 'kis-order-1',
          brokerOrgNo: '91234',
          market: order.market,
          exchange: order.exchange,
        };
      });
      const runners = Array.from({ length: 8 }, () =>
        createBrokerPaperOrderRunner(pool, acceptedAdapter, { now: () => now }),
      );
      await Promise.all(runners.map((run) => run()));
      let state = await readState();
      assert.equal(submissions, 1);
      assert.equal(state.brokerPaper.orders.length, 1);
      assert.equal(state.brokerPaper.orders[0].state, 'accepted');
      assert.equal(
        state.hybridExperiment.autoPaperTrades[0].brokerPaper.entryOrderId,
        state.brokerPaper.orders[0].clientOrderId,
      );

      await pool.end();
      pool = makePool();
      await createBrokerPaperOrderRunner(pool, acceptedAdapter, {
        now: () => now,
      })();
      assert.equal(
        submissions,
        1,
        'restart must not submit the accepted order again',
      );

      await saveState(readyState('lost-response'));
      let ambiguousSubmissions = 0;
      const ambiguousAdapter = fakeAdapter(async () => {
        ambiguousSubmissions += 1;
        const error = new Error('KIS 주문 응답을 확인하지 못했습니다.');
        error.lookupRequired = true;
        throw error;
      });
      await createBrokerPaperOrderRunner(pool, ambiguousAdapter, {
        now: () => now,
      })();
      state = await readState();
      assert.equal(ambiguousSubmissions, 1);
      assert.equal(state.brokerPaper.orders[0].state, 'unknown');
      assert.equal(
        state.brokerPaper.killSwitches.accounts['paper-krw'].active,
        true,
      );

      await pool.end();
      pool = makePool();
      await createBrokerPaperOrderRunner(pool, ambiguousAdapter, {
        now: () => now,
      })();
      assert.equal(
        ambiguousSubmissions,
        1,
        'ambiguous response must remain locked after restart and never retry',
      );
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
