import { createHash } from 'node:crypto';

export const BROKER_PAPER_SCHEMA_VERSION = 1;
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
const ADAPTER_METHODS = [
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
      credentialsConfigured: options.credentialsConfigured === true,
      approvedMarketData: options.approvedMarketData === true,
      paperSubmissionEnabled: options.paperSubmissionEnabled === true,
      brokerConnected: options.brokerConnected === true,
    },
    orders: [],
    executions: [],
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
  book.schemaVersion ??= BROKER_PAPER_SCHEMA_VERSION;
  book.liveExecution = false;
  book.readiness ??= {};
  book.readiness.adapterId ??= null;
  book.readiness.credentialsConfigured ??= false;
  book.readiness.approvedMarketData ??= false;
  book.readiness.paperSubmissionEnabled ??= false;
  book.readiness.brokerConnected ??= false;
  book.orders ??= [];
  book.executions ??= [];
  book.reconciliation ??= {};
  book.killSwitches ??= { system: null, accounts: {}, strategies: {} };
  book.killSwitches.accounts ??= {};
  book.killSwitches.strategies ??= {};
  book.audit ??= [];
  return book;
}

export function configureBrokerPaper(book, patch, at = Date.now()) {
  const allowed = [
    'adapterId',
    'credentialsConfigured',
    'approvedMarketData',
    'paperSubmissionEnabled',
    'brokerConnected',
  ];
  const connectionLost =
    book.readiness.brokerConnected === true && patch.brokerConnected === false;
  const marketDataLost =
    book.readiness.approvedMarketData === true &&
    patch.approvedMarketData === false;
  for (const key of allowed) if (key in patch) book.readiness[key] = patch[key];
  book.liveExecution = false;
  appendAudit(book, {
    type: 'readiness_changed',
    at: iso(at),
    readiness: { ...book.readiness },
  });
  if (connectionLost || marketDataLost)
    engageKillSwitch(
      book,
      {
        scope: 'system',
        reason: connectionLost
          ? 'broker paper 연결이 끊겼습니다.'
          : '승인된 거래용 시세가 중단됐습니다.',
        actor: 'system',
      },
      at,
    );
  return brokerPaperStatus(book);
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
  const ready = book.readiness;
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
  if (activeSwitch(book.killSwitches.system))
    reasons.push(`전체 비상정지: ${book.killSwitches.system.reason}`);
  if (activeSwitch(book.killSwitches.accounts[intent.accountId]))
    reasons.push(
      `계좌 비상정지: ${book.killSwitches.accounts[intent.accountId].reason}`,
    );
  if (activeSwitch(book.killSwitches.strategies[intent.strategyId]))
    reasons.push(
      `전략 비상정지: ${book.killSwitches.strategies[intent.strategyId].reason}`,
    );
  if (book.reconciliation[intent.accountId]?.status !== 'matched')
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

export function acceptBrokerOrder(book, id, brokerOrderId, at = Date.now()) {
  const order = findOrder(book, id);
  if (!brokerOrderId) throw new Error('브로커 주문 번호가 없습니다.');
  if (!['submitting', 'unknown', 'accepted'].includes(order.state))
    throw new Error(
      `${order.state} 상태에서는 접수 응답을 적용할 수 없습니다.`,
    );
  order.brokerOrderId = brokerOrderId;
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
  const previousNotional = (order.averageFillPrice ?? 0) * order.filledQuantity;
  order.filledQuantity += fill.quantity;
  order.remainingQuantity = Math.max(0, order.quantity - order.filledQuantity);
  order.averageFillPrice =
    (previousNotional + fill.price * fill.quantity) / order.filledQuantity;
  order.fees += fill.fee ?? 0;
  const execution = {
    executionId: fill.executionId,
    clientOrderId: id,
    brokerOrderId: order.brokerOrderId,
    quantity: fill.quantity,
    price: fill.price,
    fee: fill.fee ?? 0,
    at: iso(fill.at ?? at),
  };
  book.executions.unshift(execution);
  transition(
    order,
    order.remainingQuantity <= 1e-9
      ? 'filled'
      : wasCancelPending
        ? 'cancel_pending'
        : 'partially_filled',
    at,
    'broker_fill',
  );
  return { order, execution, created: true };
}

export function requestBrokerCancel(book, id, at = Date.now()) {
  const order = findOrder(book, id);
  if (!['accepted', 'partially_filled'].includes(order.state))
    throw new Error(`${order.state} 상태에서는 취소를 요청할 수 없습니다.`);
  transition(order, 'cancel_pending', at, 'cancel_requested');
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

const normalizePositions = (positions = []) =>
  new Map(positions.map((item) => [item.symbol, Number(item.quantity)]));
const normalizeOrders = (orders = []) =>
  new Set(orders.map((item) => item.clientOrderId).filter(Boolean));
const normalizeExecutions = (executions = []) =>
  new Map(
    executions
      .filter((item) => item.executionId)
      .map((item) => [
        item.executionId,
        {
          clientOrderId: item.clientOrderId ?? null,
          quantity: Number(item.quantity),
          price: Number(item.price),
          fee: Number(item.fee ?? 0),
        },
      ]),
  );

const executionMatches = (internal, broker, priceTolerance) =>
  internal &&
  broker &&
  internal.clientOrderId === broker.clientOrderId &&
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
        clientOrderId: id,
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
  const result = {
    accountId: input.accountId,
    status: differences.length ? 'blocked' : 'matched',
    at: iso(at),
    differences,
  };
  book.reconciliation[input.accountId] = result;
  appendAudit(book, { type: 'reconciliation', ...result });
  if (differences.length)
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
  };
  appendAudit(book, { type: 'kill_switch_engaged', ...parent[key] });
  return parent[key];
}

export function releaseKillSwitch(book, command, at = Date.now()) {
  if (!command.actor?.trim() || !command.reason?.trim())
    throw new Error('비상정지 해제에는 작업자와 해제 사유가 필요합니다.');
  const { parent, key } = switchContainer(book, command.scope, command.id);
  if (!activeSwitch(parent[key])) throw new Error('활성 비상정지가 없습니다.');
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

export function brokerPaperStatus(book) {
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
  if (
    !Object.values(book.reconciliation).some(
      (item) => item.status === 'matched',
    )
  )
    blockers.push('일치한 broker paper 계좌 대사가 없습니다.');
  return {
    environment: 'paper',
    liveExecution: false,
    submissionReady: blockers.length === 0,
    blockers,
    readiness: { ...book.readiness },
    orders: book.orders.length,
    unknownOrders: book.orders.filter((order) => order.state === 'unknown')
      .length,
    activeKillSwitches:
      (activeSwitch(book.killSwitches.system) ? 1 : 0) +
      activeAccounts +
      activeStrategies,
  };
}
