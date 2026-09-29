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
  /** Breakout and trend entries skip names with ATR above this % of price. */
  maxAtrPct?: number;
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
  configurationKey: string;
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
    triggerPrice?: number | null;
    stopPrice: number;
    invalidationPrice?: number;
    targetPrice: number;
    initialRisk: number;
    maxQuantity: number;
    riskBudget?: number;
    stopDistancePct?: number;
    cost: CostModel;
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

export type BrokerPaperMonthlyPerformance = {
  month: string;
  qualified: boolean;
  reasons: string[];
  observedDays: number;
  maxGapDays: number;
  startAt: string | null;
  endAt: string | null;
  startEquity: number | null;
  endEquity: number | null;
  returnPct: number | null;
  maxDrawdownPct: number;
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
  hybridExperiment?: {
    id: string;
    version: number;
    mode: 'shadow';
    updatedAt: string | null;
    autoPaperTradeCount: number;
  };
  recommendations?: TradingRecommendation[];
  autoPaperTrades?: TradingAutoPaperTrade[];
  autoPaperPerformance?: AutoPaperPerformance;
  recommendationActions?: Array<{
    id: string;
    recommendationId: string;
    verdict: 'approve' | 'reject' | 'hold';
    note: string | null;
    at: string;
    shadow: boolean;
  }>;
  recommendationPerformance?: RecommendationPerformance;
  brokerPaperSafety?: {
    environment: 'paper';
    liveExecution: false;
    submissionReady: boolean;
    blockers: string[];
    readiness: {
      adapterId: string | null;
      contractVerifiedAt: string | null;
      checkedAt: string | null;
      configurationValid: boolean;
      credentialsConfigured: boolean;
      approvedMarketData: boolean;
      paperSubmissionEnabled: boolean;
      brokerConnected: boolean;
      accountReadReady: boolean;
      accountReadFailureStreak: number;
      connectionErrorCode: string | null;
      marketDataErrorCode: string | null;
      accountErrorCode: string | null;
    };
    oneShareRehearsal: {
      mode: 'start' | 'recover_exit' | 'completed' | 'blocked';
      title: string;
      detail: string;
    };
    accounts: Array<{
      accountId: string;
      market: 'KR' | 'US' | null;
      currency: 'KRW' | 'USD' | null;
      observedAt: string;
      cash: number;
      marketValue: number | null;
      equity: number | null;
      valuationComplete: boolean;
      positions: number;
      openOrders: number;
      executions: number;
      unknownOrders: number;
      resolvableUnknownCancels: number;
      resolvableUnknownCancelOrderIds: string[];
      observationFresh: boolean;
      cleanForBaseline: boolean;
      baselineAt: string | null;
      reconciliationStatus:
        | 'baseline_required'
        | 'matched'
        | 'blocked'
        | 'not_checked';
    }>;
    performance: {
      basis: 'broker_daily_equity';
      cashFlowPolicy: 'reconciliation_required';
      dailySnapshots: number;
      completedMonths: number;
      qualifiedMonths: number;
      accounts: Array<{
        accountId: string;
        market: 'KR' | 'US' | null;
        currency: 'KRW' | 'USD' | null;
        valuationReady: boolean;
        dailySnapshots: number;
        firstSnapshotAt: string | null;
        lastSnapshotAt: string | null;
        latestEquity: number | null;
        collectingMonth: { month: string; observedDays: number };
        completedMonthCount: number;
        qualifiedMonthCount: number;
        latestCompletedMonth: BrokerPaperMonthlyPerformance | null;
        latestQualifiedMonth: BrokerPaperMonthlyPerformance | null;
      }>;
    };
    killSwitches: Array<{
      scope: 'system' | 'account' | 'strategy';
      id: string | null;
      reason: string;
      engagedAt: string;
    }>;
    orders: number;
    unknownOrders: number;
    activeKillSwitches: number;
  };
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
  regimeCode: string;
  scoreBucket: string;
  evaluation: {
    policyVersion: string;
    decisionPolicyVersion: string;
    configurationKey: string;
    window: string | null;
    windowBasis: 'exchange_session';
    marketTimeZone: 'Asia/Seoul' | 'America/New_York';
    cohortKey: string | null;
    cohortStartedAt: string | null;
    eligibleFromWindow: string | null;
    fullWindowEligible: boolean;
    frozenAtCreation: boolean;
  };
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
  outcome: {
    status: 'open' | 'closed' | 'ambiguous';
    plan: NonNullable<TradingDecisionRoute['plan']>;
    maxHoldingAt: string;
    lastBarAt: string | null;
    maxFavorableR: number;
    maxAdverseR: number;
    observedBars: number;
    exitKind?: string;
    exitMarketPrice?: number;
    closedAt?: string;
    r?: number | null;
  } | null;
  reasons: string[];
  policyVersion: string;
  shadow: boolean;
  decidedAt?: string;
  closedAt?: string;
  closeReason?: string;
  revalidatedAt?: string;
  revalidatedMarketAt?: string;
  revalidatedPrice?: number;
  userVerdict?: 'approve' | 'reject' | 'hold';
};

export type TradingAutoPaperTrade = {
  id: string;
  signalKey: string;
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  market: string;
  sessionDate: string;
  strategyId: string | null;
  regimeCode: string;
  route: 'AUTO_PAPER';
  status:
    | 'awaiting_entry'
    | 'open'
    | 'closed'
    | 'ambiguous'
    | 'cancelled'
    | 'expired';
  score: number;
  createdAt: string;
  evaluatedAt: string;
  expiresAt: string;
  marketAt: string;
  signalPrice: number;
  intendedPlan: TradingDecisionRoute['plan'];
  plan: TradingDecisionRoute['plan'];
  quantity: number;
  fill: {
    price: number;
    quantity: number;
    marketOpen: number;
    slippageBps: number;
    at: string;
  } | null;
  outcome: TradingRecommendation['outcome'];
  policyVersion: string;
  configurationKey: string;
  shadow: true;
  brokerSubmitted: boolean;
  brokerPaper?: {
    accountId: string;
    market: 'KR' | 'US';
    exchange: 'KRX' | 'NASD' | 'NYSE' | 'AMEX';
    entryOrderId: string | null;
    exitOrderId: string | null;
    state: string;
    updatedAt: string;
  };
  filledAt?: string;
  closedAt?: string;
  closeReason?: string;
};

export type RecommendationPerformance = {
  count: number;
  open: number;
  ambiguous: number;
  winRate: number | null;
  winRateLow95: number | null;
  winRateHigh95: number | null;
  averageR: number | null;
  totalR: number;
  profitFactor: number | null;
  profitFactorUnbounded: boolean;
  maxDrawdownR: number;
  doubleCostTotalR: number;
  claim: string;
  byVerdict: Record<
    'approve' | 'reject' | 'hold' | 'unreviewed',
    RecommendationStats
  >;
  byStrategy: Record<string, RecommendationStats>;
  byRegime: Record<string, RecommendationStats>;
  byScoreBucket: Record<string, RecommendationStats>;
  byWindow: Record<string, RecommendationStats>;
  promotionByStrategy: Record<
    string,
    {
      evidenceKey: string;
      strategyId: string;
      market: string;
      policyVersion: string;
      decisionPolicyVersion: string;
      configurationKey: string | null;
      locked: boolean;
      eligible: boolean;
      closedTrades: number;
      averageR: number | null;
      profitFactor: number | null;
      profitFactorUnbounded: boolean;
      doubleCostCumulativeR: number;
      maxDrawdownR: number;
      completedWindows: number;
      positiveWindows: number;
      monthlyStability: MonthlyStability;
      checks: Array<{ id: string; passed: boolean }>;
    }
  >;
  validationPolicy: {
    id: string;
    criteria: Record<string, number>;
    monthlyStabilityCriteria: Record<string, number>;
    currentWindowExcluded: boolean;
  };
};

export type RecommendationStats = {
  count: number;
  winRate: number | null;
  winRateLow95: number | null;
  winRateHigh95: number | null;
  averageR: number | null;
  totalR: number;
  profitFactor: number | null;
  profitFactorUnbounded: boolean;
  maxDrawdownR: number;
  doubleCostTotalR: number;
};

export type MonthlyStability = {
  status:
    | 'collecting'
    | 'provisional_positive'
    | 'not_stable'
    | 'mature_positive'
    | 'mature_unstable';
  ready: boolean;
  mature: boolean;
  unit: 'R';
  portfolioReturnAvailable: false;
  closedTrades: number;
  completedMonths: number;
  regimes: number;
  positiveMonths: number;
  positiveMonthRate: number | null;
  meanMonthlyR: number | null;
  medianMonthlyR: number | null;
  worstMonthlyR: number | null;
  bestMonthlyR: number | null;
  meanMonthlyRLow95: number | null;
  meanMonthlyRHigh95: number | null;
  positiveAfterUncertainty: boolean;
  missing: string[];
  checks: Array<{ id: string; passed: boolean }>;
  claim: string;
};

export type AutoPaperPerformance = RecommendationStats & {
  awaitingEntry: number;
  open: number;
  ambiguous: number;
  cancelled: number;
  expired: number;
  byStrategy: Record<string, RecommendationStats>;
  byRegime: Record<string, RecommendationStats>;
  claim: string;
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
    trustedNewsItems: Array<{
      id: string;
      title: string;
      url: string | null;
      source: string;
      sourceId: string;
      matchBasis: 'stock-code' | 'company-name' | 'ticker-tag';
      trustTier: 'established-publisher';
      trustLabel: string;
      publishedAt: string;
      firstSeenAt: string;
      effectiveAt: string;
    }>;
    unverifiedNewsCount: number;
    ignoredNewsCount: number;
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
