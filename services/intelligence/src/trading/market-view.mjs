import { snapshotState } from './engine.mjs';
import { brokerPaperStatus, createBrokerPaperBook } from './broker-paper.mjs';
import { readHybridLedger } from './hybrid-ledger.mjs';
import {
  summarizeAutoPaperOutcomes,
  summarizeRecommendationOutcomes,
} from './recommendation-outcomes.mjs';
import { strategyConfigurationKey } from './validation-policy.mjs';

const COMPARISON_PRESENTATION = Object.freeze({
  'observation-baseline': {
    portfolioId: 'short-term',
    horizon: 'intraday',
  },
  'swing-position': {
    portfolioId: 'long-term',
    horizon: 'swing',
  },
});

function publicRisk(risk) {
  if (!risk) return undefined;
  return {
    stopPrice: risk.stopPrice,
    initialStop: risk.initialStop,
    stopDistancePct: risk.stopDistancePct,
    targetPrice: risk.targetPrice,
    trailActivatePrice: risk.trailActivatePrice,
    trailActive: Boolean(risk.trailActive),
    partialExitDone: Boolean(risk.partialExitDone),
    peakClose: risk.peakClose,
    riskBudget: risk.riskBudget,
    maxQuantity: risk.maxQuantity,
    atrAtEntry: risk.atrAtEntry,
    atrPeriod: risk.atrPeriod,
    atrBasis: risk.atrBasis,
    riskPerShare: risk.riskPerShare,
    cost: risk.cost,
    sector: risk.sector,
    strategyId: risk.strategyId,
  };
}

/**
 * The per-trade budget and the currency budget together cap how many full-risk
 * names can be open at once. When that ceiling is below maxPositions the two
 * settings disagree, and the screen has to say so rather than let the engine
 * silently skip the last entry.
 */
function riskBudgetStatus(state, accounts) {
  const config = state.config ?? {};
  return accounts.map((account) => {
    const committedRisk = state.positions
      .filter((position) => position.currency === account.currency)
      .reduce(
        (sum, position) =>
          sum +
          (position.risk?.riskPerShare ??
            (position.entryPrice * (config.stopLossPct ?? 0)) / 100) *
            position.quantity,
        0,
      );
    const currencyBudget =
      (account.equity * (config.maxPortfolioRiskPct ?? 0)) / 100;
    const perTrade = (account.equity * (config.riskPerTradePct ?? 0)) / 100;
    const fullRiskSlots =
      perTrade > 0 ? Math.floor(currencyBudget / perTrade) : 0;
    return {
      currency: account.currency,
      committedRisk,
      currencyBudget,
      availableRisk: Math.max(0, currencyBudget - committedRisk),
      perTradeBudget: perTrade,
      openPositions: state.positions.filter(
        (position) => position.currency === account.currency,
      ).length,
      maxPositions: config.maxPositions ?? 0,
      fullRiskSlots,
      // Only a warning: a tight stop uses less than the full budget, so more
      // names can still fit. It flags the disagreement, it does not predict.
      slotsConflict: fullRiskSlots < (config.maxPositions ?? 0),
    };
  });
}

function publicPosition(position) {
  return {
    id: position.id,
    symbol: position.symbol,
    name: position.name,
    currency: position.currency,
    quantity: position.quantity,
    entryPrice: position.entryPrice,
    lastPrice: position.lastPrice,
    pnl: position.pnl,
    openedAt: position.openedAt,
    markedAt: position.markedAt,
    markStale: Boolean(position.markStale),
    corporateActionBlocked: Boolean(position.corporateActionBlocked),
    risk: publicRisk(position.risk),
  };
}

function publicEvidence(evidence) {
  if (!evidence) return undefined;
  // The ledger retains the original calculation inputs. The dashboard shows
  // the decision, timestamps, checks, indicators, regime and risk plans; sending
  // a full daily price series again in every decision adds no visible detail.
  const detail = { ...evidence };
  delete detail.bars;
  delete detail.relatedNews;
  delete detail.features;
  return detail;
}

function publicPendingOrder(order) {
  return {
    id: order.id,
    symbol: order.symbol,
    currency: order.currency,
    side: order.side,
    reason: order.reason,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    sessionDate: order.sessionDate,
    decisionQuoteAt: order.decisionQuoteAt,
    strategyId: order.strategyId,
    exitKind: order.exitKind,
    exitQuantity: order.exitQuantity,
    evidence: publicEvidence(order.evidence),
  };
}

function publicDecision(record) {
  return { ...record, evidence: publicEvidence(record.evidence) };
}

function publicInstrument(instrument) {
  return {
    symbol: instrument.symbol,
    name: instrument.name,
    currency: instrument.currency,
    market: instrument.market,
    state: instrument.state,
    price: instrument.price,
    provider: instrument.provider,
    sourceUrl: instrument.sourceUrl,
    at: instrument.at,
    receivedAt: instrument.receivedAt,
    detail: instrument.detail,
    tradable: instrument.tradable,
    entryUniverseAllowed: instrument.entryUniverseAllowed,
    selectionReason: instrument.selectionReason,
    // Keep every daily chart point, using the two values the chart reads.
    bars: instrument.bars?.map(({ at, close }) => ({ at, close })),
    intraday: instrument.intraday,
    indicators: instrument.indicators,
    assessment: instrument.assessment,
    features: instrument.features && {
      atr14: instrument.features.atr14,
      distanceHigh252Pct: instrument.features.distanceHigh252Pct,
      return20: instrument.features.return20,
      extensionAtr: instrument.features.extensionAtr,
    },
    relatedNews: instrument.relatedNews,
    eventRisk: instrument.eventRisk,
  };
}

function publicBenchmark(instrument) {
  return {
    symbol: instrument.symbol,
    name: instrument.name,
    currency: instrument.currency,
    market: instrument.market,
    state: instrument.state,
    price: instrument.price,
    provider: instrument.provider,
    sourceUrl: instrument.sourceUrl,
    at: instrument.at,
    receivedAt: instrument.receivedAt,
    detail: instrument.detail,
    tradable: instrument.tradable,
    regime: instrument.regime,
  };
}

function comparisonPolicy(child) {
  const policy = child.observationPolicy ?? child.swingPolicy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy))
    return null;
  return Object.fromEntries(
    Object.entries(policy).filter(
      ([, value]) =>
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)),
    ),
  );
}

/**
 * Uptime for the stretch the ledger has actually been watching, so a month of
 * forward results can be read beside the share of that month the engine was
 * awake for. Anything before the ledger started recording its own gaps is
 * outside the window and is not claimed here.
 */
function outageSummary(state, now) {
  const since = Date.parse(state.outageWatchSince ?? '');
  if (!Number.isFinite(since)) return null;
  const elapsed = Math.max(0, Math.round((now - since) / 60_000));
  const downtime = Math.min(state.outageTotalMinutes ?? 0, elapsed);
  return {
    since: new Date(since).toISOString(),
    elapsedMinutes: elapsed,
    downtimeMinutes: downtime,
    outageCount: (state.outages ?? []).length,
    uptimePct: elapsed > 0 ? ((elapsed - downtime) / elapsed) * 100 : 100,
  };
}

/** Build the read-only dashboard DTO without rewriting the persisted ledger. */
export function buildMarketTradingView(
  state,
  archiveOrderCount,
  news,
  checkedAt,
) {
  const view = snapshotState(state);
  const hybrid = readHybridLedger(state);
  const comparisons = Object.entries(state.comparisons ?? {}).map(
    ([id, child]) => {
      const childView = snapshotState(child);
      const presentation = COMPARISON_PRESENTATION[id] ?? {
        portfolioId: 'signal-comparison',
        horizon: 'signal',
      };
      return {
        id,
        name:
          child.displayName ??
          state.strategies?.find((s) => s.id === id)?.name ??
          id,
        featured: child.featured === true,
        purpose: child.purpose ?? null,
        portfolioId: child.portfolioId ?? presentation.portfolioId,
        horizon: child.horizon ?? presentation.horizon,
        policy: comparisonPolicy(child),
        status: child.status,
        startedAt: child.startedResearchAt,
        orderCount: child.orderCount,
        positions: childView.positions.length,
        positionsDetail: childView.positions.map(publicPosition),
        pending: child.pending.length,
        pendingOrders: child.pending.map(publicPendingOrder),
        accounts: childView.accounts,
        riskBudgets: riskBudgetStatus(child, childView.accounts),
        performance: child.performance ?? {},
        config: child.config,
        lastOrders: child.orders.slice(0, 12).map(publicDecision),
        lastDecision: child.events[0]?.reason ?? '판단 대기',
      };
    },
  );
  return {
    id: state.id,
    version: state.version,
    mode: state.mode,
    status: state.status,
    tick: state.tick,
    orderCount: state.orderCount,
    updatedAt: state.updatedAt,
    lastTickAt: state.lastTickAt,
    // The windows where no quote reached the ledger. The screen shows the
    // newest one so a reader never mistakes a stopped stack for a quiet market.
    outages: (state.outages ?? []).slice(0, 10),
    uptime: outageSummary(
      state,
      Date.parse(state.marketData?.checkedAt ?? '') || Date.now(),
    ),
    config: state.config,
    marketData: state.marketData,
    eventCoverage: state.eventCoverage ?? null,
    brokerPaperSafety: brokerPaperStatus(
      state.brokerPaper ?? createBrokerPaperBook({ now: Date.now() }),
    ),
    universe: state.universe,
    instruments: state.instruments?.map(publicInstrument),
    benchmarks: state.benchmarks?.map(publicBenchmark),
    priceHistory: state.priceHistory,
    equityHistory: state.equityHistory,
    strategies: state.strategies,
    strategyComparisons: comparisons,
    accounts: view.accounts,
    riskBudgets: riskBudgetStatus(state, view.accounts),
    positions: view.positions.map(publicPosition),
    pendingOrders: state.pending.map(publicPendingOrder),
    hybridExperiment: {
      id: hybrid.id,
      version: hybrid.version,
      mode: hybrid.mode,
      updatedAt: hybrid.updatedAt ?? null,
      autoPaperTradeCount: hybrid.autoPaperTrades.length,
    },
    recommendations: hybrid.recommendations.slice(0, 50),
    recommendationActions: hybrid.actions.slice(0, 100),
    autoPaperTrades: hybrid.autoPaperTrades.slice(0, 50),
    autoPaperPerformance: summarizeAutoPaperOutcomes(hybrid.autoPaperTrades),
    recommendationPerformance: summarizeRecommendationOutcomes(
      hybrid.recommendations,
      Date.parse(checkedAt ?? '') || Date.now(),
      strategyConfigurationKey(state.config),
    ),
    orders: state.orders.map(publicDecision),
    events: state.events.map(publicDecision),
    journal: state.journal,
    archivedSimulation: {
      orderCount: archiveOrderCount ?? 0,
      preserved: true,
    },
    collector: {
      connected: true,
      checkedAt,
      items: news.slice(0, 4),
    },
  };
}
