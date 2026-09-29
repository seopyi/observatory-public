import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  confirmBrokerCancel,
  engageKillSwitch,
  ensureBrokerPaperBook,
  expectedBrokerAccount,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  rejectBrokerOrder,
  requestBrokerCancel,
  submissionBlockers,
  validateBrokerPaperAdapter,
} from './broker-paper.mjs';
import { MARKET_SESSION } from './market-engine.mjs';

export const BROKER_ENTRY_SIGNAL_MAX_AGE_MS = 5 * 60_000;
export const BROKER_ENTRY_ORDER_TTL_MS = 2 * 60_000;
export const BROKER_EXIT_ORDER_TTL_MS = 60_000;
export const BROKER_EXIT_MAX_ATTEMPTS = 3;
export const BROKER_ACCOUNT_MAX_AGE_MS = 2 * 60_000;
export const BROKER_QUOTE_MAX_AGE_MS = 10_000;
export const BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS = 25;

export class BrokerPaperPreconditionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BrokerPaperPreconditionError';
  }
}

const OPEN = new Set([
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const CANCELLABLE = new Set(['accepted', 'partially_filled']);
const iso = (at) => new Date(at).toISOString();
const active = (value) => value?.active === true;
const finiteTime = (value) => {
  const parsed = Date.parse(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};
const localDay = (at, timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));

function hybridTrades(state) {
  return state.hybridExperiment?.autoPaperTrades ?? [];
}

function tradeFor(state, tradeId) {
  return hybridTrades(state).find((item) => item.id === tradeId) ?? null;
}

function orderFor(book, tradeId, leg) {
  return (
    book.orders.find(
      (item) => item.sourceTradeId === tradeId && item.leg === leg,
    ) ?? null
  );
}

function brokerExchange(instrument) {
  if (instrument?.currency === 'KRW')
    return { accountId: 'paper-krw', market: 'KR', exchange: 'KRX' };
  if (instrument?.currency !== 'USD') return null;
  const values = [
    instrument.exchange,
    ...(instrument.exchangeCodes ?? []),
    instrument.exchangeLabel,
  ]
    .filter(Boolean)
    .map((value) => String(value).toUpperCase());
  if (
    values.some((value) =>
      ['NMS', 'NGM', 'NCM', 'NAS', 'NASD', 'NASDAQ'].includes(value),
    )
  )
    return { accountId: 'paper-usd', market: 'US', exchange: 'NASD' };
  if (values.some((value) => ['NYQ', 'NYS', 'NYSE'].includes(value)))
    return { accountId: 'paper-usd', market: 'US', exchange: 'NYSE' };
  if (
    values.some((value) =>
      ['ASE', 'AMS', 'AMEX', 'NYSE AMERICAN'].includes(value),
    )
  )
    return { accountId: 'paper-usd', market: 'US', exchange: 'AMEX' };
  return null;
}

function attributedQuantity(book, tradeId) {
  let quantity = 0;
  for (const order of book.orders) {
    if (order.sourceTradeId !== tradeId) continue;
    if (order.leg === 'entry') quantity += Number(order.filledQuantity ?? 0);
    if (order.leg === 'exit') quantity -= Number(order.filledQuantity ?? 0);
  }
  return Math.max(0, quantity);
}

/** Realized P&L from actual broker fills closed on the account's local day. */
export function brokerDailyRealizedPnl(book, accountId, now = Date.now()) {
  const baseline = book.accountBaselines?.[accountId];
  const timeZone =
    baseline?.market === 'US' ? 'America/New_York' : 'Asia/Seoul';
  const day = localDay(now, timeZone);
  const orders = book.orders.filter((order) => order.accountId === accountId);
  const orderById = new Map(
    orders.map((order) => [order.clientOrderId, order]),
  );
  const tradeIds = new Set(
    orders.map((order) => order.sourceTradeId).filter(Boolean),
  );
  let realizedPnl = 0;
  let closedQuantity = 0;
  let unknownCost = false;
  const trades = [];
  for (const tradeId of tradeIds) {
    const entries = book.executions.filter((execution) => {
      const order = orderById.get(execution.clientOrderId);
      return order?.sourceTradeId === tradeId && order.leg === 'entry';
    });
    const exits = book.executions.filter((execution) => {
      const order = orderById.get(execution.clientOrderId);
      const at = finiteTime(execution.at);
      return (
        order?.sourceTradeId === tradeId &&
        order.leg === 'exit' &&
        at !== null &&
        localDay(at, timeZone) === day
      );
    });
    if (!exits.length) continue;
    const entryQuantity = entries.reduce(
      (sum, execution) => sum + Number(execution.quantity ?? 0),
      0,
    );
    const entryCost = entries.reduce(
      (sum, execution) =>
        sum +
        Number(execution.quantity ?? 0) * Number(execution.price ?? 0) +
        Number(execution.fee ?? 0),
      0,
    );
    if (!(entryQuantity > 0 && Number.isFinite(entryCost))) {
      unknownCost = true;
      continue;
    }
    const costPerShare = entryCost / entryQuantity;
    const tradeQuantity = exits.reduce(
      (sum, execution) => sum + Number(execution.quantity ?? 0),
      0,
    );
    const proceeds = exits.reduce(
      (sum, execution) =>
        sum +
        Number(execution.quantity ?? 0) * Number(execution.price ?? 0) -
        Number(execution.fee ?? 0),
      0,
    );
    const tradePnl = proceeds - tradeQuantity * costPerShare;
    if (!(tradeQuantity > 0 && Number.isFinite(tradePnl))) {
      unknownCost = true;
      continue;
    }
    closedQuantity += tradeQuantity;
    realizedPnl += tradePnl;
    trades.push({ tradeId, quantity: tradeQuantity, realizedPnl: tradePnl });
  }
  const accountCosts = book.accountCosts?.[accountId];
  const observedAccountCosts =
    accountCosts?.day === day ? Number(accountCosts.dayAmount ?? 0) : 0;
  if (Number.isFinite(observedAccountCosts)) realizedPnl -= observedAccountCosts;
  return {
    accountId,
    day,
    timeZone,
    realizedPnl,
    closedQuantity,
    unknownCost,
    accountCosts: observedAccountCosts,
    trades,
  };
}

function routeStillEligible(state, trade, instrument, now) {
  const route = instrument?.assessment?.decisionRoute;
  const filledAt = finiteTime(trade.filledAt);
  const marketAt = finiteTime(instrument?.at);
  return (
    trade.status === 'open' &&
    trade.outcome?.status === 'open' &&
    filledAt !== null &&
    filledAt <= now &&
    now - filledAt <= BROKER_ENTRY_SIGNAL_MAX_AGE_MS &&
    instrument?.state === 'ready' &&
    instrument?.tradable === true &&
    marketAt !== null &&
    marketAt <= now &&
    route?.route === 'AUTO_PAPER' &&
    route.strategyId === trade.strategyId &&
    route.policyVersion === trade.policyVersion &&
    route.configurationKey === trade.configurationKey &&
    instrument.eventRisk?.status === 'clear'
  );
}

function operationDescriptor(state, trade) {
  const instrument = (state.instruments ?? []).find(
    (item) => item.symbol === trade.symbol,
  );
  const broker = brokerExchange(instrument);
  return instrument && broker ? { instrument, broker } : null;
}

function sameSymbolExposure(book, accountId, symbol, tradeId) {
  return book.orders.some(
    (order) =>
      order.sourceTradeId &&
      order.accountId === accountId &&
      order.symbol === symbol &&
      order.sourceTradeId !== tradeId &&
      (OPEN.has(order.state) ||
        attributedQuantity(book, order.sourceTradeId) > 0),
  );
}

function accountAllowsMutations(
  book,
  accountId,
  strategyId,
  now,
  { riskReducing = false } = {},
) {
  const observedAt = finiteTime(book.observations?.[accountId]?.observedAt);
  return (
    (riskReducing ||
      (!active(book.killSwitches?.system) &&
        !active(book.killSwitches?.accounts?.[accountId]) &&
        !active(book.killSwitches?.strategies?.[strategyId]))) &&
    Boolean(book.accountBaselines?.[accountId]) &&
    book.reconciliation?.[accountId]?.status === 'matched' &&
    observedAt !== null &&
    observedAt <= now &&
    now - observedAt <= BROKER_ACCOUNT_MAX_AGE_MS
  );
}

function readinessAllowsMutations(book) {
  return (
    book.environment === 'paper' &&
    book.liveExecution === false &&
    book.readiness?.credentialsConfigured === true &&
    book.readiness?.approvedMarketData === true &&
    book.readiness?.paperSubmissionEnabled === true &&
    book.readiness?.brokerConnected === true &&
    book.readiness?.accountReadReady === true
  );
}

/**
 * Select exactly one durable operation. Entry is deliberately last: recovery,
 * stale-order cancellation and closing existing exposure always take priority.
 */
export function selectBrokerPaperOperation(state, now = Date.now()) {
  const book = ensureBrokerPaperBook(state, now);
  const orphan = book.orders.find((order) =>
    ['submitting', 'cancel_pending'].includes(order.state),
  );
  if (orphan)
    return {
      kind: 'orphan',
      clientOrderId: orphan.clientOrderId,
      reason:
        orphan.state === 'submitting'
          ? '재시작 뒤 주문 제출 결과를 확정할 수 없습니다.'
          : '재시작 뒤 주문 취소 결과를 확정할 수 없습니다.',
    };

  if (!readinessAllowsMutations(book)) return null;

  for (const order of book.orders) {
    if (order.leg !== 'exit' || !CANCELLABLE.has(order.state)) continue;
    const stale =
      now - (finiteTime(order.createdAt) ?? now) >= BROKER_EXIT_ORDER_TTL_MS;
    if (
      stale &&
      accountAllowsMutations(book, order.accountId, order.strategyId, now, {
        riskReducing: true,
      })
    )
      return {
        kind: 'cancel',
        clientOrderId: order.clientOrderId,
        reason: 'stale_exit_reprice',
      };
  }

  for (const order of book.orders) {
    if (order.leg !== 'entry' || !CANCELLABLE.has(order.state)) continue;
    const trade = tradeFor(state, order.sourceTradeId);
    const stale =
      now - (finiteTime(order.createdAt) ?? now) >= BROKER_ENTRY_ORDER_TTL_MS;
    if (
      !trade ||
      trade.status !== 'open' ||
      trade.outcome?.status !== 'open' ||
      stale
    )
      return { kind: 'cancel', clientOrderId: order.clientOrderId };
  }

  for (const trade of hybridTrades(state)) {
    const quantity = attributedQuantity(book, trade.id);
    if (!(quantity > 0) || trade.outcome?.status === 'open') continue;
    const entry = orderFor(book, trade.id, 'entry');
    if (entry && CANCELLABLE.has(entry.state))
      return { kind: 'cancel', clientOrderId: entry.clientOrderId };
    if (
      entry &&
      ['unknown', 'submitting', 'cancel_pending'].includes(entry.state)
    )
      continue;
    const existing = orderFor(book, trade.id, 'exit');
    if (existing) {
      if (
        existing.state === 'cancelled' &&
        existing.cancelReason === 'stale_exit_reprice'
      ) {
        const attempts = book.orders.filter(
          (order) => order.sourceTradeId === trade.id && order.leg === 'exit',
        ).length;
        if (attempts < BROKER_EXIT_MAX_ATTEMPTS) {
          const descriptor = operationDescriptor(state, trade);
          if (!descriptor) continue;
          if (
            !accountAllowsMutations(
              book,
              descriptor.broker.accountId,
              trade.strategyId,
              now,
              { riskReducing: true },
            )
          )
            continue;
          return {
            kind: 'quote',
            leg: 'exit',
            tradeId: trade.id,
            quantity,
            repriceSequence: attempts,
            ...descriptor.broker,
            symbol: trade.symbol,
          };
        }
      }
      if (['rejected', 'cancelled', 'expired'].includes(existing.state))
        return {
          kind: 'manual_block',
          scope: 'account',
          id: existing.accountId,
          reason: `청산되지 않은 자동 모의 포지션 ${trade.id}`,
        };
      continue;
    }
    const descriptor = operationDescriptor(state, trade);
    if (!descriptor) continue;
    if (
      !accountAllowsMutations(
        book,
        descriptor.broker.accountId,
        trade.strategyId,
        now,
        { riskReducing: true },
      )
    )
      continue;
    return {
      kind: 'quote',
      leg: 'exit',
      tradeId: trade.id,
      quantity,
      ...descriptor.broker,
      symbol: trade.symbol,
    };
  }

  for (const trade of hybridTrades(state)) {
    if (trade.brokerPaper?.state === 'skipped') continue;
    if (orderFor(book, trade.id, 'entry')) continue;
    const descriptor = operationDescriptor(state, trade);
    if (!descriptor) continue;
    if (!routeStillEligible(state, trade, descriptor.instrument, now)) continue;
    if (
      !accountAllowsMutations(
        book,
        descriptor.broker.accountId,
        trade.strategyId,
        now,
      ) ||
      sameSymbolExposure(
        book,
        descriptor.broker.accountId,
        trade.symbol,
        trade.id,
      )
    )
      continue;
    const daily = brokerDailyRealizedPnl(
      book,
      descriptor.broker.accountId,
      now,
    );
    const dailyLossBudget =
      Number(book.accountBaselines[descriptor.broker.accountId]?.cash ?? 0) *
      (Number(state.config?.dailyLossPct ?? 0) / 100);
    if (daily.unknownCost)
      return {
        kind: 'manual_block',
        scope: 'account',
        id: descriptor.broker.accountId,
        reason: '당일 확정손실의 진입 원가를 확인할 수 없습니다.',
      };
    if (
      daily.closedQuantity > 0 &&
      dailyLossBudget > 0 &&
      daily.realizedPnl <= -dailyLossBudget
    )
      return {
        kind: 'manual_block',
        scope: 'account',
        id: descriptor.broker.accountId,
        reason: `당일 확정손실 한도 도달: ${daily.realizedPnl.toFixed(2)} / -${dailyLossBudget.toFixed(2)}`,
      };
    return {
      kind: 'quote',
      leg: 'entry',
      tradeId: trade.id,
      ...descriptor.broker,
      symbol: trade.symbol,
      dailyRealizedPnl: daily.realizedPnl,
      dailyLossBudget,
    };
  }
  return null;
}

function validateQuote(quote, operation, now) {
  const quoteAt = finiteTime(quote?.at);
  const expectedCurrency = operation.market === 'KR' ? 'KRW' : 'USD';
  if (
    quote?.approvedForPaper !== true ||
    quote?.symbol !== operation.symbol ||
    quote?.market !== operation.market ||
    quote?.exchange !== operation.exchange ||
    quote?.currency !== expectedCurrency ||
    !(Number.isFinite(quote?.price) && quote.price > 0) ||
    quoteAt === null ||
    quoteAt > now ||
    now - quoteAt > BROKER_QUOTE_MAX_AGE_MS
  )
    throw new BrokerPaperPreconditionError(
      '10초 이내의 승인된 KIS 모의투자 시세가 필요합니다.',
    );
}

function availableCash(book, accountId) {
  const expected = expectedBrokerAccount(book, accountId);
  if (!expected) return 0;
  const reserved = book.orders
    .filter(
      (order) =>
        order.accountId === accountId &&
        order.side === 'buy' &&
        OPEN.has(order.state),
    )
    .reduce(
      (sum, order) =>
        sum +
        Number(order.remainingQuantity ?? 0) * Number(order.limitPrice ?? 0),
      0,
    );
  return Math.max(0, Number(expected.cash) - reserved);
}

/**
 * Reserve risk for both filled exposure and the unfilled remainder of live
 * entry orders. Exit orders release risk only as their fills are recorded.
 */
export function brokerPortfolioRiskReservation(book, accountId) {
  const tradeIds = new Set(
    book.orders
      .filter(
        (order) =>
          order.accountId === accountId &&
          order.leg === 'entry' &&
          order.side === 'buy' &&
          order.sourceTradeId,
      )
      .map((order) => order.sourceTradeId),
  );
  let committedRisk = 0;
  let unknownRisk = false;
  const trades = [];
  for (const tradeId of tradeIds) {
    const entries = book.orders.filter(
      (order) =>
        order.accountId === accountId &&
        order.sourceTradeId === tradeId &&
        order.leg === 'entry' &&
        order.side === 'buy' &&
        (Number(order.filledQuantity ?? 0) > 0 ||
          (OPEN.has(order.state) && Number(order.remainingQuantity ?? 0) > 0)),
    );
    const attributed = attributedQuantity(book, tradeId);
    const pending = entries
      .filter((order) => OPEN.has(order.state))
      .reduce((sum, order) => sum + Number(order.remainingQuantity ?? 0), 0);
    const potentialQuantity = attributed + pending;
    if (!(potentialQuantity > 0)) continue;
    const risks = entries.map((order) =>
      Number(order.riskSnapshot?.riskPerShare),
    );
    const hasUnknownRisk =
      !risks.length ||
      risks.some((risk) => !(Number.isFinite(risk) && risk > 0));
    if (hasUnknownRisk) {
      unknownRisk = true;
      trades.push({
        tradeId,
        attributedQuantity: attributed,
        pendingEntryQuantity: pending,
        potentialQuantity,
        riskPerShare: null,
        committedRisk: null,
      });
      continue;
    }
    const riskPerShare = Math.max(...risks);
    const tradeRisk = potentialQuantity * riskPerShare;
    committedRisk += tradeRisk;
    trades.push({
      tradeId,
      attributedQuantity: attributed,
      pendingEntryQuantity: pending,
      potentialQuantity,
      riskPerShare,
      committedRisk: tradeRisk,
    });
  }
  return { accountId, committedRisk, unknownRisk, trades };
}

function brokerRiskPerShare(plan, quotePrice) {
  const stopPrice = Number(plan?.stopPrice);
  const plannedRisk = Number(plan?.riskPerShare);
  if (
    !(Number.isFinite(stopPrice) && stopPrice > 0) ||
    !(Number.isFinite(plannedRisk) && plannedRisk > 0) ||
    !(Number.isFinite(quotePrice) && quotePrice > stopPrice)
  )
    return null;
  const feeBps = Math.max(0, Number(plan.cost?.feeBps ?? 0));
  const sellTaxBps = Math.max(0, Number(plan.cost?.sellTaxBps ?? 0));
  const slippageBps = Math.max(0, Number(plan.cost?.slippageBps ?? 0));
  const repricedRisk =
    quotePrice -
    stopPrice +
    (quotePrice * (feeBps + slippageBps)) / 10_000 +
    (stopPrice * (feeBps + sellTaxBps + slippageBps)) / 10_000;
  return Math.max(plannedRisk, repricedRisk);
}

function validateEntryQuotePlan(plan, quotePrice) {
  const entryPrice = Number(plan?.entryPrice);
  const stopPrice = Number(plan?.stopPrice);
  const targetPrice = Number(plan?.targetPrice);
  const slippageBps = Math.max(0, Number(plan?.cost?.slippageBps ?? 0));
  if (
    !(Number.isFinite(entryPrice) && entryPrice > 0) ||
    !(Number.isFinite(stopPrice) && stopPrice > 0) ||
    !(Number.isFinite(targetPrice) && targetPrice > entryPrice) ||
    !(stopPrice < entryPrice)
  )
    throw new BrokerPaperPreconditionError(
      '진입·손절·목표 가격 구조를 확인할 수 없습니다.',
    );
  if (!(quotePrice > stopPrice))
    throw new BrokerPaperPreconditionError(
      'KIS 현재가가 손절가 이하라서 기존 진입 계획이 무효입니다.',
    );
  if (quotePrice > entryPrice)
    throw new BrokerPaperPreconditionError(
      'KIS 현재가가 계획 진입가를 넘어 추격 매수를 차단했습니다.',
    );
  const signalReferencePrice = entryPrice / (1 + slippageBps / 10_000);
  const referenceDriftBps =
    ((quotePrice - signalReferencePrice) / signalReferencePrice) * 10_000;
  if (referenceDriftBps < -BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS)
    throw new BrokerPaperPreconditionError(
      'KIS 현재가가 신호 기준가에서 25bp 넘게 하락해 재평가가 필요합니다.',
    );
  return { signalReferencePrice, referenceDriftBps };
}

function entrySizing(state, book, trade, operation, quote) {
  const baseline = book.accountBaselines[operation.accountId];
  const plan = trade.plan ?? trade.intendedPlan;
  const riskPerShare = brokerRiskPerShare(plan, quote.price);
  const maxQuantity = Number(plan?.maxQuantity);
  const maxPortfolioRiskPct = Number(state.config?.maxPortfolioRiskPct);
  if (
    !baseline ||
    !(riskPerShare > 0 && maxQuantity > 0) ||
    !(maxPortfolioRiskPct > 0)
  )
    return {
      quantity: 0,
      portfolioRiskBudget: 0,
      committedRiskBefore: 0,
      availableRiskBefore: 0,
      unknownRisk: false,
      riskPerShare: null,
    };
  const feeBps = Number(plan.cost?.feeBps ?? state.config?.feeBps ?? 0);
  const unitCash = quote.price * (1 + Math.max(0, feeBps) / 10_000);
  const riskBudget =
    Number(baseline.cash) * (Number(state.config?.riskPerTradePct ?? 0) / 100);
  const allocationBudget =
    Number(baseline.cash) * (Number(state.config?.allocationPct ?? 0) / 100);
  const portfolioRiskBudget =
    Number(baseline.cash) * (maxPortfolioRiskPct / 100);
  const reservation = brokerPortfolioRiskReservation(book, operation.accountId);
  const availableRiskBefore = reservation.unknownRisk
    ? 0
    : Math.max(0, portfolioRiskBudget - reservation.committedRisk);
  const quantity = Math.max(
    0,
    Math.floor(
      Math.min(
        Number(trade.quantity ?? plan.maxQuantity),
        maxQuantity,
        riskBudget / riskPerShare,
        availableRiskBefore / riskPerShare,
        allocationBudget / unitCash,
        availableCash(book, operation.accountId) / unitCash,
      ),
    ),
  );
  return {
    quantity,
    portfolioRiskBudget,
    committedRiskBefore: reservation.committedRisk,
    availableRiskBefore,
    unknownRisk: reservation.unknownRisk,
    riskPerShare,
  };
}

/** Revalidate a selected candidate against a fresh locked state and KIS quote. */
export function buildBrokerPaperIntent(
  state,
  operation,
  quote,
  now = Date.now(),
) {
  const book = ensureBrokerPaperBook(state, now);
  const trade = tradeFor(state, operation.tradeId);
  if (!trade)
    throw new BrokerPaperPreconditionError(
      'AUTO_PAPER 원본 거래를 찾을 수 없습니다.',
    );
  validateQuote(quote, operation, now);
  const observation = book.observations[operation.accountId];
  const observedAt = finiteTime(observation?.observedAt);
  if (
    observedAt === null ||
    observedAt > now ||
    now - observedAt > BROKER_ACCOUNT_MAX_AGE_MS
  )
    throw new BrokerPaperPreconditionError(
      '2분 이내의 broker paper 계좌 관측값이 필요합니다.',
    );
  if (!book.accountBaselines[operation.accountId])
    throw new BrokerPaperPreconditionError(
      '승인된 broker paper 계좌 기준점이 없습니다.',
    );
  if (book.reconciliation[operation.accountId]?.status !== 'matched')
    throw new BrokerPaperPreconditionError(
      '최근 broker paper 계좌 대사가 일치하지 않습니다.',
    );

  const descriptor = operationDescriptor(state, trade);
  if (
    !descriptor ||
    descriptor.broker.accountId !== operation.accountId ||
    descriptor.broker.exchange !== operation.exchange
  )
    throw new BrokerPaperPreconditionError(
      '신호의 시장·거래소 매핑이 변경됐습니다.',
    );

  let quantity;
  let signalAt;
  let parentOrderId = null;
  let entryRisk = null;
  let entryQuote = null;
  if (operation.leg === 'entry') {
    if (!routeStillEligible(state, trade, descriptor.instrument, now))
      throw new BrokerPaperPreconditionError(
        'AUTO_PAPER 진입 조건이 더 이상 유효하지 않습니다.',
      );
    const plan = trade.plan ?? trade.intendedPlan;
    entryQuote = validateEntryQuotePlan(plan, quote.price);
    entryRisk = entrySizing(state, book, trade, operation, quote);
    quantity = entryRisk.quantity;
    signalAt = trade.filledAt;
  } else if (operation.leg === 'exit') {
    if (trade.outcome?.status === 'open')
      throw new BrokerPaperPreconditionError(
        'AUTO_PAPER 청산 조건이 아직 확정되지 않았습니다.',
      );
    quantity = Math.floor(attributedQuantity(book, trade.id));
    signalAt = trade.outcome?.closedAt;
    parentOrderId = orderFor(book, trade.id, 'entry')?.clientOrderId ?? null;
  } else
    throw new BrokerPaperPreconditionError(
      'broker paper 주문 구간이 올바르지 않습니다.',
    );
  if (!Number.isInteger(quantity) || quantity <= 0)
    throw new BrokerPaperPreconditionError(
      'broker paper 위험 한도에서 주문 가능한 정수 수량이 없습니다.',
    );
  if (typeof signalAt !== 'string' || !Number.isFinite(Date.parse(signalAt)))
    throw new BrokerPaperPreconditionError(
      'broker paper 주문에 연결할 확정 신호 시각이 없습니다.',
    );

  const plan = trade.plan ?? trade.intendedPlan;
  const intent = {
    session: trade.sessionDate ?? MARKET_SESSION,
    accountId: operation.accountId,
    strategyId: trade.strategyId,
    symbol: trade.symbol,
    side: operation.leg === 'entry' ? 'buy' : 'sell',
    signalAt,
    quoteAt: quote.at,
    quantity,
    orderType: 'limit',
    limitPrice: quote.price,
    sourceTradeId: trade.id,
    leg: operation.leg,
    parentOrderId,
    market: operation.market,
    exchange: operation.exchange,
    repriceSequence: operation.repriceSequence ?? 0,
    riskSnapshot: {
      entryPrice: plan?.entryPrice ?? null,
      stopPrice: plan?.stopPrice ?? null,
      targetPrice: plan?.targetPrice ?? null,
      initialRisk: plan?.initialRisk ?? null,
      riskPerShare: entryRisk?.riskPerShare ?? null,
      brokerQuotePrice: quote.price,
      portfolioRiskBudget: entryRisk?.portfolioRiskBudget ?? null,
      committedRiskBefore: entryRisk?.committedRiskBefore ?? null,
      availableRiskBefore: entryRisk?.availableRiskBefore ?? null,
      unknownExistingRisk: entryRisk?.unknownRisk ?? null,
      signalReferencePrice: entryQuote?.signalReferencePrice ?? null,
      referenceDriftBps: entryQuote?.referenceDriftBps ?? null,
      maxReferenceDriftBps:
        operation.leg === 'entry' ? BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS : null,
      dailyRealizedPnl: operation.dailyRealizedPnl ?? null,
      dailyLossBudget: operation.dailyLossBudget ?? null,
    },
  };
  const blockers = submissionBlockers(book, intent);
  if (blockers.length)
    throw new BrokerPaperPreconditionError(blockers.join(' '));
  return intent;
}

export function linkBrokerPaperOrder(state, order, at = Date.now()) {
  const trade = tradeFor(state, order.sourceTradeId);
  if (!trade) return null;
  const previous = trade.brokerPaper ?? {};
  trade.brokerPaper = {
    ...previous,
    accountId: order.accountId,
    market: order.market,
    exchange: order.exchange,
    entryOrderId:
      order.leg === 'entry'
        ? order.clientOrderId
        : (previous.entryOrderId ?? null),
    exitOrderId:
      order.leg === 'exit'
        ? order.clientOrderId
        : (previous.exitOrderId ?? null),
    state:
      order.leg === 'exit' ? `exit_${order.state}` : `entry_${order.state}`,
    updatedAt: iso(at),
  };
  trade.brokerSubmitted = Boolean(trade.brokerPaper.entryOrderId);
  return trade.brokerPaper;
}

async function transaction(client, callback) {
  await client.query('BEGIN');
  try {
    const result = await callback();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function lockedState(client) {
  return (
    await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    )
  ).rows[0]?.payload;
}

async function persistState(client, state) {
  await client.query(
    'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
    [JSON.stringify(state), MARKET_SESSION],
  );
}

async function prepareOperation(client, now) {
  return transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const operation = selectBrokerPaperOperation(state, now);
    if (!operation) return null;
    if (operation.kind === 'orphan') {
      const order = markBrokerOrderUnknown(
        book,
        operation.clientOrderId,
        operation.reason,
        now,
      );
      linkBrokerPaperOrder(state, order, now);
      await persistState(client, state);
      return { kind: 'handled' };
    }
    if (operation.kind === 'manual_block') {
      engageKillSwitch(
        book,
        {
          scope: operation.scope,
          id: operation.id,
          reason: operation.reason,
          actor: 'system',
        },
        now,
      );
      await persistState(client, state);
      return { kind: 'handled' };
    }
    if (operation.kind === 'cancel') {
      const order = requestBrokerCancel(
        book,
        operation.clientOrderId,
        now,
        operation.reason,
      );
      linkBrokerPaperOrder(state, order, now);
      await persistState(client, state);
      return { kind: 'cancel', order: { ...order } };
    }
    return operation;
  });
}

async function prepareSubmission(client, selected, quote, now) {
  return transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return null;
    const current = selectBrokerPaperOperation(state, now);
    if (
      current?.kind !== 'quote' ||
      current.tradeId !== selected.tradeId ||
      current.leg !== selected.leg
    )
      return null;
    const book = ensureBrokerPaperBook(state, now);
    const intent = buildBrokerPaperIntent(state, current, quote, now);
    const { order } = planBrokerPaperOrder(book, intent, now);
    const result = beginBrokerSubmission(book, order.clientOrderId, now);
    if (result.action !== 'submit')
      throw new Error(
        result.blockers?.join(' ') || 'broker paper 주문을 제출할 수 없습니다.',
      );
    linkBrokerPaperOrder(state, order, now);
    await persistState(client, state);
    return { ...order };
  });
}

async function finishSubmission(client, orderId, response, error, now) {
  return transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const current = book.orders.find((item) => item.clientOrderId === orderId);
    if (!current || current.state !== 'submitting') return current ?? null;
    const order = error
      ? error.lookupRequired === true
        ? markBrokerOrderUnknown(book, orderId, error.message, now)
        : rejectBrokerOrder(book, orderId, error.message, now)
      : acceptBrokerOrder(book, orderId, response.brokerOrderId, now, {
          brokerOrgNo: response.brokerOrgNo,
          market: response.market,
          exchange: response.exchange,
        });
    linkBrokerPaperOrder(state, order, now);
    await persistState(client, state);
    return order;
  });
}

async function finishCancel(client, orderId, error, now) {
  return transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const current = book.orders.find((item) => item.clientOrderId === orderId);
    if (!current || current.state !== 'cancel_pending') return current ?? null;
    const order = error
      ? markBrokerOrderUnknown(book, orderId, error.message, now)
      : confirmBrokerCancel(book, orderId, now);
    linkBrokerPaperOrder(state, order, now);
    await persistState(client, state);
    return order;
  });
}

/**
 * One operation per call keeps the external side effect bounded. The durable
 * submitting/cancel_pending state is committed before a KIS POST, so a crash
 * can only become unknown + kill switch, never an automatic duplicate retry.
 */
export function createBrokerPaperOrderRunner(
  pool,
  adapter,
  { now = Date.now } = {},
) {
  validateBrokerPaperAdapter(adapter);
  let busy = false;
  return async function runBrokerPaperOrder() {
    if (busy) return null;
    busy = true;
    const client = await pool.connect();
    let locked = false;
    try {
      locked = (
        await client.query('SELECT pg_try_advisory_lock(20260913) AS locked')
      ).rows[0].locked;
      if (!locked) return null;
      const at = now();
      const operation = await prepareOperation(client, at);
      if (!operation || operation.kind === 'handled') return operation;
      if (operation.kind === 'cancel') {
        let error = null;
        try {
          await adapter.cancelOrder(operation.order);
        } catch (caught) {
          error = caught;
        }
        return finishCancel(
          client,
          operation.order.clientOrderId,
          error,
          now(),
        );
      }
      const marketStatus = await adapter.getMarketStatus(operation);
      if (marketStatus?.verified !== true || marketStatus?.open !== true)
        return {
          kind: 'not_submitted',
          reason:
            marketStatus?.reason ||
            '브로커의 공식 거래일·정규장 상태를 확인할 수 없습니다.',
        };
      const quote = await adapter.getQuote(operation);
      let order;
      try {
        order = await prepareSubmission(client, operation, quote, now());
      } catch (error) {
        if (error instanceof BrokerPaperPreconditionError)
          return { kind: 'not_submitted', reason: error.message };
        throw error;
      }
      if (!order) return null;
      let response = null;
      let error = null;
      try {
        response = await adapter.submitOrder(order);
      } catch (caught) {
        error = caught;
      }
      return finishSubmission(
        client,
        order.clientOrderId,
        response,
        error,
        now(),
      );
    } finally {
      if (locked)
        await client
          .query('SELECT pg_advisory_unlock(20260913)')
          .catch(() => undefined);
      client.release();
      busy = false;
    }
  };
}
