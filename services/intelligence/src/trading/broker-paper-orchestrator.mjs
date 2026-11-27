import { acquireClient, releaseClient } from '../db.mjs';
import { withDeadline } from '../lib/deadline.mjs';
import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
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
  brokerAccountReadiness,
  validateBrokerPaperAdapter,
} from './broker-paper.mjs';
import { MARKET_SESSION } from './market-engine.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';
import { brokerPaperLimitPrice } from './price-limits.mjs';
import { domesticOrderDeadline } from './kis-domestic-session.mjs';
import { readBrokerState, persistBrokerState } from './broker-state-store.mjs';
import {
  brokerExperimentEntryEligible,
  syncBrokerPaperExperiment,
  brokerExperimentFor,
} from './broker-paper-experiment.mjs';
import {
  brokerIntradayEntryEligible,
  brokerIntradayEntryBlockers,
  recordBrokerIntradayDecision,
  syncBrokerIntraday,
  brokerIntradayRiskConfig,
} from './broker-intraday.mjs';
import {
  syncBrokerPositions,
  positionTrades,
  positionSleeve,
  positionBudget,
  brokerPositionEntryEligible,
  brokerPositionEntryBlockers,
  recordBrokerPositionDecision,
} from './broker-positions.mjs';

export const BROKER_ENTRY_SIGNAL_MAX_AGE_MS = 5 * 60_000;
export const BROKER_ENTRY_ORDER_TTL_MS = 2 * 60_000;
export const BROKER_EXIT_ORDER_TTL_MS = 60_000;
export const BROKER_EXIT_MAX_ATTEMPTS = 3;
export const BROKER_ACCOUNT_MAX_AGE_MS = 2 * 60_000;
export const BROKER_QUOTE_MAX_AGE_MS = 10_000;
export const BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS = 25;
export const BROKER_WORK_LOCK = 20260913;

export class BrokerPaperPreconditionError extends Error {
  constructor(message, { reasons, diagnostics } = {}) {
    super(message);
    this.name = 'BrokerPaperPreconditionError';
    this.reasons = reasons;
    this.diagnostics = diagnostics;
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
  return [
    ...(state.hybridExperiment?.autoPaperTrades ?? []),
    ...(state.brokerPaper?.experiment?.trades ?? []),
    ...(state.brokerPaper?.usExperiment?.trades ?? []),
    ...(state.brokerPaper?.intraday?.trades ?? []),
    ...positionTrades(state.brokerPaper),
  ];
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
  if (Number.isFinite(observedAccountCosts))
    realizedPnl -= observedAccountCosts;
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
  if (trade.origin === 'broker-position')
    return brokerPositionEntryEligible(state, trade, instrument, now);
  if (trade.origin === 'broker-intraday')
    return brokerIntradayEntryEligible(state, trade, instrument, now);
  if (trade.origin === 'broker-experiment')
    return brokerExperimentEntryEligible(state, trade, instrument, now);
  if (state.brokerPaper?.intraday?.enabled) return false;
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
    instrument?.provider === 'KIS Open API paper REST' &&
    instrument?.brokerPaperEligible === true &&
    marketAt !== null &&
    marketAt <= now &&
    route?.route === 'AUTO_PAPER' &&
    route.strategyId === trade.strategyId &&
    route.policyVersion === trade.policyVersion &&
    route.configurationKey === trade.configurationKey &&
    instrument.eventRisk?.status === 'clear' &&
    eventEntryAllowedNow(instrument, now)
  );
}

function operationDescriptor(state, trade) {
  const instrument =
    trade.origin === 'broker-intraday'
      ? (state.intraday?.quotes?.[trade.symbol] ?? trade.instrument)
      : ((state.instruments ?? []).find(
          (item) => item.symbol === trade.symbol,
        ) ?? (trade.origin === 'broker-position' ? trade.instrument : null));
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
    brokerAccountReadiness(book, accountId).accountReadReady === true &&
    brokerAccountReadiness(book, accountId).approvedMarketData === true &&
    (riskReducing ||
      (!active(book.killSwitches?.system) &&
        !active(book.killSwitches?.accounts?.[accountId]) &&
        !active(book.killSwitches?.strategies?.[strategyId]))) &&
    Boolean(book.accountBaselines?.[accountId]) &&
    brokerReconciliationAllowsTrading(book, accountId) &&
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
  syncBrokerPaperExperiment(state, now);
  syncBrokerIntraday(state, now);
  syncBrokerPositions(state, now);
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

  if (!readinessAllowsMutations(book)) {
    for (const trade of book.intraday?.trades ?? [])
      if (trade.status === 'awaiting_entry')
        recordBrokerIntradayDecision(
          state,
          trade,
          'blocked',
          submissionBlockers(book, {
            accountId: trade.currency === 'KRW' ? 'paper-krw' : 'paper-usd',
            strategyId: trade.strategyId,
          }),
          now,
        );
    return null;
  }

  for (const order of book.orders) {
    if (order.leg !== 'exit' || !CANCELLABLE.has(order.state)) continue;
    const createdAt = finiteTime(order.createdAt) ?? now;
    const stale =
      now >=
      (order.market === 'KR'
        ? domesticOrderDeadline(createdAt, BROKER_EXIT_ORDER_TTL_MS)
        : createdAt + BROKER_EXIT_ORDER_TTL_MS);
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
    const createdAt = finiteTime(order.createdAt) ?? now;
    const entryTtl =
      trade?.origin === 'broker-intraday' ? 60_000 : BROKER_ENTRY_ORDER_TTL_MS;
    const stale =
      now >=
      (order.market === 'KR'
        ? domesticOrderDeadline(createdAt, entryTtl)
        : createdAt + entryTtl);
    if (
      !trade ||
      (trade.status !== 'open' &&
        !(
          ['broker-experiment', 'broker-intraday', 'broker-position'].includes(
            trade.origin,
          ) && trade.status === 'awaiting_entry'
        )) ||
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
    if (!routeStillEligible(state, trade, descriptor.instrument, now)) {
      if (
        trade.origin === 'broker-position' &&
        trade.status === 'awaiting_entry'
      )
        recordBrokerPositionDecision(
          state,
          trade,
          'blocked',
          brokerPositionEntryBlockers(state, trade, descriptor.instrument, now),
          now,
        );
      if (
        trade.origin === 'broker-intraday' &&
        trade.status === 'awaiting_entry'
      )
        recordBrokerIntradayDecision(
          state,
          trade,
          'blocked',
          brokerIntradayEntryBlockers(state, trade, descriptor.instrument, now),
          now,
        );
      continue;
    }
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
    ) {
      if (trade.origin === 'broker-intraday')
        recordBrokerIntradayDecision(
          state,
          trade,
          'blocked',
          [
            ...submissionBlockers(book, {
              accountId: descriptor.broker.accountId,
              strategyId: trade.strategyId,
            }),
            ...(!book.accountBaselines?.[descriptor.broker.accountId]
              ? ['account_baseline_missing']
              : []),
            ...(!brokerReconciliationAllowsTrading(
              book,
              descriptor.broker.accountId,
            )
              ? ['account_reconciliation']
              : []),
            ...((() => {
              const at = finiteTime(
                book.observations?.[descriptor.broker.accountId]?.observedAt,
              );
              return (
                at === null || at > now || now - at > BROKER_ACCOUNT_MAX_AGE_MS
              );
            })()
              ? ['account_observation_stale']
              : []),
            ...(sameSymbolExposure(
              book,
              descriptor.broker.accountId,
              trade.symbol,
              trade.id,
            )
              ? ['existing_order_exposure']
              : []),
          ],
          now,
        );
      continue;
    }
    if (trade.origin === 'broker-intraday') {
      const sizing = entrySizing(
        state,
        book,
        trade,
        descriptor.broker,
        descriptor.instrument,
      );
      if (sizing.quantity < 1) {
        recordBrokerIntradayDecision(
          state,
          trade,
          'blocked',
          [
            ...(sizing.allocationBudget < sizing.unitCash
              ? ['one_share_allocation_budget']
              : []),
            ...(sizing.riskBudget < sizing.riskPerShare
              ? ['one_share_risk_budget']
              : []),
            ...(sizing.availableRiskBefore < sizing.riskPerShare
              ? ['portfolio_risk_budget']
              : []),
            ...(sizing.availableCash < sizing.unitCash
              ? ['available_cash']
              : []),
            ...(sizing.unknownRisk ? ['unknown_position_risk'] : []),
            ...(sizing.invalidReasons ?? []),
            'quantity_below_one',
          ],
          now,
          sizing,
        );
        continue;
      }
    }
    const daily = brokerDailyRealizedPnl(
      book,
      descriptor.broker.accountId,
      now,
    );
    const riskConfig =
      trade.origin === 'broker-intraday'
        ? brokerIntradayRiskConfig(state, trade)
        : trade.origin === 'broker-experiment'
          ? brokerExperimentFor(book, trade.currency).config
          : trade.origin === 'broker-position'
            ? positionSleeve(book, trade).config
            : state.config;
    const dailyLossBudget =
      Number(book.accountBaselines[descriptor.broker.accountId]?.cash ?? 0) *
      (Number(riskConfig?.dailyLossPct ?? 0) / 100);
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
      ...(trade.origin === 'broker-intraday'
        ? { expiresAt: trade.expiresAt }
        : {}),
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

function entrySizing(state, book, trade, operation, quote, now = Date.now()) {
  const baseline = book.accountBaselines[operation.accountId];
  const plan = trade.plan ?? trade.intendedPlan;
  const sizingPrice =
    trade.origin === 'broker-intraday' ? quote.ask : quote.price;
  const riskPerShare = brokerRiskPerShare(plan, sizingPrice);
  const maxQuantity = Number(plan?.maxQuantity);
  const riskConfig =
    trade.origin === 'broker-intraday'
      ? brokerIntradayRiskConfig(state, trade)
      : trade.origin === 'broker-experiment'
        ? brokerExperimentFor(book, trade.currency).config
        : trade.origin === 'broker-position'
          ? positionSleeve(book, trade).config
          : state.config;
  const maxPortfolioRiskPct = Number(riskConfig?.maxPortfolioRiskPct);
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
      invalidReasons: [
        ...(!baseline ? ['account_baseline_missing'] : []),
        ...(!(maxQuantity > 0) ? ['plan_quantity_invalid'] : []),
        ...(!(maxPortfolioRiskPct > 0) ? ['portfolio_risk_configuration'] : []),
        ...(sizingPrice <= Number(plan?.stopPrice) ? ['entry_below_stop'] : []),
        ...(!(riskPerShare > 0) ? ['invalid_risk_plan'] : []),
      ],
    };
  const feeBps = Number(plan.cost?.feeBps ?? riskConfig?.feeBps ?? 0);
  const unitCash = sizingPrice * (1 + Math.max(0, feeBps) / 10_000);
  const riskBudget =
    Number(baseline.cash) * (Number(riskConfig?.riskPerTradePct ?? 0) / 100);
  const allocationBudget =
    Number(baseline.cash) * (Number(riskConfig?.allocationPct ?? 0) / 100);
  const portfolioRiskBudget =
    Number(baseline.cash) * (maxPortfolioRiskPct / 100);
  const reservation = brokerPortfolioRiskReservation(book, operation.accountId);
  let availableRiskBefore = reservation.unknownRisk
    ? 0
    : Math.max(0, portfolioRiskBudget - reservation.committedRisk);
  if (trade.origin === 'broker-intraday') {
    const budget = book.intraday.budgets[trade.currency];
    const ids = new Set(book.intraday.trades.map((t) => t.id));
    const used = reservation.trades
      .filter((t) => ids.has(t.tradeId))
      .reduce((sum, t) => sum + (t.committedRisk ?? 0), 0);
    availableRiskBefore = Math.min(
      availableRiskBefore,
      Math.max(0, (budget.capital * budget.maximumRiskPct) / 100 - used),
    );
  }
  const sleeveBudget =
    trade.origin === 'broker-position'
      ? positionBudget(
          book,
          positionSleeve(book, trade),
          state.instruments,
          now,
        )
      : null;
  if (sleeveBudget)
    availableRiskBefore = Math.min(
      availableRiskBefore,
      sleeveBudget.availableRisk,
    );
  const spendableCash = Math.min(
    availableCash(book, operation.accountId),
    sleeveBudget?.availableCash ?? Infinity,
  );
  const quantity = Math.max(
    0,
    Math.floor(
      Math.min(
        Number(trade.quantity ?? plan.maxQuantity),
        maxQuantity,
        riskBudget / riskPerShare,
        availableRiskBefore / riskPerShare,
        allocationBudget / unitCash,
        spendableCash / unitCash,
      ),
    ),
  );
  return {
    quantity,
    riskBudget,
    allocationBudget,
    unitCash,
    availableCash: spendableCash,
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
  if (
    quote.executionPolicy === 'intraday-book' &&
    (!(quote.bid > 0 && quote.ask >= quote.bid) ||
      !Number.isFinite(finiteTime(quote.bookAt)) ||
      finiteTime(quote.bookAt) > now ||
      now - finiteTime(quote.bookAt) > BROKER_QUOTE_MAX_AGE_MS)
  )
    throw new BrokerPaperPreconditionError(
      '10초 이내의 장중 호가가 필요합니다.',
    );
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
  if (!brokerReconciliationAllowsTrading(book, operation.accountId))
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
    // Keep the signal's bars, event coverage and WebSocket provenance, but never
    // let a cached book override the executable quote fetched for this order.
    const entryInstrument =
      trade.origin === 'broker-intraday'
        ? {
            ...descriptor.instrument,
            price: quote.price,
            at: quote.at,
            bid: quote.bid,
            ask: quote.ask,
            bidSize: quote.bidSize,
            askSize: quote.askSize,
            bookAt: quote.bookAt,
          }
        : trade.origin === 'broker-position'
          ? {
              ...descriptor.instrument,
              price: quote.price,
              at: quote.at,
              receivedAt: quote.at,
            }
          : descriptor.instrument;
    if (!routeStillEligible(state, trade, entryInstrument, now))
      throw new BrokerPaperPreconditionError(
        'AUTO_PAPER 진입 조건이 더 이상 유효하지 않습니다.',
        trade.origin === 'broker-intraday'
          ? {
              reasons: brokerIntradayEntryBlockers(
                state,
                trade,
                entryInstrument,
                now,
              ),
              diagnostics: {
                quotePrice: quote.price,
                quoteAt: quote.at,
                bid: quote.bid,
                ask: quote.ask,
                bidSize: quote.bidSize,
                askSize: quote.askSize,
                bookAt: quote.bookAt,
                stopPrice: trade.plan?.stopPrice,
                targetPrice: trade.plan?.targetPrice,
                entryCeilingPrice: trade.plan?.entryCeilingPrice,
                signalTriggerPrice: trade.signalEvidence?.triggerPrice,
                signalBarAt: trade.signalEvidence?.barAt,
              },
            }
          : {},
      );
    const plan = trade.plan ?? trade.intendedPlan;
    if (trade.origin === 'broker-intraday') {
      const drift = (quote.price / plan.referenceLastPrice - 1) * 10_000;
      const reasons = [
        ...(quote.executionPolicy !== 'intraday-book'
          ? ['fresh_book_required']
          : []),
        ...(!(quote.ask > plan.stopPrice) || !(quote.price > plan.stopPrice)
          ? ['entry_below_stop']
          : []),
        ...(!(quote.ask <= plan.entryCeilingPrice)
          ? ['ask_above_entry_ceiling']
          : []),
        ...(!Number.isFinite(drift) ||
        drift < -BROKER_ENTRY_MAX_REFERENCE_DRIFT_BPS
          ? ['signal_price_drift']
          : []),
      ];
      if (reasons.length)
        throw new BrokerPaperPreconditionError(
          '장중 신호 가격·매도 호가·손절 조건이 변경됐습니다.',
          {
            reasons,
            diagnostics: {
              quotePrice: quote.price,
              bid: quote.bid,
              ask: quote.ask,
              quoteAt: quote.at,
              bookAt: quote.bookAt,
              stopPrice: plan.stopPrice,
              entryCeilingPrice: plan.entryCeilingPrice,
              signalReferencePrice: plan.referenceLastPrice,
              driftBps: drift,
            },
          },
        );
      entryQuote = {
        signalReferencePrice: plan.referenceLastPrice,
        referenceDriftBps: drift,
      };
    } else entryQuote = validateEntryQuotePlan(plan, quote.price);
    entryRisk = entrySizing(state, book, trade, operation, quote, now);
    quantity = entryRisk.quantity;
    signalAt = [
      'broker-experiment',
      'broker-intraday',
      'broker-position',
    ].includes(trade.origin)
      ? trade.signalAt
      : trade.filledAt;
  } else if (operation.leg === 'exit') {
    if (trade.outcome?.status === 'open')
      throw new BrokerPaperPreconditionError(
        'AUTO_PAPER 청산 조건이 아직 확정되지 않았습니다.',
      );
    quantity = Math.floor(attributedQuantity(book, trade.id));
    signalAt =
      trade.origin === 'broker-intraday'
        ? trade.outcome?.requestedAt
        : trade.outcome?.closedAt;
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
    limitPrice: brokerPaperLimitPrice(
      quote,
      operation.leg === 'entry' ? 'buy' : 'sell',
    ),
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
      ...(trade.origin === 'broker-position'
        ? {
            horizon: trade.horizon,
            signalDailyAsOf: trade.signalEvidence?.dailyAsOf ?? null,
          }
        : {}),
      ...(trade.origin === 'broker-intraday' && operation.leg === 'entry'
        ? {
            signalExpiresAt: trade.expiresAt,
            signalTriggerPrice: trade.signalEvidence?.triggerPrice ?? null,
            signalBarAt: trade.signalEvidence?.barAt ?? null,
            signalCompletedClose: trade.signalEvidence?.completedClose ?? null,
          }
        : {}),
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
  if (
    trade.origin === 'broker-intraday' &&
    operation.leg === 'entry' &&
    intent.limitPrice < quote.ask
  )
    throw new BrokerPaperPreconditionError(
      '현재 매도 호가에 맞는 지정가를 만들 수 없습니다.',
    );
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
  return readBrokerState(client, { lock: true });
}

async function persistState(client, state) {
  await persistBrokerState(client, state);
}

async function prepareOperation(client, now) {
  return transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const operation = selectBrokerPaperOperation(state, now);
    if (!operation) {
      if (
        book.experiment?.enabled ||
        book.usExperiment?.enabled ||
        book.intraday?.enabled
      )
        await persistState(client, state);
      return null;
    }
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
    if (
      book.experiment?.enabled ||
      book.usExperiment?.enabled ||
      book.intraday?.enabled ||
      book.positionStrategies?.enabled
    )
      await persistState(client, state);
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
    const trade = tradeFor(state, order.sourceTradeId);
    if (trade?.origin === 'broker-position')
      recordBrokerPositionDecision(
        state,
        trade,
        error
          ? error.lookupRequired
            ? 'submission_unknown'
            : 'submission_rejected'
          : 'submitted',
        error
          ? [String(error.code ?? error.message)]
          : ['주문 접수 · 체결 조회 대기'],
        now,
        {
          leg: order.leg,
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
        },
      );
    if (trade?.origin === 'broker-intraday')
      recordBrokerIntradayDecision(
        state,
        trade,
        error
          ? error.lookupRequired
            ? 'submission_unknown'
            : 'submission_rejected'
          : 'submitted',
        error
          ? [String(error.code ?? error.message)]
          : ['broker_order_accepted'],
        now,
        {
          leg: order.leg,
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
        },
      );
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

async function recordNoSubmission(
  client,
  operation,
  stage,
  reasons,
  now,
  diagnostics,
) {
  const reason = Array.isArray(reasons) ? reasons.join(', ') : reasons;
  await transaction(client, async () => {
    const state = await lockedState(client);
    if (!state) return;
    const trade = tradeFor(state, operation.tradeId);
    if (trade)
      recordBrokerPositionDecision(
        state,
        trade,
        stage,
        Array.isArray(reasons) ? reasons : [reason],
        now,
        diagnostics,
      );
    if (trade)
      recordBrokerIntradayDecision(
        state,
        trade,
        stage,
        Array.isArray(reasons) ? reasons : [reason],
        now,
        diagnostics,
      );
    await persistState(client, state);
  });
  return {
    kind: 'not_submitted',
    tradeId: operation.tradeId,
    symbol: operation.symbol,
    side: operation.leg === 'entry' ? 'buy' : 'sell',
    reason,
  };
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
    let client;
    let locked = false;
    let discard = false;
    try {
      client = await acquireClient(pool);
      locked = (
        await client.query(
          `SELECT pg_try_advisory_lock(${BROKER_WORK_LOCK}) AS locked`,
        )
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
        return await finishCancel(
          client,
          operation.order.clientOrderId,
          error,
          now(),
        );
      }
      let order;
      const readStartedAt = now();
      try {
        const remaining = operation.expiresAt
          ? Date.parse(operation.expiresAt) - now()
          : 30_000;
        const { marketStatus, quote } = await withDeadline(
          async (signal) => {
            const input = { ...operation, signal, priority: 10 };
            const marketStatus = await adapter.getMarketStatus(input);
            signal.throwIfAborted();
            if (marketStatus?.verified !== true || marketStatus?.open !== true)
              return { marketStatus };
            const quote = await adapter.getQuote(input);
            signal.throwIfAborted();
            return { marketStatus, quote };
          },
          {
            timeoutMs: Math.max(1, Math.min(60_000, remaining)),
            message: 'broker_order_read_deadline',
          },
        );
        if (marketStatus?.verified !== true || marketStatus?.open !== true)
          return await recordNoSubmission(
            client,
            operation,
            'market_closed',
            marketStatus?.reason ||
              '브로커의 공식 거래일·정규장 상태를 확인할 수 없습니다.',
            now(),
          );
        order = await prepareSubmission(client, operation, quote, now());
      } catch (error) {
        if (error instanceof BrokerPaperPreconditionError)
          return await recordNoSubmission(
            client,
            operation,
            'submission_precondition',
            error.reasons?.length ? error.reasons : error.message,
            now(),
            { ...error.diagnostics, preflightMs: now() - readStartedAt },
          );
        if (operation.tradeId?.startsWith('kis-intraday:'))
          return await recordNoSubmission(
            client,
            operation,
            error.name === 'TimeoutError' ? 'preflight_timeout' : 'quote_error',
            error.name === 'TimeoutError'
              ? 'BROKER_ORDER_READ_DEADLINE'
              : String(error.code ?? 'KIS_QUOTE_ERROR'),
            now(),
            {
              preflightMs: now() - readStartedAt,
              requestPath: error.requestPath ?? null,
            },
          );
        throw error;
      }
      if (!order)
        return await recordNoSubmission(
          client,
          operation,
          'selection_changed',
          'fresh_signal_selection_changed',
          now(),
          { preflightMs: now() - readStartedAt },
        );
      let response = null;
      let error = null;
      try {
        response = await adapter.submitOrder(order);
      } catch (caught) {
        error = caught;
      }
      return await finishSubmission(
        client,
        order.clientOrderId,
        response,
        error,
        now(),
      );
    } finally {
      if (locked)
        await client
          .query(`SELECT pg_advisory_unlock(${BROKER_WORK_LOCK})`)
          .catch(() => {
            discard = true;
          });
      releaseClient(client, discard);
      busy = false;
    }
  };
}
