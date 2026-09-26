import { ensureHybridLedger } from './hybrid-ledger.mjs';
import { strategyConfigurationKey } from './validation-policy.mjs';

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

function currentRouteMatches(state, trade, instrument) {
  const route = instrument?.assessment?.decisionRoute;
  return (
    route?.route === 'AUTO_PAPER' &&
    route.strategyId === trade.strategyId &&
    route.policyVersion === trade.policyVersion &&
    configurationKey(state, route) === trade.configurationKey &&
    route.plan?.initialRisk > 0 &&
    route.plan?.maxQuantity > 0 &&
    instrument.eventRisk?.status === 'clear'
  );
}

function entryPlan(route, open, currency) {
  const source = route.plan;
  const scale = currency === 'KRW' ? 1 : 100;
  const rounded = (value) => Math.round(value * scale) / scale;
  const entryPrice = rounded(
    open * (1 + (source.cost?.slippageBps ?? 0) / 10_000),
  );
  const riskRatio = source.initialRisk / source.entryPrice;
  const initialRisk = rounded(entryPrice * riskRatio);
  const rewardRisk =
    (source.targetPrice - source.entryPrice) / source.initialRisk;
  if (!(finitePositive(entryPrice) && finitePositive(initialRisk))) return null;
  return {
    ...source,
    entryPrice,
    stopPrice: rounded(entryPrice - initialRisk),
    invalidationPrice: rounded(entryPrice - initialRisk),
    targetPrice: rounded(entryPrice + initialRisk * rewardRisk),
    initialRisk,
  };
}

/**
 * AUTO_PAPER is an isolated signal ledger. It waits for a later completed
 * minute, rechecks the current route and event gate, and only then records a
 * simulated fill. It cannot create a broker order or mutate cash/positions.
 */
export function syncAutoPaperTrades(state, instruments, now = Date.now()) {
  const ledger = ensureHybridLedger(state);
  const current = new Map(instruments.map((item) => [item.symbol, item]));

  for (const trade of ledger.autoPaperTrades) {
    if (trade.status !== 'awaiting_entry') continue;
    const instrument = current.get(trade.symbol);
    if (Date.parse(trade.expiresAt) <= now) {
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
    if (!currentRouteMatches(state, trade, instrument)) {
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
    const entryBar = (instrument.intraday?.oneMinute ?? [])
      .filter((bar) => {
        const barAt = Date.parse(bar.at);
        return (
          Number.isFinite(barAt) &&
          barAt > Date.parse(trade.marketAt) &&
          barAt <= now &&
          finitePositive(bar.open)
        );
      })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    if (!entryBar) continue;
    const route = instrument.assessment.decisionRoute;
    const plan = entryPlan(route, entryBar.open, trade.currency);
    if (!plan) {
      trade.status = 'cancelled';
      trade.closedAt = iso(now);
      trade.closeReason = '다음 분봉에서 유효한 위험 계획을 만들지 못했습니다.';
      continue;
    }
    trade.status = 'open';
    trade.filledAt = entryBar.at;
    trade.quantity = route.plan.maxQuantity;
    trade.fill = {
      price: plan.entryPrice,
      quantity: trade.quantity,
      marketOpen: entryBar.open,
      slippageBps: plan.cost?.slippageBps ?? 0,
      at: entryBar.at,
    };
    trade.plan = plan;
    trade.outcome = {
      status: 'open',
      plan,
      maxHoldingAt: iso(
        Date.parse(entryBar.at) +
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
      at: entryBar.at,
    });
  }

  const known = new Set(ledger.autoPaperTrades.map((item) => item.signalKey));
  for (const instrument of instruments) {
    const route = instrument.assessment?.decisionRoute;
    if (
      route?.route !== 'AUTO_PAPER' ||
      !route.plan?.initialRisk ||
      !route.plan?.maxQuantity ||
      instrument.eventRisk?.status !== 'clear'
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
