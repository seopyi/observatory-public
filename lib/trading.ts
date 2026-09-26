export type TradingConfig = {
  allocationPct: number;
  maxPositions: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxHoldingTicks?: number;
  maxHoldingDays?: number;
  minVolumeRatio?: number;
  maxPriceAboveSmaPct?: number;
  riskPerTradePct?: number;
  maxPortfolioRiskPct?: number;
  maxSectorPct?: number;
  atrStopMultiple?: number;
  atrTrailMultiple?: number;
  trailActivateR?: number;
  rewardRiskMultiple?: number;
  partialExitPct?: number;
  correlationThreshold?: number;
  maxCorrelatedPct?: number;
  slippageIlliquidMultiple?: number;
  /** Research switches frozen into the featured B2 accounts. */
  swingMinSignals?: number;
  structureExit?: number;
  swingIndexSma200?: number;
  fractionalUsd?: number;
  dailyLossPct: number;
  feeBps: number;
  slippageBps: number;
};

export type TradingHorizon = 'intraday' | 'swing' | 'signal';

export type TradingDecisionRoute = {
  route: 'AUTO_PAPER' | 'REVIEW' | 'WATCH' | 'BLOCK';
  score: number;
  scoreMeaning: string;
  policyVersion: string;
  evaluatedAt: string;
  expiresAt: string;
  strategyId: string | null;
  hardBlocks: string[];
  reviewReasons: string[];
  components: Array<{
    key: string;
    label: string;
    score: number;
    max: number;
    reasons: string[];
  }>;
  plan: {
    entryPrice: number;
    stopPrice: number;
    targetPrice: number;
    maxQuantity: number;
    riskBudget?: number;
    stopDistancePct?: number;
  } | null;
  shadow: boolean;
  automationEligible: boolean;
};

export type TradingPolicy = Record<string, string | number | boolean>;

export type TradingPosition = {
  id: string;
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  quantity: number;
  entryPrice: number;
  lastPrice: number;
  pnl: number;
  openedAt: string;
  markedAt?: string;
  markStale?: boolean;
  corporateActionBlocked?: boolean;
  risk?: RiskPlan;
};

export type TradingPendingOrder = {
  id: string;
  symbol: string;
  currency?: 'KRW' | 'USD';
  side: 'buy' | 'sell';
  reason: string;
  createdAt: string;
  expiresAt?: string;
  sessionDate?: string;
  decisionQuoteAt?: string;
  strategyId?: string;
  exitKind?: 'full' | 'partial';
  exitQuantity?: number;
  evidence?: TradingEvidence;
};

export type TradingSnapshot = {
  version: number;
  mode: 'simulation' | 'market-paper';
  marketData?: {
    provider: string;
    status: string;
    checkedAt: string | null;
    nextCheckAt: string | null;
    intervalSeconds: number;
    description: string;
  };
  eventCoverage?: {
    status: 'connected' | 'stale' | 'unavailable';
    source: string;
    checkedAt: string | null;
    reason: string | null;
  } | null;
  instruments?: MarketInstrument[];
  universe?: {
    status: string;
    totalCount: number;
    eligibleCount: number;
    excludedCount?: number;
    candidateCount: number;
    checkedAt: string | null;
    refreshSeconds: number;
    scope?: string;
    priceNote?: string;
    markets: Array<{
      name: string;
      status: string;
      listed: number;
      withPrice: number;
      note: string;
    }>;
  };
  priceHistory?: Record<string, Array<{ at: string; price: number }>>;
  benchmarks?: Array<MarketInstrument & { regime: MarketRegime }>;
  strategies?: Array<{
    id: string;
    name: string;
    status: string;
    description: string;
    source?: string;
  }>;
  strategyComparisons?: Array<{
    id: string;
    name: string;
    /** The accounts the screen leads with; the rest are archived research. */
    featured?: boolean;
    purpose?: string | null;
    portfolioId: string;
    horizon: TradingHorizon;
    policy: TradingPolicy | null;
    status: string;
    startedAt: string;
    orderCount: number;
    positions: number;
    positionsDetail: TradingPosition[];
    pending: number;
    pendingOrders: TradingPendingOrder[];
    accounts: TradingSnapshot['accounts'];
    riskBudgets?: RiskBudgetStatus[];
    performance: Record<string, { maxDrawdownPct: number }>;
    config: TradingConfig;
    lastDecision: string;
    lastOrders?: TradingSnapshot['orders'];
  }>;
  pendingOrders?: TradingPendingOrder[];
  recommendations?: TradingRecommendation[];
  recommendationActions?: Array<{
    id: string;
    recommendationId: string;
    verdict: 'approve' | 'reject' | 'hold';
    note: string | null;
    at: string;
    shadow: boolean;
  }>;
  archivedSimulation?: { orderCount: number; preserved: boolean };
  status: 'paused' | 'running' | 'stopped';
  tick: number;
  orderCount: number;
  updatedAt: string;
  lastTickAt: string | null;
  /** Uptime over the stretch the ledger has been recording its own gaps. */
  uptime?: {
    since: string;
    elapsedMinutes: number;
    downtimeMinutes: number;
    outageCount: number;
    uptimePct: number;
  } | null;
  /** Windows where no quote reached the ledger, newest first. */
  outages?: Array<{
    id: string;
    from: string;
    to: string;
    minutes: number;
    positionsHeld: number;
    pendingOrders: number;
  }>;
  config: TradingConfig;
  accounts: Array<{
    currency: 'KRW' | 'USD';
    initialCash: number;
    cash: number;
    equity: number;
    pnl: number;
    realizedPnl: number;
    fees: number;
    blocked: boolean;
  }>;
  riskBudgets?: RiskBudgetStatus[];
  positions: TradingPosition[];
  orders: Array<{
    id: string;
    eventId: string;
    symbol: string;
    name: string;
    currency: 'KRW' | 'USD';
    side: 'buy' | 'sell';
    quantity: number;
    price: number;
    fee: number;
    reason: string;
    filledAt: string;
    evidence?: TradingEvidence;
    quote?: { at: string; receivedAt: string; provider: string };
  }>;
  events: Array<{
    id: string;
    title: string;
    symbol: string;
    name: string;
    kind: string;
    decision: 'buy' | 'skip' | 'exit';
    reason: string;
    observedAt: string;
    synthetic: boolean;
    evidence?: TradingEvidence;
  }>;
  equityHistory: Array<{ at: string; KRW: number; USD: number }>;
  journal: Array<{ id: string; at: string; message: string }>;
  collector: {
    connected: boolean;
    checkedAt: string | null;
    items: Array<{
      id: string;
      title: string;
      source: string;
      url: string | null;
    }>;
  };
};

export type TradingRecommendation = {
  id: string;
  signalKey: string;
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  market: string;
  strategyId: string | null;
  setup: string;
  status:
    | 'pending'
    | 'held'
    | 'approved_pending_revalidation'
    | 'approved_shadow'
    | 'rejected'
    | 'expired'
    | 'invalidated';
  score: number;
  latestScore: number;
  scoreMeaning: string;
  createdAt: string;
  evaluatedAt: string;
  lastEvaluatedAt: string;
  expiresAt: string;
  marketAt: string;
  price: number;
  plan: TradingDecisionRoute['plan'];
  reasons: string[];
  policyVersion: string;
  shadow: boolean;
  decidedAt?: string;
  closedAt?: string;
  closeReason?: string;
  revalidatedAt?: string;
  revalidatedMarketAt?: string;
  revalidatedPrice?: number;
};

export type TradingEvidence = {
  strategy: string;
  source: string;
  sourceUrl: string;
  decisionAt: string;
  marketAt: string;
  receivedAt: string;
  price: number;
  checks: Array<{ label: string; passed: boolean; value: string }>;
  indicators: {
    sma20: number;
    sma60: number;
    volumeRatio: number;
    asOf: string;
  };
  newsUsedForDecision: boolean;
  regime?: MarketRegime;
  relativeStrength?: number | null;
  risk?: RiskPlan;
  fillRisk?: RiskPlan;
  fillSizing?: SizingPlan;
  missingEvidence?: string[];
};

export type RiskPlan = {
  stopPrice: number;
  initialStop?: number;
  stopDistancePct?: number;
  targetPrice: number;
  trailActivatePrice?: number;
  trailActive?: boolean;
  partialExitDone?: boolean;
  peakClose?: number;
  riskBudget: number;
  maxQuantity: number;
  atrAtEntry: number;
  atrPeriod?: number;
  atrBasis?: string;
  riskPerShare: number;
  cost?: CostModel;
  sector?: string;
  strategyId?: string;
};

/**
 * Assumed trading cost for one name. The configured slippage is the baseline for
 * a large, calm listing; thinness and volatility each scale it up and the worse
 * of the two wins.
 */
export type CostModel = {
  feeBps: number;
  baselineSlippageBps: number;
  slippageBps: number;
  multiple: number;
  liquidityFactor: number;
  volatilityFactor: number;
  averageTradingValue20: number | null;
  atrPct: number | null;
  basis: 'liquidity' | 'volatility';
};

/** Each rung of the order-size ladder, in the order the engine applies them. */
export type SizingPlan = {
  currency: 'KRW' | 'USD';
  accountEquity: number;
  cost: CostModel;
  fillPrice: number;
  unitCost: number;
  budget: number;
  capBudget: number;
  sectorBudget: number;
  sectorExposure: number;
  clusterBudget: number | null;
  clusterExposure: number;
  clusterMembers: Array<{
    symbol: string;
    correlation: number | null;
    value: number;
  }>;
  cash: number;
  stopPrice: number | null;
  stopDistancePct: number | null;
  riskBudget: number | null;
  riskPerShare: number | null;
  committedRisk: number | null;
  availableRisk: number | null;
  riskQuantity: number | null;
  capQuantity: number | null;
  sectorQuantity: number | null;
  clusterQuantity: number | null;
  cashQuantity: number | null;
  liquidityQuantity: number;
  quantity: number;
  weightPct: number;
  boundBy:
    | 'risk'
    | 'cap'
    | 'sector'
    | 'cluster'
    | 'cash'
    | 'liquidity'
    | 'fees';
  boundLabel: string;
};

export type RiskBudgetStatus = {
  currency: 'KRW' | 'USD';
  committedRisk: number;
  currencyBudget: number;
  availableRisk: number;
  perTradeBudget: number;
  openPositions: number;
  maxPositions: number;
  fullRiskSlots: number;
  slotsConflict: boolean;
};
export type MarketRegime = {
  code: string;
  label: string;
  benchmark: string;
  return20?: number;
  volatility?: number;
  sourceUrl?: string;
};

export type MarketInstrument = {
  symbol: string;
  entryUniverseAllowed?: boolean;
  selectionReason?: string;
  bars?: Array<{
    at: string;
    date: string;
    close: number;
    adjustedClose: number;
    volume: number;
  }>;
  intraday?: {
    provider: string;
    receivedAt: string;
    delayNote: string;
    oneMinute: IntradayBar[];
    fiveMinute: IntradayBar[];
  };
  name: string;
  currency: 'KRW' | 'USD';
  market: string;
  state: 'ready' | 'closed' | 'stale' | 'error';
  price?: number;
  provider: string;
  sourceUrl?: string;
  at?: string;
  receivedAt: string;
  detail: string;
  tradable: boolean;
  indicators?: {
    sma20: number;
    sma60: number;
    volumeRatio: number;
    asOf: string;
    priceAboveSmaPct: number;
  };
  assessment: {
    eligible: boolean;
    reason: string;
    checks: Array<{ label: string; passed: boolean; value: string }>;
    setup?: string;
    regime?: MarketRegime;
    relativeStrength?: number | null;
    candidates?: Array<{
      id: string;
      name: string;
      eligible: boolean;
      checks: Array<{ label: string; passed: boolean; value: string }>;
    }>;
    decisionRoute?: TradingDecisionRoute;
  };
  features?: {
    atr14: number | null;
    distanceHigh252Pct: number | null;
    return20: number;
    extensionAtr: number | null;
  };
  relatedNews?: Array<{
    id: string;
    title: string;
    url: string | null;
    source: string;
  }>;
  eventRisk?: {
    status: 'unknown' | 'clear' | 'caution' | 'blocked';
    policyVersion: string;
    assessedAt: string;
    reasons: string[];
    officialItems: Array<{
      id: string;
      title: string;
      url: string | null;
      category: string;
      corrected: boolean;
      firstSeenAt: string;
    }>;
    unverifiedNewsCount: number;
  };
};

export type IntradayBar = {
  at: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
