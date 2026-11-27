import test from 'node:test';
import { attachBrokerState } from '../src/trading/broker-state-store.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  configureBrokerPaper,
  engageKillSwitch,
  planBrokerPaperOrder,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  recordBrokerPaperObservation,
  recordBrokerFill,
} from '../src/trading/broker-paper.mjs';
import { createBrokerPaperOrderRunner } from '../src/trading/broker-paper-orchestrator.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';
import { createPortfolioTradingReader } from '../src/trading/portfolio-view.mjs';

const now = Date.parse('2026-09-27T01:00:00Z');
const iso = (at) => new Date(at).toISOString();

void test(
  'PostgreSQL account failure captures an active lock wait before persistence while ledger and protection survive',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { createBrokerAccountRunner } =
      await import('../src/trading/broker-account-runner.mjs');
    const { createKisRequestScheduler } =
      await import('../src/trading/kis-request-scheduler.mjs');
    const { initializeMarketTrading } =
      await import('../src/trading/market-store.mjs');
    const { readBrokerState } =
      await import('../src/trading/broker-state-store.mjs');
    const schema = `diagnostic_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const options = {
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    };
    const pool = new pg.Pool(options),
      holder = new pg.Pool(options);
    const account = `diagnostic-lock-${randomUUID()}`;
    const holding = createKisRequestScheduler({ pool: holder, account });
    const waiting = createKisRequestScheduler({ pool, account });
    const records = [];
    let release,
      held,
      runner,
      sent = 0;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const immutable = (book) =>
      Object.fromEntries(
        [
          'orders',
          'executions',
          'accountBaselines',
          'baselineCorrections',
          'accountCosts',
          'brokerFillProgress',
        ].map((key) => [key, book[key]]),
      );
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const state = readyState('diagnostic');
      const { order } = planBrokerPaperOrder(
        state.brokerPaper,
        {
          session: 'diagnostic-fixture',
          accountId: 'paper-krw',
          strategyId: 'validated-strategy',
          symbol: '005930.KS',
          side: 'buy',
          market: 'KR',
          currency: 'KRW',
          signalAt: iso(now + 1000),
          quoteAt: iso(now + 1000),
          quantity: 1,
          orderType: 'limit',
          limitPrice: 80000,
        },
        now + 1000,
      );
      beginBrokerSubmission(state.brokerPaper, order.clientOrderId, now + 2000);
      acceptBrokerOrder(
        state.brokerPaper,
        order.clientOrderId,
        'diagnostic-broker-order',
        now + 3000,
      );
      recordBrokerFill(
        state.brokerPaper,
        order.clientOrderId,
        {
          executionId: 'diagnostic-fill',
          quantity: 1,
          price: 80000,
          fee: 0,
        },
        now + 4000,
      );
      await pool.query(
        "UPDATE paper_trading_sessions SET payload=$1::jsonb,broker_payload=$1::jsonb->'brokerPaper' WHERE id='market-v1'",
        [JSON.stringify(state)],
      );
      const before = JSON.stringify(
        immutable((await readBrokerState(pool)).brokerPaper),
      );
      held = holding.run(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
        {
          path: '/uapi/test/held',
          method: 'GET',
        },
      );
      while (!release) await pause(10);
      const started = performance.now();
      let clockOffset = 10000;
      runner = createBrokerAccountRunner(
        pool,
        {
          id: 'fixture',
          health: async () => ({}),
          requestBudget: () => waiting.status(),
          getQuote: async (input) =>
            input.market === 'US'
              ? {}
              : waiting.run(
                  () => {
                    sent += 1;
                    return {};
                  },
                  {
                    signal: input.signal,
                    priority: input.priority,
                    path: '/uapi/domestic-stock/v1/quotations/inquire-price',
                    method: 'GET',
                  },
                ),
        },
        {
          now: () =>
            now + clockOffset + Math.round(performance.now() - started),
          timeoutFor: (target) => (target.market === 'KR' ? 200 : 5000),
          cadenceFor: () => 0,
          refresh: async () => {},
          reportFailure: (record) =>
            records.push(JSON.parse(JSON.stringify(record))),
        },
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        runner();
        await runner.settled();
        const limit = performance.now() + 3000;
        while (waiting.status().pending && performance.now() < limit)
          await pause(10);
        assert.equal(waiting.status().pending, 0);
        if (attempt === 0) {
          runner();
          await runner.settled();
          assert.equal(
            records.length,
            1,
            'account reads back off after a timeout',
          );
          clockOffset += 10000;
        }
      }
      runner.stop();
      const book = (await readBrokerState(pool)).brokerPaper;
      assert.equal(records.length, 2);
      assert.ok(
        records.every((record) => record.activeRequest.phase === 'lock'),
      );
      assert.ok(
        records.every(
          (record) => record.errorCode === 'BROKER_ACCOUNT_DEADLINE',
        ),
      );
      assert.equal(
        book.readiness.accounts['paper-krw'].checkedAt,
        records[1].at,
      );
      assert.equal(book.readiness.accounts['paper-krw'].readReady, false);
      assert.equal(book.readiness.accounts['paper-usd'].readReady, true);
      assert.equal(book.killSwitches.accounts['paper-krw'].active, true);
      assert.equal(JSON.stringify(immutable(book)), before);
      assert.equal(sent, 0, 'timed-out lock waiters must never dispatch');
      const saved = JSON.stringify(records);
      release();
      await held;
      await waiting.run(
        () => {
          sent += 1;
        },
        { path: '/uapi/test/read', method: 'GET' },
      );
      assert.equal(sent, 1);
      assert.equal(
        JSON.stringify(records),
        saved,
        'captured evidence survives later scheduler updates',
      );
      assert.equal(waiting.status().minimumSpacingMs, 1200);
    } finally {
      runner?.stop();
      release?.();
      await held;
      await runner?.settled();
      await Promise.all([pool.end(), holder.end()]);
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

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
    policyVersion: 'hybrid-shadow-v6',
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
        provider: 'KIS Open API paper REST',
        brokerPaperEligible: true,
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
    const {
      initializeMarketTrading,
      commandBrokerPaper,
      refreshBrokerPaperState,
    } = await import('../src/trading/market-store.mjs');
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
        "UPDATE paper_trading_sessions SET payload=$1::jsonb,broker_payload=$1::jsonb->'brokerPaper' WHERE id=$2",
        [JSON.stringify(state), 'market-v1'],
      );
    const readState = async () =>
      attachBrokerState(
        (
          await pool.query(
            'SELECT payload,broker_payload,broker_context FROM paper_trading_sessions WHERE id=$1',
            ['market-v1'],
          )
        ).rows[0],
      );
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

      const experimental = readyState('experiment');
      experimental.status = 'running';
      experimental.config = { ...MARKET_CONFIG };
      experimental.hybridExperiment.autoPaperTrades = [];
      experimental.benchmarks = [
        {
          symbol: '^KS11',
          name: 'KOSPI',
          synthetic: false,
          state: 'ready',
          price: 3000,
          at: iso(now),
          receivedAt: iso(now),
          maxAgeSeconds: 120,
          sessionEnd: iso(now + 8 * 3_600_000),
          features: {
            sma20: 2900,
            sma60: 2800,
            return20: 2,
            realizedVol20: 20,
            dayChangePct: 1,
            asOf: '2026-09-26',
          },
        },
      ];
      Object.assign(experimental.instruments[0], {
        benchmark: '^KS11',
        price: 80000,
        receivedAt: iso(now),
        maxAgeSeconds: 90,
        entryUniverseAllowed: true,
        availableQuantity: 100,
        sessionEnd: iso(now + 8 * 3_600_000),
        indicators: { lastClose: 79000, sma60: 75000 },
        features: {
          atr14: 2000,
          averageTradingValue20: 2e9,
          extensionAtr: 1,
          sma20: 78000,
          sma60: 75000,
          return60: 5,
          return20: 4,
          asOf: '2026-09-26',
          atrPct: 2,
          realizedVol20: 20,
        },
      });
      await saveState(experimental);
      const activation = {
        action: 'broker_start_experiment',
        requestId: randomUUID(),
        actor: 'test',
        reason: 'isolated forward experiment',
      };
      await Promise.all([
        commandBrokerPaper(pool, activation, now),
        commandBrokerPaper(pool, activation, now),
      ]);
      let experimentSubmissions = 0;
      const experimentAdapter = fakeAdapter(async (order) => {
        experimentSubmissions += 1;
        assert.equal(order.quantity, 1);
        return {
          brokerOrderId: 'experiment-buy',
          market: 'KR',
          exchange: 'KRX',
        };
      });
      await Promise.all(
        Array.from({ length: 4 }, () =>
          createBrokerPaperOrderRunner(pool, experimentAdapter, {
            now: () => now,
          })(),
        ),
      );
      state = await readState();
      assert.equal(experimentSubmissions, 1);
      assert.equal(state.brokerPaper.experiment.trades.length, 1);
      assert.equal(state.hybridExperiment.autoPaperTrades.length, 0);
      await pool.end();
      pool = makePool();
      await createBrokerPaperOrderRunner(pool, experimentAdapter, {
        now: () => now,
      })();
      assert.equal(
        experimentSubmissions,
        1,
        'a restored broker experiment cannot duplicate its accepted entry',
      );

      const usNow = Date.now() - 90_000;
      state = await readState();
      recordBrokerPaperObservation(
        state.brokerPaper,
        {
          accountId: 'paper-usd',
          market: 'US',
          currency: 'USD',
          cash: 100_000,
          cashBasis: 'paper-buying-power',
          buyingPower: 100_000,
          positions: [],
          openOrders: [],
          executions: [],
          observedAt: usNow,
        },
        usNow,
      );
      establishBrokerPaperBaseline(
        state.brokerPaper,
        {
          accountId: 'paper-usd',
          actor: 'test',
          reason: 'empty US paper account',
        },
        usNow,
      );
      await saveState(state);
      await commandBrokerPaper(
        pool,
        { ...activation, requestId: randomUUID(), currency: 'USD' },
        usNow,
      );
      const readPortfolio = createPortfolioTradingReader(pool, async () => ({
        id: 'market-v1',
        status: 'running',
        orderCount: 0,
        accounts: [],
        positions: [],
        orders: [],
        instruments: [],
        updatedAt: iso(usNow),
        marketData: { checkedAt: iso(usNow) },
      }));
      const portfolio = (await readPortfolio()).accounts.find(
        (account) => account.id === 'kis-paper',
      );
      assert.equal(portfolio.experiments.KRW.startedAt, iso(now));
      assert.equal(portfolio.experiments.USD.startedAt, iso(usNow));
      assert.equal(portfolio.experiments.USD.enabled, true);
      assert.equal(portfolio.experiments.USD.initialEquity, 100_000);
      assert.equal(portfolio.experiments.USD.pnl, 0);
      assert.equal(portfolio.experiments.USD.pendingOrders, 0);
      assert.notEqual(portfolio.experiments.USD.lastDecision.status, 'blocked');
      assert.equal(
        portfolio.books.find((book) => book.currency === 'USD').buyingPower,
        100_000,
      );

      // Operational budget review must survive DB reloads and the narrow SQL
      // portfolio projection, without certifying cash or erasing the baseline.
      state = await readState();
      const b = state.brokerPaper;
      b.readiness.adapterId = 'kis-paper-v1';
      const { order: usOrder } = planBrokerPaperOrder(
        b,
        {
          session: 'db-us',
          accountId: 'paper-usd',
          strategyId: b.usExperiment.strategyId,
          symbol: 'AAPL',
          side: 'buy',
          market: 'US',
          currency: 'USD',
          leg: 'entry',
          sourceTradeId: 'db-us-fill',
          signalAt: iso(usNow + 1000),
          quoteAt: iso(usNow + 1000),
          quantity: 1,
          orderType: 'limit',
          limitPrice: 331.42,
        },
        usNow + 1000,
      );
      beginBrokerSubmission(b, usOrder.clientOrderId, usNow + 2000);
      acceptBrokerOrder(b, usOrder.clientOrderId, '0000033123', usNow + 3000);
      engageKillSwitch(
        b,
        {
          scope: 'account',
          id: 'paper-usd',
          actor: 'system',
          reason: 'historical reconciliation halt',
        },
        usNow + 3000,
      );
      await saveState(state);
      const usAdapter = fakeAdapter(async () => {
        throw new Error('no order POST expected');
      });
      usAdapter.getAccount = async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          cash: 99665.27,
          checkedAt: iso(input.at + 15),
          cashBasis: 'paper-buying-power',
          buyingPower: 99665.27,
          positions: [
            {
              symbol: 'AAPL',
              quantity: 1,
              marketValue: 333.69,
              averagePrice: 331.42,
              currentPrice: 333.69,
            },
          ],
        };
      };
      usAdapter.listOpenOrders = async () => [];
      usAdapter.listExecutions = async () => [
        {
          executionId: 'db-us-fill-1',
          sourceExecutionId: 'db-us-fill-1',
          brokerOrderId: '33123',
          symbol: 'AAPL',
          side: 'buy',
          quantity: 1,
          price: 331.42,
          fee: 0,
          at: iso(usNow + 4000),
          orderAt: iso(usNow + 3000),
        },
      ];
      for (const offset of [7000, 17000, 27000]) {
        await refreshBrokerPaperState(pool, usAdapter, usNow + offset, {
          accounts: [
            {
              accountId: 'paper-usd',
              market: 'US',
              currency: 'USD',
              exchange: 'NASD',
            },
          ],
        });
        await pool.end();
        pool = makePool();
      }
      const release = {
        action: 'broker_release_kill_switch',
        requestId: randomUUID(),
        scope: 'account',
        targetId: 'paper-usd',
        actor: 'test',
        reason:
          'user-authorized limited paper continuation with unverified cash',
      };
      await Promise.all(
        Array.from({ length: 4 }, () =>
          commandBrokerPaper(pool, release, usNow + 28000),
        ),
      );
      const restored = await readState();
      assert.equal(
        restored.brokerPaper.reconciliation['paper-usd'].status,
        'operational',
      );
      assert.equal(
        restored.brokerPaper.killSwitches.accounts['paper-usd'].active,
        false,
      );
      assert.equal(
        restored.brokerPaper.accountBaselines['paper-usd'].cash,
        100000,
      );
      assert.equal(restored.brokerPaper.executions.length, 1);
      assert.equal(
        restored.brokerPaper.audit.filter(
          (e) => e.type === 'kill_switch_released' && e.id === 'paper-usd',
        ).length,
        1,
      );
      const reviewedPortfolio = createPortfolioTradingReader(
        pool,
        async () => ({
          id: 'market-v1',
          status: 'running',
          orderCount: 0,
          accounts: [],
          positions: [],
          orders: [],
          instruments: [],
          updatedAt: iso(usNow + 27000),
          marketData: { checkedAt: iso(usNow + 27000) },
        }),
      );
      const reviewedAccount = (await reviewedPortfolio()).accounts.find(
        (a) => a.id === 'kis-paper',
      );
      const reviewedBook = reviewedAccount.books.find(
        (b) => b.currency === 'USD',
      );
      assert.equal(reviewedBook.cashReview.confirmed, true);
      assert.equal(
        reviewedBook.executionReady,
        true,
        'SQL projection must include the durable budget review',
      );
      assert.equal(reviewedBook.pnl, null);
      assert.equal(reviewedBook.fees, null);
      assert.equal(reviewedBook.budgetPnl, -1.04);
      assert.equal(reviewedAccount.experiments.USD.pnl, null);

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
