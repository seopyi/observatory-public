import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBrokerPaperBook,
  configureBrokerPaper,
  recordBrokerPaperObservation,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  planBrokerPaperOrder,
  beginBrokerSubmission,
  acceptBrokerOrder,
  recordBrokerFill,
  engageKillSwitch,
} from '../src/trading/broker-paper.mjs';
import {
  startBrokerPositions,
  syncBrokerPositions,
  positionTrades,
  positionBudget,
  positionCollectionAssets,
  brokerPositionEntryBlockers,
} from '../src/trading/broker-positions.mjs';
import {
  selectBrokerPaperOperation,
  buildBrokerPaperIntent,
} from '../src/trading/broker-paper-orchestrator.mjs';
import { assessFinancials } from '../src/trading/financial-assessment.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';
import { createKisMarketProvider } from '../src/trading/kis-market-data.mjs';
import { marketFeatures } from '../src/trading/features.mjs';
import {
  startBrokerIntraday,
  brokerIntradayEntryBlockers,
} from '../src/trading/broker-intraday.mjs';
import {
  validateBrokerPaperCommand,
  brokerPaperCommandSignature,
} from '../src/trading/market-store.mjs';

const now = Date.parse('2026-11-03T01:00:00Z');
const iso = (n) => new Date(n).toISOString();
function state() {
  const b = createBrokerPaperBook({ now });
  configureBrokerPaper(
    b,
    {
      adapterId: 'test',
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
      accountReadReady: true,
    },
    now,
  );
  recordBrokerPaperObservation(
    b,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 1e7,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    b,
    { accountId: 'paper-krw', actor: 'test', reason: 'empty' },
    now,
  );
  reconcileBrokerAccount(
    b,
    {
      accountId: 'paper-krw',
      internal: { cash: 1e7, positions: [], openOrders: [] },
      broker: { cash: 1e7, positions: [], openOrders: [] },
    },
    now,
  );
  const quote = {
    synthetic: false,
    state: 'ready',
    at: iso(now),
    receivedAt: iso(now),
    maxAgeSeconds: 120,
    sessionEnd: '2026-11-03T06:30:00Z',
  };
  const features = {
    asOf: '2026-11-02',
    sma20: 9900,
    sma60: 9500,
    sma200: 9000,
    previousSma200: 8990,
    previousClose: 9900,
    return20: 6,
    return60: 12,
    atr14: 200,
    averageTradingValue20: 2e9,
    extensionAtr: 0.5,
    realizedVol20: 20,
    dayChangePct: 1,
  };
  return {
    status: 'running',
    config: { ...MARKET_CONFIG },
    brokerPaper: b,
    hybridExperiment: { autoPaperTrades: [] },
    instruments: Array.from({ length: 8 }, (_, i) => ({
      ...quote,
      symbol: `12345${i}.KS`,
      name: `주식 ${i}`,
      currency: 'KRW',
      market: '한국',
      exchange: 'KSC',
      benchmark: '^KS11',
      provider: 'KIS Open API paper REST',
      brokerPositionCandidate: true,
      price: 10000,
      tradable: true,
      brokerPaperEligible: true,
      entryUniverseAllowed: true,
      availableQuantity: 100,
      features: { ...features },
      financialAssessment: assessFinancials(
        {
          id: 'fixture',
          knownAt: iso(now),
          checkedAt: iso(now),
          coverageStatus: 'connected',
          period: { start: '2026-01-01', end: '2026-06-30' },
          unit: 'KRW',
          scope: 'consolidated',
          revenue: { current: 120, previous: 100 },
          operatingIncome: { current: 20, previous: 10 },
          operatingCashFlow: 25,
          assets: 200,
          liabilities: 80,
          equity: 120,
        },
        now,
      ),
      eventRisk: { status: 'clear' },
      indicators: { lastClose: 9950, volumeRatio: 1.2, historyCount: 252 },
    })),
    benchmarks: [
      {
        ...quote,
        symbol: '^KS11',
        price: 3000,
        features: {
          ...features,
          sma20: 2900,
          sma60: 2800,
          sma200: 2600,
          return20: 2,
          return60: 5,
        },
      },
    ],
  };
}
function start(s) {
  return startBrokerPositions(
    s,
    { actor: 'owner', reason: 'three horizons' },
    now,
  );
}
function quote(s, symbol, time = now, price = 10000) {
  return {
    symbol,
    market: 'KR',
    currency: 'KRW',
    exchange: 'KRX',
    approvedForPaper: true,
    regularSession: true,
    tradable: true,
    availableQuantity: 100,
    price,
    at: iso(time),
    referencePrice: 9950,
  };
}
function fill(s, operation, time = now, price = 10000) {
  const intent = buildBrokerPaperIntent(
    s,
    operation,
    quote(s, operation.symbol, time, price),
    time,
  );
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, time);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, time);
  acceptBrokerOrder(
    s.brokerPaper,
    order.clientOrderId,
    `broker-${s.brokerPaper.orders.length}`,
    time,
  );
  recordBrokerFill(
    s.brokerPaper,
    order.clientOrderId,
    {
      executionId: `fill-${s.brokerPaper.orders.length}`,
      quantity: 1,
      price,
      fee: 1,
    },
    time,
  );
  return order;
}

void test('parallel sleeves preserve legacy ledgers, freeze independent budgets and are idempotent after restart', () => {
  const s = state();
  s.brokerPaper.intraday = {
    enabled: true,
    trades: [],
    budgets: { KRW: { capital: 500000 } },
  };
  s.brokerPaper.experiment = { entriesEnabled: false, trades: [{ id: 'old' }] };
  const before = JSON.stringify(s.brokerPaper.intraday);
  const r = start(s);
  assert.equal(r.sleeves.swing.capital, 500000);
  assert.equal(r.sleeves.longterm.capital, 500000);
  assert.equal(JSON.stringify(s.brokerPaper.intraday), before);
  assert.deepEqual(s.brokerPaper.experiment.trades, [{ id: 'old' }]);
  s.config.riskPerTradePct = 100;
  assert.equal(r.sleeves.swing.config.riskPerTradePct, 0.025);
  const restored = JSON.parse(JSON.stringify(s));
  assert.deepEqual(start(restored), r);
});

void test('two slots per horizon reserve distinct stocks and produce one-share broker intents after restart', () => {
  const s = state();
  const r = start(s);
  syncBrokerPositions(s, now);
  assert.equal(r.sleeves.swing.trades.length, 2);
  assert.equal(r.sleeves.longterm.trades.length, 2);
  assert.equal(
    new Set(positionTrades(s.brokerPaper).map((t) => t.symbol)).size,
    4,
  );
  const restored = JSON.parse(JSON.stringify(s));
  const op = selectBrokerPaperOperation(restored, now);
  assert.equal(op.leg, 'entry');
  assert.equal(
    buildBrokerPaperIntent(restored, op, quote(restored, op.symbol), now)
      .quantity,
    1,
  );
  assert.equal(positionTrades(restored.brokerPaper).length, 4);
  assert.equal(restored.hybridExperiment.autoPaperTrades.length, 0);
});

void test('financial inputs gate new entries while technical-only paired decisions and intraday transition history remain observable', () => {
  const s = state(),
    r = start(s);
  for (const i of s.instruments) delete i.financialAssessment;
  syncBrokerPositions(s, now);
  assert.equal(positionTrades(s.brokerPaper).length, 0);
  assert(r.studies.length > 0);
  assert(r.studies.every((o) => !o.enhancedAccepted));
  const sleeve = r.sleeves.swing,
    first = sleeve.decisionEvents[0];
  assert(first.sessionOpen);
  assert(first.reasons.includes('실적 성장과 영업흑자'));
  s.instruments[0].eventRisk.status = 'blocked';
  syncBrokerPositions(s, now + 1000);
  assert(sleeve.decisionEvents.some((d) => d.id === first.id));
  assert(
    sleeve.decisionEvents.some(
      (d) => d.symbol === first.symbol && d.reasons.includes('뉴스·공시 확인'),
    ),
  );
});

void test('policy migration retains actual fills and frozen open-position exits while changing only the cohort of new signals', () => {
  const s = state(),
    r = start(s);
  syncBrokerPositions(s, now);
  const op = selectBrokerPaperOperation(s, now);
  fill(s, op, now, 10000);
  syncBrokerPositions(s, now);
  const t = positionTrades(s.brokerPaper).find((t) => t.filledAt),
    plan = structuredClone(t.plan),
    fills = structuredClone(s.brokerPaper.executions);
  r.policyVersion = 'kis-multi-horizon-v1';
  const oldKey = r.configurationKey;
  syncBrokerPositions(s, now + 1000);
  assert.equal(r.policyVersion, 'kis-multi-horizon-v2');
  assert.notEqual(r.configurationKey, oldKey);
  assert.deepEqual(t.plan, plan);
  assert.equal(t.status, 'open');
  assert.deepEqual(s.brokerPaper.executions, fills);
});

void test('only broker fills open and close positions; overnight sleeves ignore intraday time and session exits', () => {
  const s = state();
  const r = start(s);
  const op = selectBrokerPaperOperation(s, now);
  const trade = positionTrades(s.brokerPaper).find((t) => t.id === op.tradeId);
  fill(s, op);
  syncBrokerPositions(s, now + 1000);
  assert.equal(trade.status, 'open');
  syncBrokerPositions(s, Date.parse('2026-11-03T06:25:00Z'));
  assert.equal(trade.status, 'open');
  const other = structuredClone(r.sleeves.longterm.budget);
  const later = now + 60000;
  const instrument = s.instruments.find((i) => i.symbol === trade.symbol);
  instrument.price = 9500;
  instrument.at = iso(later);
  instrument.receivedAt = iso(later);
  s.brokerPaper.observations['paper-krw'].observedAt = iso(later);
  const exit = selectBrokerPaperOperation(s, later);
  assert.equal(exit.leg, 'exit');
  assert.equal(exit.tradeId, trade.id);
  fill(s, exit, later, 9500);
  syncBrokerPositions(s, later);
  assert.equal(trade.status, 'closed');
  assert.equal(
    positionBudget(s.brokerPaper, r.sleeves.swing, s.instruments, later).cash,
    499498,
  );
  assert.equal(r.sleeves.longterm.budget.pnl, other.pnl);
});

void test('a pending unfilled position survives until its broker order deadline and never becomes a fictitious holding', () => {
  const s = state();
  start(s);
  const op = selectBrokerPaperOperation(s, now);
  const intent = buildBrokerPaperIntent(s, op, quote(s, op.symbol), now);
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, now);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(s.brokerPaper, order.clientOrderId, 'accepted', now);
  const t = positionTrades(s.brokerPaper).find((x) => x.id === op.tradeId);
  // Other sleeves may still enter; this order must neither be cancelled nor resubmitted.
  const next = selectBrokerPaperOperation(s, now + 30000);
  assert.notEqual(next?.kind, 'cancel');
  assert.notEqual(next?.tradeId, op.tradeId);
  assert.equal(t.status, 'awaiting_entry');
  assert.equal(t.filledAt, undefined);
  assert.ok(
    positionBudget(
      s.brokerPaper,
      s.brokerPaper.positionStrategies.sleeves.swing,
    ).reservedCash > 0,
  );
  assert.equal(
    selectBrokerPaperOperation(s, now + 121000).clientOrderId,
    order.clientOrderId,
  );
});

void test('missing long history, stale indices, event blocks and kill switches remain visible without weakening gates', () => {
  for (const mutate of [
    (s) => {
      s.instruments.forEach((i) => {
        i.indicators.historyCount = 65;
        i.features.sma200 = null;
      });
    },
    (s) => {
      s.benchmarks[0].at = iso(now - 180000);
    },
    (s) => {
      s.instruments.forEach((i) => {
        i.eventRisk.status = 'blocked';
      });
    },
    (s) => {
      engageKillSwitch(
        s.brokerPaper,
        { scope: 'account', id: 'paper-krw', actor: 'test', reason: 'halt' },
        now,
      );
    },
  ]) {
    const s = state();
    start(s);
    mutate(s);
    syncBrokerPositions(s, now);
    assert.equal(
      s.brokerPaper.positionStrategies.sleeves.longterm.trades.length,
      0,
    );
    assert.ok(
      s.brokerPaper.positionStrategies.sleeves.longterm.lastDecision.reasons
        .length > 0,
    );
  }
});

void test('fresh execution quote rechecks long-term trigger and refuses cash belonging to another sleeve', () => {
  const s = state();
  const r = start(s);
  syncBrokerPositions(s, now);
  const trade = r.sleeves.longterm.trades[0];
  const instrument = s.instruments.find((i) => i.symbol === trade.symbol);
  assert.ok(
    brokerPositionEntryBlockers(s, trade, { ...instrument, price: 9000 }, now)
      .length,
  );
  const op = {
    kind: 'quote',
    leg: 'entry',
    tradeId: trade.id,
    symbol: trade.symbol,
    market: 'KR',
    currency: 'KRW',
    accountId: 'paper-krw',
    exchange: 'KRX',
  };
  assert.throws(() =>
    buildBrokerPaperIntent(s, op, quote(s, trade.symbol, now, 9000), now),
  );
  r.sleeves.longterm.capital = 1;
  assert.ok(
    brokerPositionEntryBlockers(s, trade, instrument, now).includes(
      '전략 배정 현금 부족',
    ),
  );
});

void test('daily closes, not live noise, trigger long-term trend exits and the maximum hold stays frozen', () => {
  const s = state();
  const r = start(s);
  syncBrokerPositions(s, now);
  const t = r.sleeves.longterm.trades[0];
  const op = {
    kind: 'quote',
    leg: 'entry',
    tradeId: t.id,
    symbol: t.symbol,
    market: 'KR',
    accountId: 'paper-krw',
    exchange: 'KRX',
  };
  fill(s, op);
  syncBrokerPositions(s, now);
  const q = s.instruments.find((i) => i.symbol === t.symbol);
  q.features.sma200 = 10100;
  q.features.previousSma200 = 10100;
  q.indicators.lastClose = 10200;
  syncBrokerPositions(s, now);
  assert.equal(t.status, 'open');
  q.indicators.lastClose = 10000;
  q.features.previousClose = 10000;
  syncBrokerPositions(s, now);
  assert.equal(t.status, 'exiting');
  assert.match(t.outcome.exitKind, /2일 연속/);
  assert.equal(t.exitPolicy.maxHoldingDays, 365);
});

void test('bounded rotation uses approved KIS data and retains held stocks after universe removal', () => {
  const s = state();
  start(s);
  const assets = positionCollectionAssets(s.instruments, s, now);
  assert.equal(assets.filter((i) => i.brokerPositionCandidate).length, 4);
  const clean = s.instruments.map(
    ({ brokerPositionCandidate: _ignored, ...i }) => i,
  );
  const selected = positionCollectionAssets(clean, s, now);
  assert.equal(selected.filter((i) => i.brokerPositionCandidate).length, 4);
  const provider = createKisMarketProvider({ adapter: {} });
  assert.equal(
    provider.supports(selected.find((i) => i.brokerPositionCandidate)),
    true,
  );
  syncBrokerPositions(s, now);
  const held = positionTrades(s.brokerPaper)[0];
  assert.ok(
    positionCollectionAssets([], s, now).some(
      (i) => i.symbol === held.symbol && i.brokerPositionCandidate,
    ),
  );
});

void test('previous 200-day average uses only the prior completed daily window and missing history stays unknown', () => {
  const bars = Array.from({ length: 201 }, (_, i) => ({
    date: `d${i}`,
    adjustedClose: 100 + i,
    close: 100 + i,
    high: 101 + i,
    low: 99 + i,
    volume: 10000,
  }));
  const f = marketFeatures(bars, 300);
  assert.equal(f.sma200, 200.5);
  assert.equal(f.previousSma200, 199.5);
  assert.equal(marketFeatures(bars.slice(-200), 300).previousSma200, null);
});

void test('parallel start command is validated and signed; unknown fields and currency overrides cannot widen scope', () => {
  const command = {
    action: 'broker_start_positions',
    requestId: '00000000-0000-4000-8000-000000000001',
    actor: 'owner',
    reason: '병행',
  };
  assert.equal(validateBrokerPaperCommand(command), true);
  assert.equal(brokerPaperCommandSignature(command).length, 64);
  assert.throws(() =>
    validateBrokerPaperCommand({ ...command, currency: 'USD' }),
  );
});

void test('swing holdings do not occupy intraday slots but still block duplicate ownership of the same stock', () => {
  const s = state();
  startBrokerIntraday(s, { actor: 'owner', reason: 'intraday' }, now);
  start(s);
  const first = selectBrokerPaperOperation(s, now);
  fill(s, first);
  const second = selectBrokerPaperOperation(s, now);
  fill(s, second);
  syncBrokerPositions(s, now);
  s.brokerPaper.observations['paper-krw'].positions = [
    first.symbol,
    second.symbol,
  ].map((symbol) => ({ symbol, quantity: 1 }));
  const trade = {
    id: 'intraday-new',
    origin: 'broker-intraday',
    currency: 'KRW',
    strategyId: 'intraday-vwap-reclaim',
    status: 'awaiting_entry',
    symbol: '999999.KQ',
    expiresAt: iso(now + 60000),
    outcome: { status: 'open' },
    plan: {
      entryPrice: 10000,
      stopPrice: 9900,
      targetPrice: 10200,
      cost: { feeBps: 5, slippageBps: 10, sellTaxBps: 20 },
    },
  };
  assert.equal(
    brokerIntradayEntryBlockers(s, trade, {}, now).includes(
      'account_position_limit',
    ),
    false,
  );
  trade.symbol = first.symbol;
  assert.equal(
    brokerIntradayEntryBlockers(s, trade, {}, now).includes('existing_symbol'),
    true,
  );
});

void test(
  'PostgreSQL parallel activation, signals, real-fill attribution and restart preserve all prior accounts',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { randomUUID } = await import('node:crypto');
    const { readFile } = await import('node:fs/promises');
    const { initializeMarketTrading, commandBrokerPaper } =
      await import('../src/trading/market-store.mjs');
    const { withTransaction } = await import('../src/db.mjs');
    const { readBrokerState, persistBrokerState } =
      await import('../src/trading/broker-state-store.mjs');
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const schema = `positions_${randomUUID().replaceAll('-', '')}`;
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
      const fixture = state();
      await pool.query(
        "UPDATE paper_trading_sessions SET broker_payload=$1::jsonb,broker_context=$2::jsonb WHERE id='market-v1'",
        [JSON.stringify(fixture.brokerPaper), JSON.stringify(fixture)],
      );
      const virtualBefore = (
        await pool.query(
          "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
        )
      ).rows[0].payload;
      const command = {
        action: 'broker_start_positions',
        actor: 'owner',
        reason: 'parallel',
        requestId: randomUUID(),
      };
      await Promise.all([
        commandBrokerPaper(pool, command, now),
        commandBrokerPaper(pool, command, now),
      ]);
      let operation;
      await withTransaction(pool, async (client) => {
        const s = await readBrokerState(client, { lock: true });
        operation = selectBrokerPaperOperation(s, now);
        await persistBrokerState(client, s);
      });
      const restarted = await readBrokerState(pool);
      assert.equal(positionTrades(restarted.brokerPaper).length, 4);
      assert.equal(
        selectBrokerPaperOperation(restarted, now).tradeId,
        operation.tradeId,
      );
      await withTransaction(pool, async (client) => {
        const s = await readBrokerState(client, { lock: true });
        fill(s, operation);
        syncBrokerPositions(s, now);
        await persistBrokerState(client, s);
      });
      const after = await readBrokerState(pool);
      assert.equal(
        positionTrades(after.brokerPaper).find(
          (t) => t.id === operation.tradeId,
        ).status,
        'open',
      );
      assert.equal(after.brokerPaper.executions.length, 1);
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM paper_trading_commands',
          )
        ).rows[0].n,
        1,
      );
      assert.deepEqual(
        (
          await pool.query(
            "SELECT payload FROM paper_trading_sessions WHERE id='market-v1'",
          )
        ).rows[0].payload,
        virtualBefore,
      );
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);

void test('stop and target observations use only completed post-fill minutes, with the stop first on an ambiguous bar', () => {
  const s = state();
  start(s);
  const op = selectBrokerPaperOperation(s, now);
  fill(s, op);
  const t = positionTrades(s.brokerPaper).find(
    (trade) => trade.id === op.tradeId,
  );
  const q = s.instruments.find((i) => i.symbol === t.symbol);
  q.intraday = {
    oneMinute: [
      { at: iso(now - 60000), low: 1, high: 1e6 },
      { at: iso(now), low: 1, high: 1e6 },
    ],
  };
  syncBrokerPositions(s, now);
  assert.equal(t.status, 'open');
  q.at = iso(now + 60000);
  q.receivedAt = q.at;
  syncBrokerPositions(s, now + 60000);
  assert.equal(t.status, 'exiting');
  assert.equal(t.outcome.exitKind, '초기 ATR 손절');
});

void test('unsubmitted intraday candidates reserve their symbol before swing and long-term plans are generated', () => {
  const s = state();
  start(s);
  s.brokerPaper.intraday = {
    trades: [
      {
        id: 'intraday-reserved',
        currency: 'KRW',
        symbol: s.instruments[0].symbol,
        status: 'awaiting_entry',
      },
    ],
  };
  syncBrokerPositions(s, now);
  assert.equal(
    positionTrades(s.brokerPaper).some(
      (t) => t.symbol === s.instruments[0].symbol,
    ),
    false,
  );
  assert.equal(positionTrades(s.brokerPaper).length, 4);
});
