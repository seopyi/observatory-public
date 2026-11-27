import { recoverablePaperTransportStop } from './broker-paper-stop-policy.mjs';
import { createHash } from 'node:crypto';
import { brokerExperimentSummary } from './broker-paper-experiment.mjs';
import {
  brokerOrderIdKey,
  sameBrokerOrderId,
} from './broker-order-identity.mjs';

import {
  brokerReconciliationAllowsTrading,
  reviewPaperBuyingPower,
} from './paper-budget-review.mjs';

export const BROKER_PAPER_SCHEMA_VERSION = 8;
export const ACCOUNT_READ_KILL_STREAK = 2;
export const BROKER_ORDER_STATES = Object.freeze([
  'planned',
  'submitting',
  'accepted',
  'partially_filled',
  'filled',
  'cancel_pending',
  'cancelled',
  'rejected',
  'expired',
  'unknown',
]);

const TERMINAL = new Set(['filled', 'cancelled', 'rejected', 'expired']);
const BROKER_OPEN_STATES = new Set([
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const ADAPTER_METHODS = [
  'getQuote',
  'getMarketStatus',
  'getAccount',
  'submitOrder',
  'cancelOrder',
  'getOrderByClientId',
  'listOpenOrders',
  'listExecutions',
  'health',
];

const iso = (at) => new Date(at).toISOString();
const finitePositive = (value) => Number.isFinite(value) && value > 0;
const appendAudit = (book, event) => {
  book.audit.unshift(event);
  book.audit = book.audit.slice(0, 5_000);
};

export function createBrokerPaperBook(options = {}) {
  return {
    schemaVersion: BROKER_PAPER_SCHEMA_VERSION,
    environment: 'paper',
    liveExecution: false,
    readiness: {
      adapterId: options.adapterId ?? null,
      contractVerifiedAt: options.contractVerifiedAt ?? null,
      checkedAt: options.checkedAt ?? null,
      configurationValid: options.configurationValid !== false,
      credentialsConfigured: options.credentialsConfigured === true,
      approvedMarketData: options.approvedMarketData === true,
      paperSubmissionEnabled: options.paperSubmissionEnabled === true,
      brokerConnected: options.brokerConnected === true,
      accountReadReady: options.accountReadReady === true,
      accountReadFailureStreak: 0,
      connectionErrorCode: options.connectionErrorCode ?? null,
      marketDataErrorCode: options.marketDataErrorCode ?? null,
      accountErrorCode: options.accountErrorCode ?? null,
    },
    orders: [],
    executions: [],
    observations: {},
    equityHistory: {},
    accountBaselines: {},
    accountCosts: {},
    brokerFillProgress: {},
    paperBudgetReviews: {},
    reconciliation: {},
    killSwitches: { system: null, accounts: {}, strategies: {} },
    audit: [],
    createdAt: iso(options.now ?? Date.now()),
  };
}

export function ensureBrokerPaperBook(state, now = Date.now()) {
  state.brokerPaper ??= createBrokerPaperBook({ now });
  return loadBrokerPaperBook(state.brokerPaper);
}

export function loadBrokerPaperBook(value) {
  if (value?.environment !== 'paper')
    throw new Error('broker paper 원장은 paper 환경만 복구할 수 있습니다.');
  const book = value;
  book.schemaVersion = Math.max(
    Number(book.schemaVersion) || 0,
    BROKER_PAPER_SCHEMA_VERSION,
  );
  book.liveExecution = false;
  book.readiness ??= {};
  book.readiness.adapterId ??= null;
  book.readiness.contractVerifiedAt ??= null;
  book.readiness.checkedAt ??= null;
  book.readiness.configurationValid ??= true;
  book.readiness.credentialsConfigured ??= false;
  book.readiness.approvedMarketData ??= false;
  book.readiness.paperSubmissionEnabled ??= false;
  book.readiness.brokerConnected ??= false;
  book.readiness.accountReadReady ??= false;
  book.readiness.accountReadFailureStreak = Math.max(
    0,
    Number(book.readiness.accountReadFailureStreak) || 0,
  );
  book.readiness.connectionErrorCode ??= null;
  book.readiness.marketDataErrorCode ??= null;
  book.readiness.accountErrorCode ??= null;
  book.orders ??= [];
  book.executions ??= [];
  book.observations ??= {};
  book.equityHistory ??= {};
  book.accountBaselines ??= {};
  book.accountCosts ??= {};
  book.brokerFillProgress ??= {};
  book.paperBudgetReviews ??= {};
  book.reconciliation ??= {};
  book.killSwitches ??= { system: null, accounts: {}, strategies: {} };
  book.killSwitches.accounts ??= {};
  book.killSwitches.strategies ??= {};
  book.audit ??= [];
  return book;
}

export function configureBrokerPaper(book, patch, at = Date.now()) {
  const scoped = Boolean(patch.accounts);
  if (scoped) {
    const accounts = { ...book.readiness.accounts };
    for (const [id, health] of Object.entries(patch.accounts)) {
      const previous = accounts[id] ?? {};
      const streak =
        health.readReady === true ? 0 : Number(previous.failureStreak ?? 0) + 1;
      accounts[id] = {
        ...previous,
        ...health,
        failureStreak: streak,
        ...(health.readReady ? { lastSuccessAt: health.checkedAt } : {}),
      };
    }
    const usable = Object.values(accounts).some((a) => a.readReady);
    patch = {
      ...patch,
      accounts,
      accountReadReady: usable,
      approvedMarketData: Object.values(accounts).some(
        (a) => a.marketDataReady,
      ),
      accountErrorCode: usable
        ? null
        : (Object.values(accounts).find((a) => a.errorCode)?.errorCode ?? null),
    };
  }
  const allowed = [
    'adapterId',
    'contractVerifiedAt',
    'checkedAt',
    'configurationValid',
    'credentialsConfigured',
    'approvedMarketData',
    'paperSubmissionEnabled',
    'brokerConnected',
    'accountReadReady',
    'connectionErrorCode',
    'marketDataErrorCode',
    'accountErrorCode',
    'accounts',
  ];
  const connectionLost =
    book.readiness.brokerConnected === true && patch.brokerConnected === false;
  const marketDataLost =
    !scoped &&
    book.readiness.approvedMarketData === true &&
    patch.approvedMarketData === false;
  const previousAccountReadFailureStreak =
    book.readiness.accountReadFailureStreak;
  const accountReadFailedIndependently =
    !scoped &&
    patch.accountReadReady === false &&
    patch.brokerConnected !== false &&
    patch.approvedMarketData !== false;
  if (patch.accountReadReady === true)
    book.readiness.accountReadFailureStreak = 0;
  else if (accountReadFailedIndependently)
    book.readiness.accountReadFailureStreak =
      previousAccountReadFailureStreak + 1;
  const accountReadFailureBecamePersistent =
    previousAccountReadFailureStreak < ACCOUNT_READ_KILL_STREAK &&
    book.readiness.accountReadFailureStreak >= ACCOUNT_READ_KILL_STREAK;
  const auditChanged = allowed
    .filter((key) => key !== 'checkedAt')
    .some((key) => key in patch && book.readiness[key] !== patch[key]);
  for (const key of allowed) if (key in patch) book.readiness[key] = patch[key];
  book.liveExecution = false;
  if (
    auditChanged ||
    previousAccountReadFailureStreak !== book.readiness.accountReadFailureStreak
  )
    appendAudit(book, {
      type: 'readiness_changed',
      at: iso(at),
      readiness: { ...book.readiness },
    });
  if (connectionLost || marketDataLost || accountReadFailureBecamePersistent)
    engageKillSwitch(
      book,
      {
        scope: 'system',
        reason: connectionLost
          ? 'broker paper 연결이 끊겼습니다.'
          : marketDataLost
            ? '승인된 거래용 시세가 중단됐습니다.'
            : `broker paper 계좌 읽기가 ${ACCOUNT_READ_KILL_STREAK}회 연속 중단됐습니다.`,
        actor: 'system',
      },
      at,
    );
  if (scoped)
    for (const [id, health] of Object.entries(patch.accounts)) {
      if (health.readReady || health.failureStreak < ACCOUNT_READ_KILL_STREAK)
        continue;
      if (book.killSwitches.accounts[id]?.active) continue;
      const stop = engageKillSwitch(
        book,
        {
          scope: 'account',
          id,
          actor: 'system',
          reason: `broker paper 계좌 읽기가 ${ACCOUNT_READ_KILL_STREAK}회 연속 중단됐습니다.`,
        },
        at,
      );
      Object.assign(stop.diagnostics, {
        accountId: id,
        accountReadReady: false,
        accountErrorCode: health.errorCode,
        checkedAt: health.checkedAt,
        stage: health.stage,
      });
    }
  return brokerPaperStatus(book, at);
}

export function brokerAccountReadiness(book, accountId) {
  const r = book.readiness ?? {};
  if (
    !r.accounts ||
    !Object.keys(r.accounts).length ||
    accountId === '__status__'
  )
    return r;
  const a = r.accounts[accountId];
  return {
    ...r,
    accountReadReady: a?.readReady === true,
    approvedMarketData: a?.marketDataReady === true,
    checkedAt: a?.checkedAt ?? null,
    accountErrorCode: a?.errorCode ?? null,
  };
}

const brokerExecutionKey = (execution) =>
  execution?.sourceExecutionId ?? execution?.executionId ?? null;

function accountTimeZone(market) {
  return market === 'US' ? 'America/New_York' : 'Asia/Seoul';
}

function accountLocalDay(observation) {
  const timeZone = accountTimeZone(observation.market);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(observation.observedAt))
      .map((item) => [item.type, item.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const optionalNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function recordAccountCosts(book, observation) {
  if (observation.settlementCostsToday === null) return;
  const amount = Number(observation.settlementCostsToday);
  if (!(Number.isFinite(amount) && amount >= 0)) return;
  const day = accountLocalDay(observation);
  const previous = book.accountCosts[observation.accountId] ?? {
    cumulative: 0,
    day: null,
    dayAmount: 0,
  };
  const delta =
    previous.day === day
      ? Math.max(0, amount - Number(previous.dayAmount ?? 0))
      : amount;
  book.accountCosts[observation.accountId] = {
    cumulative: Number(previous.cumulative ?? 0) + delta,
    day,
    dayAmount: amount,
    observedAt: observation.observedAt,
  };
}

function normalizedObservation(input, at) {
  const accountId = String(input?.accountId ?? '').trim();
  const cash = Number(input?.cash);
  if (!accountId || !Number.isFinite(cash))
    throw new Error('broker paper 계좌 관측값에 계좌와 현금이 필요합니다.');
  const positions = (input.positions ?? []).map((item) => {
    const symbol = String(item?.symbol ?? '').trim();
    const quantity = Number(item?.quantity);
    if (!symbol || !Number.isFinite(quantity))
      throw new Error('broker paper 보유 종목 관측값이 올바르지 않습니다.');
    return {
      symbol,
      quantity,
      averagePrice: optionalNumber(item.averagePrice),
      currentPrice: optionalNumber(item.currentPrice),
      marketValue: optionalNumber(item.marketValue),
    };
  });
  const valuationComplete = positions.every(
    (item) => item.marketValue !== null && item.marketValue >= 0,
  );
  const marketValue = valuationComplete
    ? positions.reduce((sum, item) => sum + item.marketValue, 0)
    : null;
  return {
    accountId,
    market: input.market ?? null,
    currency: input.currency ?? null,
    cash,
    cashBasis: input.cashBasis ?? 'broker-cash',
    buyingPower: optionalNumber(input.buyingPower),
    exchangeRate: optionalNumber(input.exchangeRate),
    marketValue,
    equity: marketValue === null ? null : cash + marketValue,
    valuationComplete,
    settlementCostsToday:
      input.settlementCostsToday == null
        ? null
        : Number(input.settlementCostsToday),
    positions,
    openOrders: (input.openOrders ?? []).map((item) => ({
      clientOrderId: item.clientOrderId ?? null,
      brokerOrderId: item.brokerOrderId ?? null,
      brokerOrgNo: item.brokerOrgNo ?? null,
      symbol: item.symbol ?? null,
      market: item.market ?? null,
      exchange: item.exchange ?? null,
      quantity: Number(item.quantity ?? 0),
      filledQuantity: Number(item.filledQuantity ?? 0),
      remainingQuantity: Number(item.remainingQuantity ?? 0),
    })),
    executions: (input.executions ?? []).map((item) => ({
      executionId: item.executionId,
      sourceExecutionId: brokerExecutionKey(item),
      clientOrderId: item.clientOrderId ?? null,
      brokerOrderId: item.brokerOrderId ?? null,
      symbol: item.symbol ?? null,
      side: ['buy', 'sell'].includes(item.side) ? item.side : null,
      orderAt: item.orderAt ?? null,
      ...(item.observationTimePolicy
        ? { observationTimePolicy: item.observationTimePolicy }
        : {}),
      timeBasis: item.timeBasis ?? 'observed',
      quantity: Number(item.quantity),
      price: Number(item.price),
      fee: Number(item.fee ?? 0),
      at: item.at ?? null,
    })),
    observedAt: iso(input.observedAt ?? at),
  };
}

function recordAccountEquity(book, observation) {
  if (
    observation.valuationComplete !== true ||
    !Number.isFinite(observation.equity) ||
    !Number.isFinite(observation.marketValue)
  )
    return;
  const sessionDate = accountLocalDay(observation);
  const snapshot = {
    accountId: observation.accountId,
    market: observation.market,
    currency: observation.currency,
    observedAt: observation.observedAt,
    sessionDate,
    cash: observation.cash,
    marketValue: observation.marketValue,
    equity: observation.equity,
    reconciliationStatus: null,
  };
  const history = book.equityHistory[observation.accountId] ?? [];
  const existingIndex = history.findIndex(
    (item) => item.sessionDate === sessionDate,
  );
  if (existingIndex >= 0) {
    if (
      Date.parse(history[existingIndex].observedAt) >
      Date.parse(snapshot.observedAt)
    )
      return;
    history[existingIndex] = snapshot;
  } else history.push(snapshot);
  history.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  book.equityHistory[observation.accountId] = history.slice(-800);
}

export function recordBrokerPaperObservation(book, input, at = Date.now()) {
  const observation = normalizedObservation(input, at);
  recordAccountCosts(book, observation);
  book.observations[observation.accountId] = observation;
  recordAccountEquity(book, observation);
  appendAudit(book, {
    type: 'broker_account_observed',
    accountId: observation.accountId,
    at: iso(at),
    positions: observation.positions.length,
    openOrders: observation.openOrders.length,
    executions: observation.executions.length,
  });
  return observation;
}

export function establishBrokerPaperBaseline(book, command, at = Date.now()) {
  const accountId = String(command?.accountId ?? '').trim();
  const actor = String(command?.actor ?? '').trim();
  const reason = String(command?.reason ?? '').trim();
  if (!accountId || !actor || !reason)
    throw new Error('기준점 승인에는 계좌, 작업자와 사유가 필요합니다.');
  if (book.accountBaselines[accountId])
    throw new Error(
      '이미 기준점이 있는 계좌는 다시 기준점을 만들 수 없습니다.',
    );
  const observation = book.observations[accountId];
  if (!observation)
    throw new Error('먼저 broker paper 계좌를 읽기 전용으로 조회해야 합니다.');
  const observedAt = Date.parse(observation.observedAt);
  if (
    !Number.isFinite(observedAt) ||
    observedAt > at ||
    at - observedAt > 2 * 60_000
  )
    throw new Error('2분 이내의 최신 계좌 관측값이 필요합니다.');
  if (observation.openOrders.length)
    throw new Error(
      '외부 미체결 주문이 있는 계좌는 기준점으로 승인할 수 없습니다.',
    );
  if (observation.positions.some((item) => Math.abs(item.quantity) > 1e-9))
    throw new Error(
      '외부 보유 종목이 있는 계좌는 기준점으로 승인할 수 없습니다.',
    );
  if (observation.executions.length)
    throw new Error(
      '당일 외부 체결이 있는 계좌는 다음 거래일에 기준점을 승인해야 합니다.',
    );
  if (book.orders.some((order) => order.accountId === accountId))
    throw new Error(
      '내부 주문 이력이 있는 계좌는 새 기준점으로 덮어쓸 수 없습니다.',
    );
  const baseline = {
    accountId,
    market: observation.market,
    currency: observation.currency,
    cash: observation.cash,
    settlementCostCumulative: Number(
      book.accountCosts[accountId]?.cumulative ?? 0,
    ),
    positions: observation.positions.map((item) => ({ ...item })),
    establishedAt: iso(at),
    observedAt: observation.observedAt,
    actor,
    reason,
  };
  book.accountBaselines[accountId] = baseline;
  for (const item of observation.executions) {
    const key = brokerExecutionKey(item);
    if (!key) continue;
    book.brokerFillProgress[key] = {
      accountId,
      brokerOrderId: item.brokerOrderId,
      quantity: item.quantity,
      notional: item.quantity * item.price,
      fee: item.fee,
      baselineQuantity: item.quantity,
      baselineNotional: item.quantity * item.price,
      baselineFee: item.fee,
      baseline: true,
      updatedAt: iso(at),
    };
  }
  const result = {
    accountId,
    status: 'matched',
    at: iso(at),
    differences: [],
    baseline: true,
  };
  book.reconciliation[accountId] = result;
  appendAudit(book, { type: 'broker_baseline_established', ...baseline });
  return baseline;
}

export function expectedBrokerAccount(book, accountId) {
  const baseline = book.accountBaselines[accountId];
  if (!baseline) return null;
  const positions = new Map(
    baseline.positions.map((item) => [item.symbol, Number(item.quantity)]),
  );
  let cash = Number(baseline.cash);
  const accountCosts = book.accountCosts?.[accountId];
  const usesAggregateCosts = Number.isFinite(accountCosts?.cumulative);
  const since = Date.parse(baseline.establishedAt);
  const executions = book.executions.filter((item) => {
    const order = book.orders.find(
      (candidate) => candidate.clientOrderId === item.clientOrderId,
    );
    return (
      order?.accountId === accountId &&
      Date.parse(item.at) >= since &&
      Number.isFinite(Date.parse(item.at))
    );
  });
  for (const fill of executions) {
    const order = book.orders.find(
      (candidate) => candidate.clientOrderId === fill.clientOrderId,
    );
    const direction = order.side === 'buy' ? 1 : -1;
    positions.set(
      order.symbol,
      (positions.get(order.symbol) ?? 0) + direction * fill.quantity,
    );
    const notional = fill.quantity * fill.price;
    cash +=
      order.side === 'buy'
        ? -notional - (usesAggregateCosts ? 0 : fill.fee)
        : notional - (usesAggregateCosts ? 0 : fill.fee);
  }
  if (usesAggregateCosts)
    cash -= Math.max(
      0,
      Number(accountCosts.cumulative) -
        Number(baseline.settlementCostCumulative ?? 0),
    );
  return {
    accountId,
    cash,
    positions: [...positions]
      .map(([symbol, quantity]) => ({ symbol, quantity }))
      .filter((item) => Math.abs(item.quantity) > 1e-9),
    openOrders: book.orders.filter(
      (order) =>
        order.accountId === accountId && BROKER_OPEN_STATES.has(order.state),
    ),
    executions,
  };
}

export function validateBrokerPaperAdapter(adapter) {
  if (adapter?.environment !== 'paper')
    throw new Error('실계좌 어댑터는 broker paper 경계에 연결할 수 없습니다.');
  const missing = ADAPTER_METHODS.filter(
    (method) => typeof adapter?.[method] !== 'function',
  );
  if (missing.length)
    throw new Error(`broker paper 어댑터 기능 누락: ${missing.join(', ')}`);
  return true;
}

export function clientOrderId(intent) {
  const parts = [
    'paper-v1',
    intent.session,
    intent.accountId,
    intent.strategyId,
    intent.symbol,
    intent.side,
    intent.signalAt,
  ];
  if (parts.some((part) => typeof part !== 'string' || !part.trim()))
    throw new Error('멱등 주문 키에 필요한 신호 정보가 부족합니다.');
  if (
    intent.repriceSequence !== undefined &&
    (!Number.isInteger(intent.repriceSequence) || intent.repriceSequence < 0)
  )
    throw new Error('재가격 주문 순번은 0 이상의 정수여야 합니다.');
  if (intent.repriceSequence > 0)
    parts.push(`reprice-${intent.repriceSequence}`);
  return `paper-${createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)}`;
}

function validateIntent(intent) {
  clientOrderId(intent);
  if (!['buy', 'sell'].includes(intent.side))
    throw new Error('주문 방향은 buy 또는 sell이어야 합니다.');
  if (!finitePositive(intent.quantity))
    throw new Error('주문 수량은 0보다 커야 합니다.');
  if (intent.orderType !== 'limit' || !finitePositive(intent.limitPrice))
    throw new Error(
      'broker paper 기본 주문은 유효한 지정가 주문이어야 합니다.',
    );
}

const activeSwitch = (value) => value?.active === true;

export function submissionBlockers(book, intent) {
  const reasons = [];
  const ready = brokerAccountReadiness(book, intent.accountId);
  const riskReducing = intent.side === 'sell' && intent.leg === 'exit';
  if (book.environment !== 'paper' || book.liveExecution)
    reasons.push('paper 전용 경계가 아닙니다.');
  if (!ready.adapterId)
    reasons.push('broker paper 어댑터가 선택되지 않았습니다.');
  if (!ready.credentialsConfigured)
    reasons.push('broker paper 자격증명이 설정되지 않았습니다.');
  if (!ready.approvedMarketData)
    reasons.push('승인된 거래용 시세가 연결되지 않았습니다.');
  if (!ready.paperSubmissionEnabled)
    reasons.push('paper 주문 제출 승격이 잠겨 있습니다.');
  if (!ready.brokerConnected)
    reasons.push('broker paper 연결이 끊겨 있습니다.');
  if (!ready.accountReadReady)
    reasons.push('broker paper 계좌 읽기 확인이 필요합니다.');
  if (!riskReducing && activeSwitch(book.killSwitches.system))
    reasons.push(`전체 비상정지: ${book.killSwitches.system.reason}`);
  if (
    !riskReducing &&
    activeSwitch(book.killSwitches.accounts[intent.accountId])
  )
    reasons.push(
      `계좌 비상정지: ${book.killSwitches.accounts[intent.accountId].reason}`,
    );
  if (
    !riskReducing &&
    activeSwitch(book.killSwitches.strategies[intent.strategyId])
  )
    reasons.push(
      `전략 비상정지: ${book.killSwitches.strategies[intent.strategyId].reason}`,
    );
  if (
    intent.accountId &&
    intent.accountId !== '__status__' &&
    !book.accountBaselines?.[intent.accountId]
  )
    reasons.push('승인된 broker paper 계좌 기준점이 없습니다.');
  if (!brokerReconciliationAllowsTrading(book, intent.accountId))
    reasons.push('최근 계좌 대사가 일치하지 않습니다.');
  return reasons;
}

export function planBrokerPaperOrder(book, intent, at = Date.now()) {
  validateIntent(intent);
  const id = clientOrderId(intent);
  const existing = book.orders.find((order) => order.clientOrderId === id);
  if (existing) return { order: existing, created: false };
  const order = {
    clientOrderId: id,
    brokerOrderId: null,
    environment: 'paper',
    accountId: intent.accountId,
    strategyId: intent.strategyId,
    symbol: intent.symbol,
    side: intent.side,
    quantity: intent.quantity,
    remainingQuantity: intent.quantity,
    filledQuantity: 0,
    averageFillPrice: null,
    fees: 0,
    orderType: 'limit',
    limitPrice: intent.limitPrice,
    signalAt: intent.signalAt,
    quoteAt: intent.quoteAt,
    sourceTradeId: intent.sourceTradeId ?? null,
    leg: intent.leg ?? null,
    parentOrderId: intent.parentOrderId ?? null,
    market: intent.market ?? null,
    exchange: intent.exchange ?? null,
    riskSnapshot: intent.riskSnapshot ?? null,
    repriceSequence: intent.repriceSequence ?? 0,
    state: 'planned',
    submitAttempts: 0,
    createdAt: iso(at),
    updatedAt: iso(at),
    history: [{ from: null, to: 'planned', at: iso(at), reason: 'intent' }],
  };
  book.orders.unshift(order);
  appendAudit(book, { type: 'order_planned', clientOrderId: id, at: iso(at) });
  return { order, created: true };
}

function transition(order, to, at, reason) {
  if (!BROKER_ORDER_STATES.includes(to))
    throw new Error(`알 수 없는 broker 주문 상태: ${to}`);
  if (order.state === to) return order;
  const from = order.state;
  order.state = to;
  order.updatedAt = iso(at);
  order.history.push({ from, to, at: iso(at), reason });
  return order;
}

const findOrder = (book, id) => {
  const order = book.orders.find((item) => item.clientOrderId === id);
  if (!order) throw new Error('broker paper 주문을 찾을 수 없습니다.');
  return order;
};

export function beginBrokerSubmission(book, id, at = Date.now()) {
  const order = findOrder(book, id);
  if (['submitting', 'unknown'].includes(order.state))
    return { action: 'lookup_required', order, blockers: [] };
  if (order.state !== 'planned')
    return { action: 'no_submit', order, blockers: [] };
  const blockers = submissionBlockers(book, order);
  if (blockers.length) return { action: 'blocked', order, blockers };
  order.submitAttempts += 1;
  transition(order, 'submitting', at, 'submit_started');
  appendAudit(book, { type: 'submit_started', clientOrderId: id, at: iso(at) });
  return { action: 'submit', order, blockers: [] };
}

export function acceptBrokerOrder(
  book,
  id,
  brokerOrderId,
  at = Date.now(),
  details = {},
) {
  const order = findOrder(book, id);
  if (!brokerOrderId) throw new Error('브로커 주문 번호가 없습니다.');
  if (!['submitting', 'unknown', 'accepted'].includes(order.state))
    throw new Error(
      `${order.state} 상태에서는 접수 응답을 적용할 수 없습니다.`,
    );
  order.brokerOrderId = brokerOrderId;
  order.brokerOrgNo = details.brokerOrgNo ?? order.brokerOrgNo ?? null;
  order.market = details.market ?? order.market ?? null;
  order.exchange = details.exchange ?? order.exchange ?? null;
  transition(order, 'accepted', at, 'broker_accepted');
  return order;
}

export function rejectBrokerOrder(book, id, reason, at = Date.now()) {
  const order = findOrder(book, id);
  if (!['submitting', 'unknown'].includes(order.state))
    throw new Error(
      `${order.state} 상태에서는 거부 응답을 적용할 수 없습니다.`,
    );
  order.rejectReason = reason;
  transition(order, 'rejected', at, 'broker_rejected');
  return order;
}

export function markBrokerOrderUnknown(book, id, reason, at = Date.now()) {
  const order = findOrder(book, id);
  if (TERMINAL.has(order.state)) return order;
  transition(order, 'unknown', at, reason || 'response_lost');
  engageKillSwitch(
    book,
    {
      scope: 'account',
      id: order.accountId,
      reason: `원인 불명 주문 ${id}`,
      actor: 'system',
    },
    at,
  );
  return order;
}

export function recordBrokerFill(book, id, fill, at = Date.now()) {
  const order = findOrder(book, id);
  if (!fill?.executionId) throw new Error('체결 식별자가 없습니다.');
  const duplicate = book.executions.find(
    (item) => item.executionId === fill.executionId,
  );
  if (duplicate) return { order, execution: duplicate, created: false };
  if (
    ![
      'submitting',
      'accepted',
      'partially_filled',
      'cancel_pending',
      'cancelled',
      'unknown',
    ].includes(order.state)
  )
    throw new Error(`${order.state} 상태에서는 체결을 적용할 수 없습니다.`);
  if (!finitePositive(fill.quantity) || !finitePositive(fill.price))
    throw new Error('체결 수량과 가격은 0보다 커야 합니다.');
  if (fill.quantity > order.remainingQuantity + 1e-9) {
    engageKillSwitch(
      book,
      {
        scope: 'account',
        id: order.accountId,
        reason: `주문 수량을 초과한 체결 ${id}`,
        actor: 'system',
      },
      at,
    );
    throw new Error('주문 수량을 초과한 체결입니다. 신규 주문을 차단했습니다.');
  }
  const wasCancelPending = order.state === 'cancel_pending';
  const wasCancelled = order.state === 'cancelled';
  const previousNotional = (order.averageFillPrice ?? 0) * order.filledQuantity;
  order.filledQuantity += fill.quantity;
  order.remainingQuantity = Math.max(0, order.quantity - order.filledQuantity);
  order.averageFillPrice =
    (previousNotional + fill.price * fill.quantity) / order.filledQuantity;
  order.fees += fill.fee ?? 0;
  const execution = {
    executionId: fill.executionId,
    sourceExecutionId: fill.sourceExecutionId ?? fill.executionId,
    clientOrderId: id,
    brokerOrderId: order.brokerOrderId,
    quantity: fill.quantity,
    price: fill.price,
    fee: fill.fee ?? 0,
    at: iso(fill.at ?? at),
    ...(fill.orderAt ? { orderAt: fill.orderAt } : {}),
    ...(fill.observationTimePolicy
      ? { observationTimePolicy: fill.observationTimePolicy }
      : {}),
  };
  book.executions.unshift(execution);
  transition(
    order,
    order.remainingQuantity <= 1e-9
      ? 'filled'
      : wasCancelled
        ? 'cancelled'
        : wasCancelPending
          ? 'cancel_pending'
          : 'partially_filled',
    at,
    'broker_fill',
  );
  return { order, execution, created: true };
}

export function requestBrokerCancel(
  book,
  id,
  at = Date.now(),
  reason = 'cancel_requested',
) {
  const order = findOrder(book, id);
  if (!['accepted', 'partially_filled'].includes(order.state))
    throw new Error(`${order.state} 상태에서는 취소를 요청할 수 없습니다.`);
  order.cancelReason = reason;
  transition(order, 'cancel_pending', at, reason);
  return order;
}

export function confirmBrokerCancel(book, id, at = Date.now()) {
  const order = findOrder(book, id);
  if (!['cancel_pending', 'unknown'].includes(order.state))
    throw new Error(
      `${order.state} 상태에서는 취소 완료를 적용할 수 없습니다.`,
    );
  transition(order, 'cancelled', at, 'broker_cancelled');
  return order;
}

export function resolveUnknownBrokerCancellation(
  book,
  command,
  at = Date.now(),
) {
  const actor = String(command?.actor ?? '').trim();
  const reason = String(command?.reason ?? '').trim();
  if (!actor || !reason)
    throw new Error('원인 불명 취소 마감에는 작업자와 확인 사유가 필요합니다.');
  const order = findOrder(book, command?.clientOrderId);
  if (order.state !== 'unknown')
    throw new Error('원인 불명 상태의 주문만 취소 마감할 수 있습니다.');
  if (
    !order.brokerOrderId ||
    !order.history.some((item) => item.to === 'cancel_pending')
  )
    throw new Error('브로커 주문번호가 확인된 취소 요청만 마감할 수 있습니다.');
  const observation = book.observations?.[order.accountId];
  const observedAt = Date.parse(observation?.observedAt ?? '');
  if (
    !Number.isFinite(observedAt) ||
    observedAt > at ||
    at - observedAt > 2 * 60_000
  )
    throw new Error('2분 이내의 최신 계좌 관측값이 필요합니다.');
  if (
    observation.openOrders.some((item) =>
      sameBrokerOrderId(item.brokerOrderId, order.brokerOrderId),
    )
  )
    throw new Error(
      '브로커에 미체결 주문이 남아 있어 취소 마감할 수 없습니다.',
    );
  const reconciliation = book.reconciliation?.[order.accountId];
  const expectedIdentity = `broker:${brokerOrderIdKey(order.brokerOrderId)}`;
  const onlyMissingCancelledOrder =
    reconciliation?.status === 'blocked' &&
    reconciliation.differences?.length === 1 &&
    reconciliation.differences[0].kind === 'open_order' &&
    reconciliation.differences[0].orderId === expectedIdentity &&
    reconciliation.differences[0].internal === true &&
    reconciliation.differences[0].broker === false;
  if (!onlyMissingCancelledOrder)
    throw new Error(
      '취소 주문 1건 외의 계좌 차이가 남아 있어 사람이 먼저 확인해야 합니다.',
    );
  confirmBrokerCancel(book, order.clientOrderId, at);
  appendAudit(book, {
    type: 'unknown_cancel_resolved',
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    actor,
    reason,
    at: iso(at),
  });
  return order;
}

export function expireBrokerOrder(book, id, at = Date.now()) {
  const order = findOrder(book, id);
  if (
    !['planned', 'accepted', 'partially_filled', 'cancel_pending'].includes(
      order.state,
    )
  )
    throw new Error(`${order.state} 상태에서는 만료할 수 없습니다.`);
  transition(order, 'expired', at, 'expired');
  return order;
}

const positionSymbol = (value) => {
  const symbol = String(value ?? '')
    .trim()
    .toUpperCase();
  return /^\d{6}\.(KS|KQ)$/.test(symbol) ? symbol.slice(0, 6) : symbol;
};
const normalizePositions = (positions = []) =>
  new Map(
    positions.map((item) => [
      positionSymbol(item.symbol),
      Number(item.quantity),
    ]),
  );
const orderIdentity = (item) =>
  item?.brokerOrderId
    ? `broker:${brokerOrderIdKey(item.brokerOrderId)}`
    : item?.clientOrderId
      ? `client:${item.clientOrderId}`
      : null;
const normalizeOrders = (orders = []) =>
  new Set(orders.map(orderIdentity).filter(Boolean));
const normalizeExecutions = (executions = []) => {
  const normalized = new Map();
  for (const item of executions) {
    const key = brokerExecutionKey(item);
    const quantity = Number(item.quantity);
    const price = Number(item.price);
    const fee = Number(item.fee ?? 0);
    if (
      !key ||
      !Number.isFinite(quantity) ||
      !Number.isFinite(price) ||
      !Number.isFinite(fee)
    )
      continue;
    const previous = normalized.get(key) ?? {
      clientOrderId: null,
      brokerOrderId: null,
      quantity: 0,
      notional: 0,
      fee: 0,
    };
    previous.clientOrderId ??= item.clientOrderId ?? null;
    previous.brokerOrderId ??= item.brokerOrderId ?? null;
    previous.quantity += quantity;
    previous.notional += quantity * price;
    previous.fee += fee;
    normalized.set(key, previous);
  }
  return new Map(
    [...normalized].map(([key, item]) => [
      key,
      {
        clientOrderId: item.clientOrderId,
        brokerOrderId: item.brokerOrderId,
        quantity: item.quantity,
        price: item.quantity > 0 ? item.notional / item.quantity : 0,
        fee: item.fee,
      },
    ]),
  );
};

const executionMatches = (internal, broker, priceTolerance) =>
  internal &&
  broker &&
  ((internal.clientOrderId &&
    broker.clientOrderId &&
    internal.clientOrderId === broker.clientOrderId) ||
    (internal.brokerOrderId &&
      broker.brokerOrderId &&
      sameBrokerOrderId(internal.brokerOrderId, broker.brokerOrderId))) &&
  Number.isFinite(internal.quantity) &&
  Number.isFinite(broker.quantity) &&
  Math.abs(internal.quantity - broker.quantity) <= 1e-9 &&
  Number.isFinite(internal.price) &&
  Number.isFinite(broker.price) &&
  Math.abs(internal.price - broker.price) <= priceTolerance &&
  Number.isFinite(internal.fee) &&
  Number.isFinite(broker.fee) &&
  Math.abs(internal.fee - broker.fee) <= 0.01;

export function reconcileBrokerAccount(book, input, at = Date.now()) {
  const differences = [];
  const internalCash = Number(input.internal?.cash);
  const brokerCash = Number(input.broker?.cash);
  if (
    !Number.isFinite(internalCash) ||
    !Number.isFinite(brokerCash) ||
    Math.abs(internalCash - brokerCash) > (input.cashTolerance ?? 0.01)
  )
    differences.push({
      kind: 'cash',
      internal: internalCash,
      broker: brokerCash,
    });
  const internalPositions = normalizePositions(input.internal?.positions);
  const brokerPositions = normalizePositions(input.broker?.positions);
  for (const symbol of new Set([
    ...internalPositions.keys(),
    ...brokerPositions.keys(),
  ])) {
    const internal = internalPositions.get(symbol) ?? 0;
    const broker = brokerPositions.get(symbol) ?? 0;
    if (Math.abs(internal - broker) > 1e-9)
      differences.push({ kind: 'position', symbol, internal, broker });
  }
  const internalOrders = normalizeOrders(input.internal?.openOrders);
  const brokerOrders = normalizeOrders(input.broker?.openOrders);
  for (const id of new Set([...internalOrders, ...brokerOrders]))
    if (internalOrders.has(id) !== brokerOrders.has(id))
      differences.push({
        kind: 'open_order',
        orderId: id,
        internal: internalOrders.has(id),
        broker: brokerOrders.has(id),
      });
  const internalExecutions = normalizeExecutions(input.internal?.executions);
  const brokerExecutions = normalizeExecutions(input.broker?.executions);
  for (const id of new Set([
    ...internalExecutions.keys(),
    ...brokerExecutions.keys(),
  ])) {
    const internal = internalExecutions.get(id) ?? null;
    const broker = brokerExecutions.get(id) ?? null;
    if (
      !executionMatches(
        internal,
        broker,
        input.executionPriceTolerance ?? 0.000001,
      )
    )
      differences.push({
        kind: 'execution',
        executionId: id,
        internal,
        broker,
      });
  }
  const cashReview = reviewPaperBuyingPower(book, input, differences, at);
  if (
    !cashReview &&
    differences.length &&
    book.paperBudgetReviews?.[input.accountId]
  )
    book.paperBudgetReviews[input.accountId].candidate = null;
  const result = {
    accountId: input.accountId,
    status: cashReview
      ? cashReview.confirmed
        ? 'operational'
        : 'checking'
      : differences.length
        ? 'blocked'
        : 'matched',
    cashReview,
    at: iso(at),
    differences,
  };
  book.reconciliation[input.accountId] = result;
  const latestEquity = book.equityHistory?.[input.accountId]?.at(-1);
  if (
    latestEquity?.observedAt ===
    book.observations?.[input.accountId]?.observedAt
  )
    latestEquity.reconciliationStatus = result.status;
  appendAudit(book, { type: 'reconciliation', ...result });
  if (result.status === 'blocked')
    engageKillSwitch(
      book,
      {
        scope: 'account',
        id: input.accountId,
        reason: `계좌 대사 불일치 ${differences.length}건`,
        actor: 'system',
      },
      at,
    );
  return result;
}

function switchContainer(book, scope, id) {
  if (scope === 'system') return { parent: book.killSwitches, key: 'system' };
  if (scope === 'account' && id)
    return { parent: book.killSwitches.accounts, key: id };
  if (scope === 'strategy' && id)
    return { parent: book.killSwitches.strategies, key: id };
  throw new Error('비상정지 범위 또는 식별자가 올바르지 않습니다.');
}

export function engageKillSwitch(book, command, at = Date.now()) {
  if (!command.reason?.trim()) throw new Error('비상정지 사유가 필요합니다.');
  const { parent, key } = switchContainer(book, command.scope, command.id);
  if (activeSwitch(parent[key])) return parent[key];
  parent[key] = {
    active: true,
    scope: command.scope,
    id: command.id ?? null,
    reason: command.reason,
    actor: command.actor ?? 'system',
    engagedAt: iso(at),
    diagnostics: { ...book.readiness },
  };
  appendAudit(book, { type: 'kill_switch_engaged', ...parent[key] });
  return parent[key];
}

export function releaseKillSwitch(book, command, at = Date.now()) {
  if (!command.actor?.trim() || !command.reason?.trim())
    throw new Error('비상정지 해제에는 작업자와 해제 사유가 필요합니다.');
  const { parent, key } = switchContainer(book, command.scope, command.id);
  if (!activeSwitch(parent[key])) throw new Error('활성 비상정지가 없습니다.');
  const blockers = killSwitchReleaseBlockers(book, command, at);
  if (blockers.length)
    throw new Error(`비상정지를 해제할 수 없습니다: ${blockers.join(' ')}`);
  const previous = parent[key];
  parent[key] = {
    ...previous,
    active: false,
    releasedAt: iso(at),
    releasedBy: command.actor,
    releaseReason: command.reason,
  };
  appendAudit(book, { type: 'kill_switch_released', ...parent[key] });
  return parent[key];
}

export function killSwitchReleaseBlockers(book, command, at = Date.now()) {
  if (!['system', 'account', 'strategy'].includes(command?.scope)) return [];
  const blockers = [];
  if (!book.readiness?.brokerConnected)
    blockers.push('broker paper 연결이 복구되지 않았습니다.');
  const releaseReady =
    command.scope === 'account'
      ? brokerAccountReadiness(book, command.id)
      : book.readiness;
  if (!releaseReady?.approvedMarketData)
    blockers.push('승인된 거래용 시세가 복구되지 않았습니다.');
  if (!releaseReady?.accountReadReady)
    blockers.push('broker paper 계좌 읽기가 복구되지 않았습니다.');

  const accountIds =
    command.scope === 'account'
      ? [command.id]
      : Object.keys(book.observations ?? {});
  if (!accountIds.length)
    blockers.push('최신 broker paper 계좌 관측값이 없습니다.');

  for (const accountId of accountIds) {
    const isolated =
      command.scope === 'system' &&
      recoverablePaperTransportStop(book.killSwitches.system) &&
      activeSwitch(book.killSwitches.accounts[accountId]);
    if (
      isolated &&
      book.readiness.accounts &&
      (!brokerAccountReadiness(book, accountId).accountReadReady ||
        !brokerReconciliationAllowsTrading(book, accountId))
    ) {
      if (
        book.orders.some(
          (o) =>
            o.accountId === accountId &&
            ['unknown', 'submitting', 'cancel_pending'].includes(o.state),
        )
      )
        blockers.push(`${accountId} 계좌에 결과 미확정 주문이 남아 있습니다.`);
      continue;
    }
    const observation = book.observations?.[accountId];
    const observedAt = Date.parse(observation?.observedAt ?? '');
    if (
      !observation ||
      !Number.isFinite(observedAt) ||
      observedAt > at ||
      at - observedAt > 2 * 60_000
    ) {
      blockers.push(`${accountId} 계좌의 2분 이내 관측값이 없습니다.`);
      continue;
    }
    // A recovered connection outage can be cleared independently of a
    // reconciliation failure still isolated by its durable account switch.
    // Other system stops and every account release retain full reconciliation.
    const isolatedConnectionRecovery =
      command.scope === 'system' &&
      recoverablePaperTransportStop(book.killSwitches.system) &&
      activeSwitch(book.killSwitches.accounts[accountId]);
    if (
      !brokerReconciliationAllowsTrading(book, accountId) &&
      !isolatedConnectionRecovery
    )
      blockers.push(`${accountId} 계좌 대사가 일치하지 않습니다.`);
    if (!book.accountBaselines?.[accountId])
      blockers.push(`${accountId} 계좌의 승인된 기준점이 없습니다.`);
    if (
      book.orders.some(
        (order) => order.accountId === accountId && order.state === 'unknown',
      )
    )
      blockers.push(`${accountId} 계좌에 원인 불명 주문이 남아 있습니다.`);
  }
  return blockers;
}

const dayNumber = (value) => Date.parse(`${value}T00:00:00.000Z`) / 86_400_000;
const isMarketWeekday = (value) => {
  const day = new Date(`${value}T00:00:00.000Z`).getUTCDay();
  return day >= 1 && day <= 5;
};

function accountPerformance(book, accountId, at) {
  const history = (book.equityHistory?.[accountId] ?? [])
    .filter(
      (item) =>
        /^\d{4}-\d{2}-\d{2}$/.test(item.sessionDate ?? '') &&
        Number.isFinite(item.equity) &&
        Number.isFinite(item.cash) &&
        Number.isFinite(item.marketValue),
    )
    .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  // Weekend balance responses repeat the preceding close and must not inflate
  // the number of independently observed market days.
  const marketDays = history.filter((item) =>
    isMarketWeekday(item.sessionDate),
  );
  const observation = book.observations?.[accountId];
  const market = observation?.market ?? history.at(-1)?.market ?? null;
  const currentMonth = accountLocalDay({
    market,
    observedAt: at,
  }).slice(0, 7);
  const months = [
    ...new Set(marketDays.map((item) => item.sessionDate.slice(0, 7))),
  ];
  const completedMonths = months
    .filter((month) => month < currentMonth)
    .map((month) => {
      const items = marketDays.filter((item) =>
        item.sessionDate.startsWith(month),
      );
      const previous = marketDays
        .filter((item) => item.sessionDate < `${month}-01`)
        .at(-1);
      const first = items[0];
      const last = items.at(-1);
      const sequence = previous ? [previous, ...items] : items;
      const maxGapDays = sequence.reduce((largest, item, index) => {
        if (index === 0) return largest;
        return Math.max(
          largest,
          dayNumber(item.sessionDate) -
            dayNumber(sequence[index - 1].sessionDate),
        );
      }, 0);
      const startDay = Number(first?.sessionDate.slice(-2));
      const endDay = Number(last?.sessionDate.slice(-2));
      const previousDay = Number(previous?.sessionDate.slice(-2));
      const baselineAt = Date.parse(
        book.accountBaselines?.[accountId]?.establishedAt ?? '',
      );
      const reasons = [];
      if (!previous || previousDay < 25)
        reasons.push('직전 월말 기준점이 없습니다.');
      if (!first || startDay > 7) reasons.push('월초 관측이 부족합니다.');
      if (!last || endDay < 25) reasons.push('월말 관측이 부족합니다.');
      if (items.length < 15) reasons.push('평일 관측이 15일 미만입니다.');
      if (maxGapDays > 7) reasons.push('관측 공백이 7일을 넘었습니다.');
      if (sequence.some((item) => item.reconciliationStatus !== 'matched'))
        reasons.push('계좌 대사 미확인 관측이 포함됐습니다.');
      if (
        !Number.isFinite(baselineAt) ||
        !previous ||
        baselineAt > Date.parse(previous.observedAt)
      )
        reasons.push('승인된 계좌 기준점이 월 시작보다 늦습니다.');
      if (!previous || !(previous.equity > 0))
        reasons.push('월수익률 시작 순자산이 없습니다.');
      const returnPct =
        previous?.equity > 0 && last
          ? (last.equity / previous.equity - 1) * 100
          : null;
      let peak = previous?.equity ?? first?.equity ?? 0;
      let maxDrawdownPct = 0;
      for (const item of sequence) {
        peak = Math.max(peak, item.equity);
        if (peak > 0)
          maxDrawdownPct = Math.min(
            maxDrawdownPct,
            (item.equity / peak - 1) * 100,
          );
      }
      return {
        month,
        qualified: reasons.length === 0,
        reasons,
        observedDays: items.length,
        maxGapDays,
        startAt: previous?.observedAt ?? null,
        endAt: last?.observedAt ?? null,
        startEquity: previous?.equity ?? null,
        endEquity: last?.equity ?? null,
        returnPct,
        maxDrawdownPct,
      };
    });
  const currentItems = marketDays.filter((item) =>
    item.sessionDate.startsWith(currentMonth),
  );
  const qualified = completedMonths.filter((item) => item.qualified);
  return {
    accountId,
    market,
    currency: observation?.currency ?? history.at(-1)?.currency ?? null,
    valuationReady: observation?.valuationComplete === true,
    dailySnapshots: history.length,
    firstSnapshotAt: history[0]?.observedAt ?? null,
    lastSnapshotAt: history.at(-1)?.observedAt ?? null,
    latestEquity: history.at(-1)?.equity ?? null,
    collectingMonth: {
      month: currentMonth,
      observedDays: currentItems.length,
    },
    completedMonthCount: completedMonths.length,
    qualifiedMonthCount: qualified.length,
    latestCompletedMonth: completedMonths.at(-1) ?? null,
    latestQualifiedMonth: qualified.at(-1) ?? null,
  };
}

function brokerPaperPerformance(book, at) {
  const accountIds = new Set([
    ...Object.keys(book.observations ?? {}),
    ...Object.keys(book.equityHistory ?? {}),
  ]);
  const accounts = [...accountIds].map((accountId) =>
    accountPerformance(book, accountId, at),
  );
  return {
    basis: 'broker_daily_equity',
    cashFlowPolicy: 'reconciliation_required',
    accounts,
    dailySnapshots: accounts.reduce(
      (sum, account) => sum + account.dailySnapshots,
      0,
    ),
    completedMonths: accounts.reduce(
      (sum, account) => sum + account.completedMonthCount,
      0,
    ),
    qualifiedMonths: accounts.reduce(
      (sum, account) => sum + account.qualifiedMonthCount,
      0,
    ),
  };
}

export function brokerPaperStatus(book, at = Date.now()) {
  const observations = book.observations ?? {};
  const baselines = book.accountBaselines ?? {};
  const activeAccounts = Object.values(book.killSwitches.accounts).filter(
    activeSwitch,
  ).length;
  const activeStrategies = Object.values(book.killSwitches.strategies).filter(
    activeSwitch,
  ).length;
  const blockers = submissionBlockers(book, {
    accountId: '__status__',
    strategyId: '__status__',
  }).filter((reason) => !reason.includes('최근 계좌 대사'));
  const accountIds = Object.keys(observations);
  if (!accountIds.length)
    blockers.push('읽기 전용 broker paper 계좌 관측값이 없습니다.');
  else if (
    accountIds.some(
      (accountId) => !brokerReconciliationAllowsTrading(book, accountId),
    )
  )
    blockers.push('모든 broker paper 계좌의 대사가 일치하지 않습니다.');
  if (accountIds.some((accountId) => !book.accountBaselines?.[accountId]))
    blockers.push('모든 broker paper 계좌에 승인된 기준점이 필요합니다.');
  if (activeAccounts)
    blockers.push(`계좌 비상정지 ${activeAccounts}건이 활성 상태입니다.`);
  if (activeStrategies)
    blockers.push(`전략 비상정지 ${activeStrategies}건이 활성 상태입니다.`);
  const accounts = accountIds.map((accountId) => {
    const observation = observations[accountId];
    const observedAt = Date.parse(observation.observedAt);
    const resolvableUnknownCancelOrderIds = book.orders
      .filter(
        (order) =>
          order.accountId === accountId &&
          order.state === 'unknown' &&
          Boolean(order.brokerOrderId) &&
          order.history.some((item) => item.to === 'cancel_pending'),
      )
      .map((order) => order.clientOrderId);
    return {
      accountId,
      market: observation.market,
      currency: observation.currency,
      observedAt: observation.observedAt,
      cash: observation.cash,
      cashBasis: observation.cashBasis,
      buyingPower: observation.buyingPower,
      exchangeRate: observation.exchangeRate,
      marketValue: observation.marketValue,
      equity: observation.equity,
      valuationComplete: observation.valuationComplete === true,
      positions: observation.positions.length,
      openOrders: observation.openOrders.length,
      executions: observation.executions.length,
      unknownOrders: book.orders.filter(
        (order) => order.accountId === accountId && order.state === 'unknown',
      ).length,
      resolvableUnknownCancels: resolvableUnknownCancelOrderIds.length,
      resolvableUnknownCancelOrderIds,
      observationFresh:
        Number.isFinite(observedAt) &&
        observedAt <= at &&
        at - observedAt <= 2 * 60_000,
      cleanForBaseline:
        observation.positions.length === 0 &&
        observation.openOrders.length === 0 &&
        observation.executions.length === 0,
      baselineAt: baselines[accountId]?.establishedAt ?? null,
      reconciliationStatus:
        book.reconciliation[accountId]?.status ?? 'not_checked',
      reconciliationTradingReady: brokerReconciliationAllowsTrading(
        book,
        accountId,
      ),
      cashReview: book.reconciliation[accountId]?.cashReview ?? null,
    };
  });
  const killSwitches = [
    book.killSwitches.system,
    ...Object.values(book.killSwitches.accounts),
    ...Object.values(book.killSwitches.strategies),
  ]
    .filter(activeSwitch)
    .map((item) => ({
      scope: item.scope,
      id: item.id,
      reason: item.reason,
      engagedAt: item.engagedAt,
      diagnostics: item.diagnostics ?? null,
    }));
  return {
    environment: 'paper',
    liveExecution: false,
    submissionReady: blockers.length === 0,
    blockers,
    readiness: { ...book.readiness },
    accounts,
    performance: brokerPaperPerformance(book, at),
    experiment: brokerExperimentSummary(book, at),
    experiments: {
      KRW: brokerExperimentSummary(book, at),
      USD: brokerExperimentSummary(book, at, 'USD'),
    },
    lastRun: book.lastRun ?? null,
    killSwitches,
    orders: book.orders.length,
    unknownOrders: book.orders.filter((order) => order.state === 'unknown')
      .length,
    activeKillSwitches:
      (activeSwitch(book.killSwitches.system) ? 1 : 0) +
      activeAccounts +
      activeStrategies,
  };
}
