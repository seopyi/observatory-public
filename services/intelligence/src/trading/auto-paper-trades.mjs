import {
  benchmarkLevelAt,
  entryObservation,
  planFromMarketPrice,
  validRiskPlan,
} from './forward-fill.mjs';
import { ensureHybridLedger } from './hybrid-ledger.mjs';
import { floorQuantity, quantityStep } from './quantity.mjs';
import { strategyConfigurationKey } from './validation-policy.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';

const ENTRY_TTL_MS = 5 * 60_000;
const ACTIVE = new Set(['awaiting_entry', 'open']);
const finitePositive = (value) => Number.isFinite(value) && value > 0;
const iso = (at) => new Date(at).toISOString();
const sessionKey = (instrument) =>
  instrument.sessionDate ?? instrument.at?.slice(0, 10) ?? 'unknown-session';
const configurationKey = (state, route) =>
  route.configurationKey ?? strategyConfigurationKey(state.config);

const signalKey = (state, instrument, route) =>
  [
    instrument.symbol,
    sessionKey(instrument),
    route.strategyId ?? 'no-strategy',
    route.policyVersion,
    configurationKey(state, route),
  ].join(':');

const tradeId = (state, instrument, route) =>
  [
    state.id ?? 'market',
    'auto-paper',
    signalKey(state, instrument, route),
  ].join(':');

function audit(ledger, event) {
  ledger.audit.unshift(event);
  ledger.audit = ledger.audit.slice(0, 5_000);
}

function currentRouteMatches(state, trade, instrument, now) {
  const route = instrument?.assessment?.decisionRoute;
  return (
    route?.route === 'AUTO_PAPER' &&
    route.strategyId === trade.strategyId &&
    route.policyVersion === trade.policyVersion &&
    configurationKey(state, route) === trade.configurationKey &&
    validRiskPlan(route.plan) &&
    finitePositive(route.plan.maxQuantity) &&
    instrument.eventRisk?.status === 'clear' &&
    eventEntryAllowedNow(instrument, now)
  );
}

/**
 * AUTO_PAPER is an isolated signal ledger. It waits for a later completed
 * minute, rechecks the current route and event gate, and records a simulated
 * fill at that observation's price and time, never at a past open. It cannot
 * create a broker order or mutate cash/positions.
 */
export function syncAutoPaperTrades(state, instruments, now = Date.now()) {
  const ledger = ensureHybridLedger(state);
  const current = new Map(instruments.map((item) => [item.symbol, item]));
  const indices = new Map(
    (state.benchmarks ?? []).map((item) => [item.symbol, item]),
  );

  for (const trade of ledger.autoPaperTrades) {
    if (trade.status !== 'awaiting_entry') continue;
    const instrument = current.get(trade.symbol);
    const expiresAt = Date.parse(trade.expiresAt ?? '');
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      trade.status = 'expired';
      trade.closedAt = iso(now);
      trade.closeReason = '자동 모의 진입 유효시간이 지났습니다.';
      audit(ledger, {
        type: 'auto_paper_expired',
        tradeId: trade.id,
        at: trade.closedAt,
      });
      continue;
    }
    if (!currentRouteMatches(state, trade, instrument, now)) {
      trade.status = 'cancelled';
      trade.closedAt = iso(now);
      trade.closeReason =
        instrument?.assessment?.decisionRoute?.hardBlocks?.[0] ??
        '다음 시세에서 자동 모의매매 조건이 유지되지 않았습니다.';
      audit(ledger, {
        type: 'auto_paper_cancelled',
        tradeId: trade.id,
        at: trade.closedAt,
        reason: trade.closeReason,
      });
      continue;
    }
    const observation = entryObservation(trade, instrument, now);
    if (!observation) continue;
    const route = instrument.assessment.decisionRoute;
    const plan = planFromMarketPrice(
      trade.intendedPlan,
      observation.price,
      trade.currency,
    );
    if (!plan) {
      trade.status = 'cancelled';
      trade.closedAt = iso(now);
      trade.closeReason = '다음 분봉에서 유효한 위험 계획을 만들지 못했습니다.';
      continue;
    }
    // A higher fill increases risk per share. Keep the original price-risk
    // budget and honor a smaller allowance at revalidation; never enlarge it.
    const quantity = floorQuantity(
      Math.min(
        route.plan.maxQuantity,
        trade.intendedPlan.maxQuantity,
        (trade.intendedPlan.maxQuantity * trade.intendedPlan.initialRisk) /
          plan.initialRisk,
      ),
      quantityStep(state.config, trade.currency),
    );
    if (!finitePositive(quantity)) {
      trade.status = 'cancelled';
      trade.closedAt = iso(now);
      trade.closeReason =
        '다음 분봉 가격에서 기존 위험 한도로 주문할 수 없습니다.';
      continue;
    }
    trade.status = 'open';
    trade.filledAt = observation.at;
    trade.quantity = quantity;
    trade.fill = {
      price: plan.entryPrice,
      quantity: trade.quantity,
      marketPrice: observation.price,
      marketAt: observation.marketAt,
      slippageBps: plan.cost?.slippageBps ?? 0,
      at: observation.at,
    };
    trade.plan = plan;
    const benchmark = indices.get(
      trade.benchmarkSymbol ?? instrument.benchmark,
    );
    const benchmarkEntry = benchmarkLevelAt(benchmark, observation.at);
    trade.outcome = {
      status: 'open',
      plan,
      filledAt: observation.at,
      benchmark: {
        symbol: benchmark?.symbol ?? trade.benchmarkSymbol ?? null,
        entryLevel: benchmarkEntry?.level ?? null,
        entryAt: benchmarkEntry?.at ?? null,
      },
      maxHoldingAt: iso(
        Date.parse(observation.at) +
          (state.config?.maxHoldingDays ?? 10) * 86_400_000,
      ),
      lastBarAt: null,
      maxFavorableR: 0,
      maxAdverseR: 0,
      observedBars: 0,
    };
    audit(ledger, {
      type: 'auto_paper_filled',
      tradeId: trade.id,
      symbol: trade.symbol,
      quantity: trade.quantity,
      price: plan.entryPrice,
      at: observation.at,
    });
  }

  const known = new Set(ledger.autoPaperTrades.map((item) => item.signalKey));
  for (const instrument of instruments) {
    const route = instrument.assessment?.decisionRoute;
    if (
      route?.route !== 'AUTO_PAPER' ||
      !validRiskPlan(route.plan) ||
      !finitePositive(route.plan.maxQuantity) ||
      !(Date.parse(route.expiresAt ?? '') > now) ||
      instrument.eventRisk?.status !== 'clear' ||
      instrument.eventIntelligence?.entryAllowed === false
    )
      continue;
    const key = signalKey(state, instrument, route);
    if (known.has(key)) continue;
    known.add(key);
    const createdAt = iso(now);
    const trade = {
      id: tradeId(state, instrument, route),
      signalKey: key,
      symbol: instrument.symbol,
      name: instrument.name,
      currency: instrument.currency,
      market: instrument.market,
      benchmarkSymbol: instrument.benchmark ?? null,
      sessionDate: sessionKey(instrument),
      strategyId: route.strategyId,
      regimeCode: instrument.assessment?.regime?.code ?? 'UNKNOWN',
      route: 'AUTO_PAPER',
      status: 'awaiting_entry',
      score: route.score,
      createdAt,
      evaluatedAt: route.evaluatedAt,
      expiresAt: iso(Math.min(now + ENTRY_TTL_MS, Date.parse(route.expiresAt))),
      marketAt: instrument.at,
      signalPrice: instrument.price,
      intendedPlan: route.plan,
      plan: null,
      quantity: 0,
      fill: null,
      outcome: null,
      policyVersion: route.policyVersion,
      configurationKey: configurationKey(state, route),
      shadow: true,
      brokerSubmitted: false,
    };
    ledger.autoPaperTrades.unshift(trade);
    audit(ledger, {
      type: 'auto_paper_intent_created',
      tradeId: trade.id,
      symbol: trade.symbol,
      at: createdAt,
    });
  }

  const indispensable = ledger.autoPaperTrades.filter(
    (item) => ACTIVE.has(item.status) || item.outcome?.status === 'open',
  );
  const keep = new Set(indispensable.map((item) => item.id));
  const history = ledger.autoPaperTrades.filter((item) => !keep.has(item.id));
  ledger.autoPaperTrades = [
    ...indispensable,
    ...history.slice(0, Math.max(0, 2_000 - indispensable.length)),
  ];
  ledger.updatedAt = iso(now);
  return state;
}
