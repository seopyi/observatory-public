import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  confirmBrokerCancel,
  configureBrokerPaper,
  createBrokerPaperBook,
  establishBrokerPaperBaseline,
  engageKillSwitch,
  planBrokerPaperOrder,
  reconcileBrokerAccount,
  recordBrokerFill,
  recordBrokerPaperObservation,
  requestBrokerCancel,
} from '../src/trading/broker-paper.mjs';
import {
  BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS,
  BROKER_EXIT_MAX_ATTEMPTS,
  BROKER_EXIT_ORDER_TTL_MS,
  brokerDailyRealizedPnl,
  brokerPortfolioRiskReservation,
  buildBrokerPaperIntent,
  createBrokerPaperOrderRunner,
  selectBrokerPaperOperation,
} from '../src/trading/broker-paper-orchestrator.mjs';

const now = Date.parse('2026-09-27T01:00:00Z');
const trade = (patch = {}) => ({
  id: 'market:auto-paper:signal-1',
  signalKey: 'signal-1',
  symbol: '005930.KS',
  name: '삼성전자',
  currency: 'KRW',
  market: '한국',
  sessionDate: '2026-09-27',
  strategyId: 'validated-strategy',
  policyVersion: 'hybrid-shadow-v6',
  configurationKey: 'config-a',
  status: 'open',
  filledAt: new Date(now - 60_000).toISOString(),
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
  ...patch,
});

function readyState(row = trade()) {
  const book = createBrokerPaperBook({ now });
  configureBrokerPaper(
    book,
    {
      adapterId: 'fake-paper',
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
      actor: 'test-operator',
      reason: 'dedicated clean account',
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
    hybridExperiment: { autoPaperTrades: [row] },
    instruments: [
      {
        symbol: row.symbol,
        currency: row.currency,
        market: row.market,
        exchangeCodes: ['KSC'],
        state: 'ready',
        tradable: true,
        provider: 'KIS Open API paper REST',
        brokerPaperEligible: true,
        at: new Date(now).toISOString(),
        eventRisk: { status: 'clear' },
        assessment: {
          decisionRoute: {
            route: 'AUTO_PAPER',
            strategyId: row.strategyId,
            policyVersion: row.policyVersion,
            configurationKey: row.configurationKey,
          },
        },
      },
    ],
  };
}

void test('broker entries require a KIS decision feed and its eligibility flag', () => {
  for (const patch of [
    { provider: 'Yahoo Finance' },
    { brokerPaperEligible: false },
    { brokerPaperEligible: undefined },
  ]) {
    const state = readyState();
    const operation = selectBrokerPaperOperation(state, now);
    Object.assign(state.instruments[0], patch);
    assert.equal(selectBrokerPaperOperation(state, now), null);
    assert.throws(
      () => buildBrokerPaperIntent(state, operation, quote, now),
      /AUTO_PAPER 진입 조건/,
    );
  }
});

const quote = {
  symbol: '005930.KS',
  market: 'KR',
  exchange: 'KRX',
  currency: 'KRW',
  price: 80_000,
  at: new Date(now).toISOString(),
  approvedForPaper: true,
};

function addTrade(state, row) {
  state.hybridExperiment.autoPaperTrades.push(row);
  state.instruments.push({
    ...structuredClone(state.instruments[0]),
    symbol: row.symbol,
    currency: row.currency,
    market: row.market,
    at: new Date(now).toISOString(),
    assessment: {
      decisionRoute: {
        route: 'AUTO_PAPER',
        strategyId: row.strategyId,
        policyVersion: row.policyVersion,
        configurationKey: row.configurationKey,
      },
    },
  });
}

function placeEntry(state, row, quantity, statePatch = 'filled') {
  const { order } = planBrokerPaperOrder(
    state.brokerPaper,
    {
      session: row.sessionDate,
      accountId: 'paper-krw',
      strategyId: row.strategyId,
      symbol: row.symbol,
      side: 'buy',
      signalAt: row.filledAt,
      quoteAt: quote.at,
      quantity,
      orderType: 'limit',
      limitPrice: row.plan.entryPrice,
      sourceTradeId: row.id,
      leg: 'entry',
      market: 'KR',
      exchange: 'KRX',
      riskSnapshot: {
        initialRisk: row.plan.initialRisk,
        riskPerShare: row.plan.riskPerShare,
      },
    },
    now,
  );
  beginBrokerSubmission(state.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(
    state.brokerPaper,
    order.clientOrderId,
    `broker-${row.signalKey}`,
    now,
  );
  if (statePatch === 'filled')
    recordBrokerFill(
      state.brokerPaper,
      order.clientOrderId,
      {
        executionId: `fill-${row.signalKey}`,
        quantity,
        price: row.plan.entryPrice,
      },
      now,
    );
  return order;
}

void test('fresh validated AUTO_PAPER signal becomes a whole-share risk-sized entry intent', () => {
  const state = readyState();
  const operation = selectBrokerPaperOperation(state, now);
  assert.equal(operation.kind, 'quote');
  assert.equal(operation.leg, 'entry');
  const intent = buildBrokerPaperIntent(state, operation, quote, now);
  assert.equal(intent.quantity, 1);
  assert.equal(intent.accountId, 'paper-krw');
  assert.equal(intent.exchange, 'KRX');
  assert.equal(intent.sourceTradeId, trade().id);
  assert.equal(intent.leg, 'entry');
  const { order } = planBrokerPaperOrder(state.brokerPaper, intent, now);
  assert.equal(order.sourceTradeId, trade().id);
  assert.equal(order.riskSnapshot.stopPrice, 75_000);
  assert.equal(order.riskSnapshot.riskPerShare, 5_000);
});

void test('a broker quote cannot chase above the planned entry', () => {
  const state = readyState();
  const operation = selectBrokerPaperOperation(state, now);
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        state,
        operation,
        { ...quote, price: 81_000 },
        now,
      ),
    /계획 진입가를 넘어 추격 매수를 차단/,
  );
});

void test('a broker quote outside the signal reference tolerance requires re-evaluation', () => {
  const state = readyState();
  const operation = selectBrokerPaperOperation(state, now);
  assert.equal(BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS, 25);
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        state,
        operation,
        { ...quote, price: 79_700 },
        now,
      ),
    /신호 기준가에서 25bp 넘게 하락/,
  );
  const intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, price: 79_800 },
    now,
  );
  assert.equal(intent.quantity, 1);
  assert.equal(intent.riskSnapshot.signalReferencePrice, 80_000);
  assert.ok(Math.abs(intent.riskSnapshot.referenceDriftBps + 25) < 1e-9);
});

void test('filled exposure reduces the next entry by the account-wide portfolio risk budget', () => {
  const first = trade();
  const state = readyState(first);
  state.config.riskPerTradePct = 1;
  state.config.maxPortfolioRiskPct = 0.75;
  placeEntry(state, first, 1);
  const second = trade({
    id: 'market:auto-paper:signal-2',
    signalKey: 'signal-2',
    symbol: '000660.KS',
    quantity: 10,
    plan: {
      ...trade().plan,
      entryPrice: 50_000,
      stopPrice: 47_500,
      targetPrice: 55_000,
      initialRisk: 2_500,
      riskPerShare: 2_500,
    },
  });
  addTrade(state, second);
  const operation = selectBrokerPaperOperation(state, now);
  const intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, symbol: second.symbol, price: 50_000 },
    now,
  );
  assert.equal(intent.quantity, 1);
  assert.equal(intent.riskSnapshot.portfolioRiskBudget, 7_500);
  assert.equal(intent.riskSnapshot.committedRiskBefore, 5_000);
  assert.equal(intent.riskSnapshot.availableRiskBefore, 2_500);
  state.config.maxPortfolioRiskPct = 0.5;
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        state,
        operation,
        { ...quote, symbol: second.symbol, price: 50_000 },
        now,
      ),
    /주문 가능한 정수 수량이 없습니다/,
  );
});

void test('an accepted unfilled entry reserves portfolio risk as well as cash', () => {
  const first = trade();
  const state = readyState(first);
  state.config.riskPerTradePct = 1;
  state.config.maxPortfolioRiskPct = 0.75;
  placeEntry(state, first, 1, 'accepted');
  const reservation = brokerPortfolioRiskReservation(
    state.brokerPaper,
    'paper-krw',
  );
  assert.equal(reservation.committedRisk, 5_000);
  assert.equal(reservation.trades[0].attributedQuantity, 0);
  assert.equal(reservation.trades[0].pendingEntryQuantity, 1);

  const second = trade({
    id: 'market:auto-paper:signal-2',
    signalKey: 'signal-2',
    symbol: '000660.KS',
    plan: {
      ...trade().plan,
      entryPrice: 50_000,
      stopPrice: 47_500,
      targetPrice: 55_000,
      initialRisk: 2_500,
      riskPerShare: 2_500,
    },
  });
  addTrade(state, second);
  const operation = selectBrokerPaperOperation(state, now);
  const intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, symbol: second.symbol, price: 50_000 },
    now,
  );
  assert.equal(intent.quantity, 1);
});

void test('partial exit releases only filled risk while an open exit releases nothing early', () => {
  const first = trade({ quantity: 2 });
  const state = readyState(first);
  state.config.riskPerTradePct = 1;
  state.config.maxPortfolioRiskPct = 1.5;
  state.config.allocationPct = 25;
  placeEntry(state, first, 2);
  const second = trade({
    id: 'market:auto-paper:signal-2',
    signalKey: 'signal-2',
    symbol: '000660.KS',
    quantity: 10,
    plan: {
      ...trade().plan,
      entryPrice: 50_000,
      stopPrice: 47_500,
      targetPrice: 55_000,
      initialRisk: 2_500,
      riskPerShare: 2_500,
    },
  });
  addTrade(state, second);
  const exit = planBrokerPaperOrder(
    state.brokerPaper,
    {
      session: first.sessionDate,
      accountId: 'paper-krw',
      strategyId: first.strategyId,
      symbol: first.symbol,
      side: 'sell',
      signalAt: new Date(now).toISOString(),
      quoteAt: quote.at,
      quantity: 2,
      orderType: 'limit',
      limitPrice: quote.price,
      sourceTradeId: first.id,
      leg: 'exit',
      market: 'KR',
      exchange: 'KRX',
    },
    now,
  ).order;
  beginBrokerSubmission(state.brokerPaper, exit.clientOrderId, now);
  acceptBrokerOrder(state.brokerPaper, exit.clientOrderId, 'broker-exit', now);
  let reservation = brokerPortfolioRiskReservation(
    state.brokerPaper,
    'paper-krw',
  );
  assert.equal(reservation.committedRisk, 10_000);
  recordBrokerFill(
    state.brokerPaper,
    exit.clientOrderId,
    { executionId: 'fill-exit-1', quantity: 1, price: quote.price },
    now,
  );
  reservation = brokerPortfolioRiskReservation(state.brokerPaper, 'paper-krw');
  assert.equal(reservation.committedRisk, 5_000);

  const intent = buildBrokerPaperIntent(
    state,
    {
      kind: 'quote',
      leg: 'entry',
      tradeId: second.id,
      accountId: 'paper-krw',
      market: 'KR',
      exchange: 'KRX',
      symbol: second.symbol,
    },
    { ...quote, symbol: second.symbol, price: 50_000 },
    now,
  );
  assert.equal(intent.quantity, 4);
});

void test('unknown legacy exposure fails closed for entries but never blocks an exit', () => {
  const first = trade({
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  const state = readyState(first);
  const entry = placeEntry(state, first, 1);
  entry.riskSnapshot = null;
  const second = trade({
    id: 'market:auto-paper:signal-2',
    signalKey: 'signal-2',
    symbol: '000660.KS',
  });
  addTrade(state, second);
  assert.equal(
    brokerPortfolioRiskReservation(state.brokerPaper, 'paper-krw').unknownRisk,
    true,
  );
  const exitOperation = selectBrokerPaperOperation(state, now);
  assert.equal(exitOperation.leg, 'exit');
  assert.equal(
    buildBrokerPaperIntent(state, exitOperation, quote, now).quantity,
    1,
  );
  first.status = 'open';
  first.outcome = { status: 'open' };
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        state,
        {
          kind: 'quote',
          leg: 'entry',
          tradeId: second.id,
          accountId: 'paper-krw',
          market: 'KR',
          exchange: 'KRX',
          symbol: second.symbol,
        },
        { ...quote, symbol: second.symbol },
        now,
      ),
    /주문 가능한 정수 수량이 없습니다/,
  );
});

void test('a kill switch blocks entries but not a reconciled position exit', () => {
  const openState = readyState();
  engageKillSwitch(
    openState.brokerPaper,
    { scope: 'system', reason: '신규 위험 중단', actor: 'system' },
    now,
  );
  assert.equal(selectBrokerPaperOperation(openState, now), null);

  const row = trade({
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  const closingState = readyState(row);
  placeEntry(closingState, row, 1);
  engageKillSwitch(
    closingState.brokerPaper,
    { scope: 'system', reason: '신규 위험 중단', actor: 'system' },
    now,
  );
  const operation = selectBrokerPaperOperation(closingState, now);
  assert.equal(operation.leg, 'exit');
  const exit = buildBrokerPaperIntent(closingState, operation, quote, now);
  assert.equal(exit.side, 'sell');
  assert.equal(exit.quantity, 1);
});

void test('actual daily realized loss locks new entries without blocking another exit', () => {
  const first = trade({
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  const state = readyState(first);
  state.config.dailyLossPct = 0.1;
  placeEntry(state, first, 1);
  let operation = selectBrokerPaperOperation(state, now);
  let intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, price: 78_000 },
    now,
  );
  const exit = planBrokerPaperOrder(state.brokerPaper, intent, now).order;
  beginBrokerSubmission(state.brokerPaper, exit.clientOrderId, now);
  acceptBrokerOrder(state.brokerPaper, exit.clientOrderId, 'loss-exit', now);
  recordBrokerFill(
    state.brokerPaper,
    exit.clientOrderId,
    { executionId: 'loss-exit-fill', quantity: 1, price: 78_000 },
    now,
  );
  const daily = brokerDailyRealizedPnl(state.brokerPaper, 'paper-krw', now);
  assert.equal(daily.realizedPnl, -2_000);
  assert.equal(daily.closedQuantity, 1);

  const second = trade({
    id: 'market:auto-paper:signal-2',
    signalKey: 'signal-2',
    symbol: '000660.KS',
  });
  addTrade(state, second);
  assert.deepEqual(selectBrokerPaperOperation(state, now), {
    kind: 'manual_block',
    scope: 'account',
    id: 'paper-krw',
    reason: '당일 확정손실 한도 도달: -2000.00 / -1000.00',
  });

  const third = trade({
    id: 'market:auto-paper:signal-3',
    signalKey: 'signal-3',
    symbol: '035420.KS',
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  addTrade(state, third);
  placeEntry(state, third, 1);
  operation = selectBrokerPaperOperation(state, now);
  assert.equal(operation.leg, 'exit');
  intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, symbol: third.symbol },
    now,
  );
  assert.equal(intent.side, 'sell');
});

void test('an old AUTO_PAPER fill is never turned into a delayed broker entry', () => {
  const state = readyState(
    trade({ filledAt: new Date(now - 5 * 60_000 - 1).toISOString() }),
  );
  assert.equal(selectBrokerPaperOperation(state, now), null);
});

void test('closing a partially filled trade cancels the remainder before sizing the exit', () => {
  const row = trade({
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  const state = readyState(row);
  const entryIntent = {
    session: row.sessionDate,
    accountId: 'paper-krw',
    strategyId: row.strategyId,
    symbol: row.symbol,
    side: 'buy',
    signalAt: row.filledAt,
    quoteAt: quote.at,
    quantity: 4,
    orderType: 'limit',
    limitPrice: quote.price,
    sourceTradeId: row.id,
    leg: 'entry',
    market: 'KR',
    exchange: 'KRX',
  };
  const { order } = planBrokerPaperOrder(state.brokerPaper, entryIntent, now);
  beginBrokerSubmission(state.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(state.brokerPaper, order.clientOrderId, 'broker-1', now);
  recordBrokerFill(
    state.brokerPaper,
    order.clientOrderId,
    { executionId: 'fill-1', quantity: 2, price: 80_000 },
    now,
  );

  let operation = selectBrokerPaperOperation(state, now);
  assert.deepEqual(operation, {
    kind: 'cancel',
    clientOrderId: order.clientOrderId,
  });
  requestBrokerCancel(state.brokerPaper, order.clientOrderId, now);
  confirmBrokerCancel(state.brokerPaper, order.clientOrderId, now);
  operation = selectBrokerPaperOperation(state, now);
  assert.equal(operation.kind, 'quote');
  assert.equal(operation.leg, 'exit');
  assert.equal(operation.quantity, 2);
  const intent = buildBrokerPaperIntent(state, operation, quote, now);
  assert.equal(intent.side, 'sell');
  assert.equal(intent.quantity, 2);
  assert.equal(intent.parentOrderId, order.clientOrderId);
});

void test('a stale exit is repriced only twice and uses the remaining filled exposure', () => {
  const row = trade({
    quantity: 2,
    status: 'closed',
    outcome: {
      status: 'closed',
      exitKind: 'stop',
      closedAt: new Date(now).toISOString(),
    },
  });
  const state = readyState(row);
  placeEntry(state, row, 2);
  let operation = selectBrokerPaperOperation(state, now);
  let intent = buildBrokerPaperIntent(state, operation, quote, now);
  let exit = planBrokerPaperOrder(state.brokerPaper, intent, now).order;
  beginBrokerSubmission(state.brokerPaper, exit.clientOrderId, now);
  acceptBrokerOrder(state.brokerPaper, exit.clientOrderId, 'exit-0', now);

  const firstRepriceAt = now + BROKER_EXIT_ORDER_TTL_MS;
  state.brokerPaper.reconciliation['paper-krw'].status = 'mismatch';
  assert.equal(selectBrokerPaperOperation(state, firstRepriceAt), null);
  state.brokerPaper.reconciliation['paper-krw'].status = 'matched';
  operation = selectBrokerPaperOperation(state, firstRepriceAt);
  assert.deepEqual(operation, {
    kind: 'cancel',
    clientOrderId: exit.clientOrderId,
    reason: 'stale_exit_reprice',
  });
  requestBrokerCancel(
    state.brokerPaper,
    exit.clientOrderId,
    firstRepriceAt,
    operation.reason,
  );
  confirmBrokerCancel(state.brokerPaper, exit.clientOrderId, firstRepriceAt);
  operation = selectBrokerPaperOperation(state, firstRepriceAt);
  assert.equal(operation.repriceSequence, 1);
  assert.equal(operation.quantity, 2);
  intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, price: 79_500, at: new Date(firstRepriceAt).toISOString() },
    firstRepriceAt,
  );
  assert.equal(intent.repriceSequence, 1);
  const firstExitId = exit.clientOrderId;
  exit = planBrokerPaperOrder(state.brokerPaper, intent, firstRepriceAt).order;
  assert.notEqual(exit.clientOrderId, firstExitId);
  beginBrokerSubmission(state.brokerPaper, exit.clientOrderId, firstRepriceAt);
  acceptBrokerOrder(
    state.brokerPaper,
    exit.clientOrderId,
    'exit-1',
    firstRepriceAt,
  );
  recordBrokerFill(
    state.brokerPaper,
    exit.clientOrderId,
    { executionId: 'exit-fill-1', quantity: 1, price: 79_500 },
    firstRepriceAt,
  );

  const secondRepriceAt = firstRepriceAt + BROKER_EXIT_ORDER_TTL_MS;
  operation = selectBrokerPaperOperation(state, secondRepriceAt);
  requestBrokerCancel(
    state.brokerPaper,
    exit.clientOrderId,
    secondRepriceAt,
    operation.reason,
  );
  confirmBrokerCancel(state.brokerPaper, exit.clientOrderId, secondRepriceAt);
  operation = selectBrokerPaperOperation(state, secondRepriceAt);
  assert.equal(operation.repriceSequence, 2);
  assert.equal(operation.quantity, 1);
  intent = buildBrokerPaperIntent(
    state,
    operation,
    { ...quote, price: 79_000, at: new Date(secondRepriceAt).toISOString() },
    secondRepriceAt,
  );
  exit = planBrokerPaperOrder(state.brokerPaper, intent, secondRepriceAt).order;
  beginBrokerSubmission(state.brokerPaper, exit.clientOrderId, secondRepriceAt);
  acceptBrokerOrder(
    state.brokerPaper,
    exit.clientOrderId,
    'exit-2',
    secondRepriceAt,
  );

  const exhaustedAt = secondRepriceAt + BROKER_EXIT_ORDER_TTL_MS;
  state.brokerPaper.observations['paper-krw'].observedAt = new Date(
    exhaustedAt,
  ).toISOString();
  operation = selectBrokerPaperOperation(state, exhaustedAt);
  requestBrokerCancel(
    state.brokerPaper,
    exit.clientOrderId,
    exhaustedAt,
    operation.reason,
  );
  confirmBrokerCancel(state.brokerPaper, exit.clientOrderId, exhaustedAt);
  assert.equal(BROKER_EXIT_MAX_ATTEMPTS, 3);
  assert.deepEqual(selectBrokerPaperOperation(state, exhaustedAt), {
    kind: 'manual_block',
    scope: 'account',
    id: 'paper-krw',
    reason: `청산되지 않은 자동 모의 포지션 ${row.id}`,
  });
});

void test('a persisted submitting order is locked as unknown instead of selected for retry', () => {
  const state = readyState();
  const operation = selectBrokerPaperOperation(state, now);
  const intent = buildBrokerPaperIntent(state, operation, quote, now);
  const { order } = planBrokerPaperOrder(state.brokerPaper, intent, now);
  beginBrokerSubmission(state.brokerPaper, order.clientOrderId, now);
  assert.deepEqual(selectBrokerPaperOperation(state, now), {
    kind: 'orphan',
    clientOrderId: order.clientOrderId,
    reason: '재시작 뒤 주문 제출 결과를 확정할 수 없습니다.',
  });
});

function memoryPool(initialState) {
  const pool = { state: structuredClone(initialState) };
  pool.connect = async () => {
    let backup = null;
    return {
      async query(sql, values = []) {
        if (sql === 'BEGIN') {
          backup = structuredClone(pool.state);
          return { rows: [] };
        }
        if (sql === 'COMMIT') {
          backup = null;
          return { rows: [] };
        }
        if (sql === 'ROLLBACK') {
          pool.state = backup;
          backup = null;
          return { rows: [] };
        }
        if (sql.includes('pg_try_advisory_lock'))
          return { rows: [{ locked: true }] };
        if (sql.includes('pg_advisory_unlock')) return { rows: [] };
        if (
          sql.startsWith('SELECT payload') ||
          sql.startsWith('SELECT COALESCE')
        )
          return { rows: [{ payload: structuredClone(pool.state) }] };
        if (sql.startsWith('UPDATE paper_trading_sessions')) {
          pool.state = { ...pool.state, ...JSON.parse(values[0]) };
          return { rows: [] };
        }
        throw new Error(`unexpected query: ${sql}`);
      },
      release() {},
    };
  };
  return pool;
}

void test('runner commits submitting before one broker POST and never duplicates the mapped order', async () => {
  const pool = memoryPool(readyState());
  let submissions = 0;
  const adapter = {
    environment: 'paper',
    getMarketStatus: async () => ({ verified: true, open: true }),
    getQuote: async () => quote,
    getAccount: async () => ({}),
    submitOrder: async (order) => {
      submissions += 1;
      return {
        brokerOrderId: 'kis-order-1',
        brokerOrgNo: '91234',
        market: order.market,
        exchange: order.exchange,
      };
    },
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
  const run = createBrokerPaperOrderRunner(pool, adapter, { now: () => now });
  await run();
  assert.equal(submissions, 1);
  assert.equal(pool.state.brokerPaper.orders.length, 1);
  assert.equal(pool.state.brokerPaper.orders[0].state, 'accepted');
  assert.equal(
    pool.state.hybridExperiment.autoPaperTrades[0].brokerPaper.entryOrderId,
    pool.state.brokerPaper.orders[0].clientOrderId,
  );
  await run();
  assert.equal(submissions, 1);
});

void test('runner does not create an order when the official market session is closed', async () => {
  const pool = memoryPool(readyState());
  let quotes = 0;
  let submissions = 0;
  const adapter = {
    environment: 'paper',
    getMarketStatus: async () => ({
      verified: true,
      open: false,
      reason: 'KIS 공식 국내 개장일이 아닙니다.',
    }),
    getQuote: async () => {
      quotes += 1;
      return quote;
    },
    getAccount: async () => ({}),
    submitOrder: async () => {
      submissions += 1;
      return {};
    },
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
  const result = await createBrokerPaperOrderRunner(pool, adapter, {
    now: () => now,
  })();
  assert.equal(result.kind, 'not_submitted');
  assert.match(result.reason, /개장일/);
  assert.equal(quotes, 0);
  assert.equal(submissions, 0);
  assert.equal(pool.state.brokerPaper.orders.length, 0);
});
