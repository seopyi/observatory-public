import {
  createState,
  addJournal,
  equity,
  execute,
  riskCheck,
  validateConfig,
  DEFAULT_CONFIG,
} from './engine.mjs';
import {
  STRATEGIES,
  strategyAssessment,
  planRisk,
  OBSERVATION_STRATEGY,
  OBSERVATION_POLICY,
  SWING_STRATEGY,
  SWING_POLICY,
} from './strategies.mjs';
import { classifyRegime, costModel, returnCorrelation } from './features.mjs';
import { priceLimitState } from './price-limits.mjs';
import { ensureBrokerPaperBook } from './broker-paper.mjs';
import { syncAutoPaperTrades } from './auto-paper-trades.mjs';
import {
  strategyConfigurationKey,
  strategyEvidenceKey,
} from './validation-policy.mjs';
import { floorQuantity, quantityStep, roundQuantity } from './quantity.mjs';
import { routeTradeDecision } from './decision-router.mjs';
import {
  decideRecommendation,
  syncRecommendations,
} from './recommendations.mjs';
import {
  syncStrategyEvidenceFromRecommendations,
  updateRecommendationOutcomes,
} from './recommendation-outcomes.mjs';
import { syncWeeklyReview, weeklyStrategyCommand } from './weekly-review.mjs';
import { syncEventStudy } from './event-study.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';
import { compactComparisonMarketData } from './broker-state-store.mjs';

export const MARKET_SESSION = 'market-v1';
export const MARKET_CONFIG = Object.freeze({
  allocationPct: 10,
  maxPositions: 4,
  stopLossPct: 3,
  takeProfitPct: 5,
  dailyLossPct: 2,
  feeBps: 5,
  slippageBps: 15,
  maxHoldingDays: 10,
  minVolumeRatio: 1.2,
  maxPriceAboveSmaPct: 8,
  riskPerTradePct: 0.5,
  maxPortfolioRiskPct: 1.5,
  maxSectorPct: 20,
  atrStopMultiple: 1.5,
  atrTrailMultiple: 2,
  trailActivateR: 1,
  rewardRiskMultiple: 2,
  partialExitPct: 50,
  correlationThreshold: 0.7,
  maxCorrelatedPct: 25,
  slippageIlliquidMultiple: 3,
  // Breakout and trend entries skip names whose ATR is above this share of the
  // price. Swing and B2 accounts carry the key but never read it.
  maxAtrPct: 10,
  // 0 keeps the original binary gate: enter only in a clear uptrend. Above 0 it
  // opens the sideways regime at that fraction of the per-trade risk budget, so
  // a less certain market is traded smaller rather than not at all.
  sidewaysRiskMultiple: 0,
});

export const OBSERVATION_CONFIG = Object.freeze({
  ...MARKET_CONFIG,
  allocationPct: 2,
  maxPositions: 2,
  riskPerTradePct: 0.1,
  maxPortfolioRiskPct: 0.2,
  maxSectorPct: 5,
  dailyLossPct: 1,
  // Intraday positions exit on the 30-minute clock, so a scale-out at the
  // reward target and a daily-close trail have no room to act.
  partialExitPct: 0,
});

export const SWING_CONFIG = Object.freeze({
  ...MARKET_CONFIG,
  allocationPct: 8,
  maxPositions: 4,
  riskPerTradePct: 0.35,
  maxPortfolioRiskPct: 1.2,
  maxSectorPct: 20,
  dailyLossPct: 1.5,
  maxHoldingDays: SWING_POLICY.maxHoldingDays,
  minVolumeRatio: SWING_POLICY.minVolumeRatio,
  atrStopMultiple: 2,
  atrTrailMultiple: 2.5,
  trailActivateR: 1,
  rewardRiskMultiple: 2,
  partialExitPct: 50,
});

/**
 * Round-two candidate B2 from docs/strategy-validation-2026-09-20.md, frozen:
 * four of five swing signals, no structure-line exit, and entries only while
 * the index trades above its 200-day average. It failed the historical test at
 * double cost, so these accounts judge it on data no replay has seen.
 */
export const B2_RULES = Object.freeze({
  swingMinSignals: 4,
  structureExit: 0,
  swingIndexSma200: 1,
});
/**
 * Costs the operator would actually pay at Toss, as far as the published rates
 * go: 0.015% a side on Korean shares, 0.1% a side on US shares, and the 0.15%
 * Korean transaction tax on every sale. Confirm against the broker's own table
 * before reading any result as achievable; currency conversion is not included.
 */
export const TOSS_COSTS = Object.freeze({
  krwFeeBps: 1.5,
  usdFeeBps: 10,
  sellTaxBps: 15,
});
export const B2_SIGNALS_ACCOUNT = 'b2-signals';
export const TOSS_REHEARSAL_ACCOUNT = 'toss-rehearsal';

// Every signal is taken: the per-position cap keeps orders small enough for the
// quoted depth, and the portfolio-level caps are lifted so no signal is dropped.
export const B2_SIGNALS_CONFIG = Object.freeze({
  ...SWING_CONFIG,
  ...B2_RULES,
  ...TOSS_COSTS,
  allocationPct: 2,
  maxPositions: 100,
  maxPortfolioRiskPct: 100,
  maxSectorPct: 100,
  maxCorrelatedPct: 100,
  dailyLossPct: 100,
});

// The account the operator would really run at Toss: a small balance, a few
// names per market and fractional US shares. One percent per trade is the
// smallest risk that still buys a whole Korean share at this balance.
export const TOSS_REHEARSAL_CONFIG = Object.freeze({
  ...SWING_CONFIG,
  ...B2_RULES,
  ...TOSS_COSTS,
  riskPerTradePct: 1,
  allocationPct: 25,
  maxPositions: 4,
  maxPortfolioRiskPct: 4,
  maxSectorPct: 50,
  maxCorrelatedPct: 50,
  dailyLossPct: 3,
  fractionalUsd: 1,
});

const FEATURED_ACCOUNTS = [
  {
    key: B2_SIGNALS_ACCOUNT,
    name: 'B2 전체 신호',
    config: B2_SIGNALS_CONFIG,
    cash: { KRW: 50_000_000, USD: 50_000 },
    purpose:
      'B2 규칙이 맞는지 빨리 확인하는 계좌입니다. 종목 수 제한 없이 신호가 나면 전부 가상 매매합니다.',
  },
  {
    key: TOSS_REHEARSAL_ACCOUNT,
    name: '토스 실전 연습',
    config: TOSS_REHEARSAL_CONFIG,
    cash: { KRW: 500_000, USD: 360 },
    purpose:
      '실제로 토스에서 할 방식 그대로 연습하는 계좌입니다. 50만 원과 약 50만 원어치 달러, 시장별 최대 4종목, 미국은 소수점 매매입니다.',
  },
];

export function createMarketState(now = Date.now()) {
  const state = createState(now);
  return {
    ...state,
    id: MARKET_SESSION,
    version: 2,
    mode: 'market-paper',
    strategyVersion: 'market-trend-v1',
    config: { ...MARKET_CONFIG },
    journal: [
      {
        id: 'market-created',
        at: new Date(now).toISOString(),
        message:
          '실제 시장 데이터용 모의 계좌를 새로 만들었습니다. 기존 가상 시나리오 원장은 별도로 보존됩니다.',
      },
    ],
    instruments: [],
    pending: [],
    lastSignals: {},
    tradedSessions: {},
    lastUsedQuotes: {},
    marketData: {
      provider: 'Yahoo Finance',
      status: 'waiting',
      checkedAt: null,
      nextCheckAt: null,
      intervalSeconds: 60,
      realOrders: false,
      description:
        '실제 시장 참고 시세로 가상 자금을 운용합니다. 실제 체결 호가·수익성 검증은 아닙니다.',
    },
  };
}

function createWeeklyCandidate(config, id, now) {
  const candidate = upgradeEvidenceState(createMarketState(now), now, true);
  candidate.id = `${MARKET_SESSION}:${id}`;
  candidate.config = { ...config };
  candidate.comparison = false;
  candidate.weeklyCandidate = true;
  // Paused virtual accounts still observe hybrid forward signals but cannot
  // execute price-ledger orders. They own no broker connection or prior data.
  candidate.status = 'paused';
  candidate.comparisons = {};
  return candidate;
}

const weeklyDependencies = {
  validateConfig: validateMarketConfig,
  createCandidate: createWeeklyCandidate,
  updateCandidate: updateMarketState,
};

/**
 * A ledger written before a setting existed has no value for it; fill from the
 * account's own preset, so a new cost or rule key reaches the accounts that
 * were created before it.
 */
function missingConfigDefaults(state) {
  const incomplete = (config, preset = MARKET_CONFIG) =>
    Boolean(config) &&
    Object.keys(preset).some((key) => config[key] === undefined);
  return (
    incomplete(state.config) ||
    Object.entries(state.comparisons ?? {}).some(([id, child]) =>
      incomplete(child.config, presetFor(id)),
    )
  );
}

function presetFor(strategyId) {
  const featured = FEATURED_ACCOUNTS.find((spec) => spec.key === strategyId);
  if (featured) return featured.config;
  if (strategyId === OBSERVATION_STRATEGY) return OBSERVATION_CONFIG;
  if (strategyId === SWING_STRATEGY) return SWING_CONFIG;
  return MARKET_CONFIG;
}

function applyConfigDefaults(state) {
  const fill = (config, preset) => (config ? { ...preset, ...config } : config);
  state.config = fill(state.config, MARKET_CONFIG);
  for (const [id, child] of Object.entries(state.comparisons ?? {}))
    child.config = fill(child.config, presetFor(id));
  return state;
}

export function upgradeEvidenceState(
  previous,
  now = Date.now(),
  comparison = false,
) {
  if (previous.strategyVersion === 'evidence-router-v2') {
    const stale = missingConfigDefaults(previous);
    if (comparison || previous.comparison)
      return stale ? applyConfigDefaults(structuredClone(previous)) : previous;
    const observation = previous.comparisons?.[OBSERVATION_STRATEGY];
    const swing = previous.comparisons?.[SWING_STRATEGY];
    if (
      !stale &&
      observation?.portfolioId === 'short-term' &&
      observation?.horizon === 'intraday' &&
      swing?.portfolioId === 'long-term' &&
      swing?.horizon === 'swing' &&
      previous.strategies?.some((item) => item.id === SWING_STRATEGY) &&
      FEATURED_ACCOUNTS.every((spec) => previous.comparisons?.[spec.key])
    )
      return previous;
    const state = applyConfigDefaults(structuredClone(previous));
    state.strategies = STRATEGIES;
    if (state.comparisons?.[OBSERVATION_STRATEGY]) {
      state.comparisons[OBSERVATION_STRATEGY].portfolioId = 'short-term';
      state.comparisons[OBSERVATION_STRATEGY].horizon = 'intraday';
    } else addObservationAccount(state, now);
    if (state.comparisons?.[SWING_STRATEGY]) {
      state.comparisons[SWING_STRATEGY].portfolioId = 'long-term';
      state.comparisons[SWING_STRATEGY].horizon = 'swing';
    } else addSwingAccount(state, now);
    for (const spec of FEATURED_ACCOUNTS)
      if (!state.comparisons[spec.key]) addFeaturedAccount(state, spec, now);
    return state;
  }
  const state = structuredClone(previous);
  state.strategyVersion = 'evidence-router-v2';
  state.version = 3;
  state.config = { ...MARKET_CONFIG, ...state.config };
  state.pending = [];
  state.lastSignals = {};
  state.strategySelection = 'router';
  state.strategies = STRATEGIES;
  state.comparison = comparison;
  state.startedResearchAt = new Date(now).toISOString();
  if (!comparison)
    state.comparisons = Object.fromEntries(
      ['momentum', 'breakout', 'mean-reversion'].map((id) => {
        const child = upgradeEvidenceState(createMarketState(now), now, true);
        child.id = `${MARKET_SESSION}-compare-${id}`;
        child.strategySelection = id;
        child.config = { ...state.config };
        return [id, child];
      }),
    );
  addJournal(
    state,
    '시장 상태·독립 전략·ATR 위험 관리로 전환했습니다. 전략별 비교 계좌는 같은 데이터와 고정 초기 설정으로 별도 기록합니다.',
    now,
  );
  if (!comparison) addObservationAccount(state, now);
  if (!comparison) addSwingAccount(state, now);
  if (!comparison)
    for (const spec of FEATURED_ACCOUNTS) addFeaturedAccount(state, spec, now);
  return state;
}

/**
 * Add one of the accounts the dashboard leads with. Existing accounts and their
 * ledgers are untouched; the new one starts with its own balance.
 */
function addFeaturedAccount(state, spec, now) {
  const child = upgradeEvidenceState(createMarketState(now), now, true);
  child.id = `${MARKET_SESSION}-compare-${spec.key}`;
  child.strategySelection = SWING_STRATEGY;
  child.config = { ...spec.config };
  child.status = state.status;
  child.portfolioId = spec.key;
  child.horizon = 'swing';
  child.swingPolicy = {
    ...SWING_POLICY,
    minSignalScore: spec.config.swingMinSignals,
  };
  child.displayName = spec.name;
  child.featured = true;
  child.purpose = spec.purpose;
  for (const [currency, cash] of Object.entries(spec.cash))
    Object.assign(child.accounts[currency], {
      initialCash: cash,
      cash,
      dayStartEquity: cash,
    });
  state.comparisons ??= {};
  state.comparisons[spec.key] = child;
  addJournal(
    state,
    `${spec.name} 계좌를 추가했습니다. ${spec.purpose} 기존 계좌와 원장은 그대로 보존합니다.`,
    now,
  );
}

function addObservationAccount(state, now) {
  const child = upgradeEvidenceState(createMarketState(now), now, true);
  child.id = `${MARKET_SESSION}-compare-${OBSERVATION_STRATEGY}`;
  child.strategySelection = OBSERVATION_STRATEGY;
  child.config = { ...OBSERVATION_CONFIG };
  child.status = state.status;
  child.portfolioId = 'short-term';
  child.horizon = 'intraday';
  child.observationPolicy = { ...OBSERVATION_POLICY };
  state.strategies = STRATEGIES;
  state.comparisons ??= {};
  state.comparisons[OBSERVATION_STRATEGY] = child;
  addJournal(
    state,
    '관측용 기준 매매 계좌를 별도로 추가했습니다. 종목당 2%·한국과 미국 각각 최대 2종목, 30분 관측 후 청산 시도로 실제 시세 기반 체결·손익을 기록합니다. 기존 전략과 원장은 유지합니다.',
    now,
  );
}

function addSwingAccount(state, now) {
  const child = upgradeEvidenceState(createMarketState(now), now, true);
  child.id = `${MARKET_SESSION}-compare-${SWING_STRATEGY}`;
  child.strategySelection = SWING_STRATEGY;
  child.config = { ...SWING_CONFIG };
  child.status = state.status;
  child.portfolioId = 'long-term';
  child.horizon = 'swing';
  child.swingPolicy = { ...SWING_POLICY };
  state.strategies = STRATEGIES;
  state.comparisons ??= {};
  state.comparisons[SWING_STRATEGY] = child;
  addJournal(
    state,
    '스윙 포지션 모의 계좌를 별도로 추가했습니다. 종목당 8%·한국과 미국 각각 최대 4종목, ATR·60일선·30일 청산 기준으로 중기 자료를 기록합니다. 기존 계좌와 원장은 유지합니다.',
    now,
  );
}

export function validateMarketConfig(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !(key in MARKET_CONFIG))
  )
    throw new Error('실제 데이터 전략 설정이 올바르지 않습니다.');
  const common = Object.fromEntries(
    Object.keys(DEFAULT_CONFIG).map((key) => [
      key,
      key === 'maxHoldingTicks' ? 12 : input[key],
    ]),
  );
  validateConfig(common);
  for (const [key, min, max] of [
    ['maxHoldingDays', 1, 60],
    ['minVolumeRatio', 0.5, 5],
    ['maxPriceAboveSmaPct', 1, 20],
    ['riskPerTradePct', 0.1, 2],
    ['maxPortfolioRiskPct', 0.1, 5],
    ['maxSectorPct', 5, 50],
    ['atrStopMultiple', 0.5, 5],
    ['atrTrailMultiple', 1, 5],
    ['trailActivateR', 0, 5],
    ['rewardRiskMultiple', 1, 5],
    ['partialExitPct', 0, 100],
    ['correlationThreshold', 0.3, 0.95],
    ['maxCorrelatedPct', 5, 100],
    ['slippageIlliquidMultiple', 1, 10],
    ['maxAtrPct', 1, 50],
    ['sidewaysRiskMultiple', 0, 1],
  ]) {
    if (
      typeof input[key] !== 'number' ||
      !Number.isFinite(input[key]) ||
      input[key] < min ||
      input[key] > max
    )
      throw new Error(`${key}: ${min}~${max} 범위의 숫자가 필요합니다.`);
  }
  if (!Number.isInteger(input.maxHoldingDays))
    throw new Error('최대 보유 일수는 정수여야 합니다.');
  return { ...input };
}

function usableQuote(quote, now) {
  const at = Date.parse(quote?.at),
    received = Date.parse(quote?.receivedAt);
  return (
    quote?.synthetic === false &&
    quote.state === 'ready' &&
    quote.tradable === true &&
    Number.isFinite(quote.price) &&
    quote.price > 0 &&
    Number.isInteger(quote.availableQuantity) &&
    // A locked upper limit trades thinly yet absorbs any sell; buys there are
    // refused separately, so the exception only ever serves an exit.
    (quote.availableQuantity > 0 || priceLimitState(quote) === 'upper') &&
    at <= received &&
    received <= now &&
    now - received <= 120_000 &&
    now - at <= quote.maxAgeSeconds * 1000 &&
    now >= Date.parse(quote.sessionStart) &&
    now < Date.parse(quote.sessionEnd)
  );
}

/**
 * One ordering for every size decision, so the screen, the pre-trade gate and
 * the fill all read the same ladder:
 *   stop price -> stop distance -> risk budget quantity -> per-name cap ->
 *   sector headroom -> cash -> quoted depth.
 * Each rung records the quantity it would allow, and `boundBy` names the rung
 * that actually decided the order.
 */
/**
 * Exposure already held in names that actually move with this candidate. A
 * sector code misses pairs like a chip maker and an AI model vendor, so the
 * cluster is measured from 60 days of return correlation instead of a label.
 * An unmeasurable pair counts as correlated: missing history must not read as
 * diversification.
 */
function correlatedCluster(state, instrument, currency) {
  const threshold = state.config.correlationThreshold;
  if (!Number.isFinite(threshold)) return { exposure: 0, members: [] };
  const members = [];
  let exposure = 0;
  for (const position of state.positions) {
    if (position.currency !== currency) continue;
    const held = state.instruments?.find(
      (item) => item.symbol === position.symbol,
    );
    const correlation = returnCorrelation(instrument.bars, held?.bars);
    if (correlation !== null && correlation < threshold) continue;
    const value = position.quantity * position.lastPrice;
    exposure += value;
    members.push({ symbol: position.symbol, correlation, value });
  }
  return { exposure, members };
}

export function planSizing(
  state,
  instrument,
  currency,
  accountEquity,
  risk,
  enhanced = true,
) {
  const config = state.config,
    scale = currency === 'KRW' ? 1 : 100,
    roundMoney = (value) =>
      Math.round((value + Number.EPSILON) * scale) / scale,
    cost = costModel(instrument, config),
    fillPrice = roundMoney(instrument.price * (1 + cost.slippageBps / 10000)),
    unitCost = fillPrice * (1 + cost.feeBps / 10000),
    cash = state.accounts[currency].cash,
    capBudget = (accountEquity * config.allocationPct) / 100,
    sectorExposure = state.positions
      .filter(
        (p) => p.currency === currency && p.risk?.sector === instrument.sector,
      )
      .reduce((sum, p) => sum + p.quantity * p.lastPrice, 0),
    sectorBudget = Math.max(
      0,
      (accountEquity * config.maxSectorPct) / 100 - sectorExposure,
    ),
    cluster = enhanced
      ? correlatedCluster(state, instrument, currency)
      : { exposure: 0, members: [] },
    clusterBudget =
      enhanced && Number.isFinite(config.maxCorrelatedPct)
        ? Math.max(
            0,
            (accountEquity * config.maxCorrelatedPct) / 100 - cluster.exposure,
          )
        : Infinity,
    budget = Math.min(
      cash,
      capBudget,
      enhanced ? sectorBudget : Infinity,
      clusterBudget,
    ),
    step = quantityStep(config, currency),
    stage = (value) =>
      Number.isFinite(value) ? floorQuantity(value, step) : Infinity,
    riskQuantity = enhanced ? (risk?.maxQuantity ?? 0) : Infinity,
    capQuantity = stage(capBudget / unitCost),
    sectorQuantity = enhanced ? stage(sectorBudget / unitCost) : Infinity,
    clusterQuantity = stage(clusterBudget / unitCost),
    cashQuantity = stage(cash / unitCost),
    liquidityQuantity = instrument.availableQuantity;
  const ladderQuantity = Math.min(
    liquidityQuantity,
    riskQuantity,
    stage(budget / unitCost),
  );
  let quantity = ladderQuantity;
  // Rounded fees can push the last share over the budget; step down, never up.
  while (
    quantity > 0 &&
    roundMoney(fillPrice * quantity) +
      roundMoney((roundMoney(fillPrice * quantity) * cost.feeBps) / 10000) >
      budget
  )
    quantity = roundQuantity(quantity - step, step);
  const rungs = [
    ['risk', '1회 위험 예산', riskQuantity],
    ['cap', '종목당 최대 투자 비중', capQuantity],
    ['sector', '같은 업종 최대 비중', sectorQuantity],
    ['cluster', '상관 클러스터 최대 비중', clusterQuantity],
    ['cash', '현금 잔고', cashQuantity],
    ['liquidity', '호가 잔량', liquidityQuantity],
  ];
  const bound =
    quantity < ladderQuantity
      ? ['fees', '수수료를 포함한 주문 금액', quantity]
      : (rungs.find(([, , value]) => value <= quantity) ?? rungs[0]);
  return {
    currency,
    accountEquity,
    cost,
    fillPrice,
    unitCost,
    budget,
    capBudget,
    sectorBudget,
    sectorExposure,
    clusterBudget: Number.isFinite(clusterBudget) ? clusterBudget : null,
    clusterExposure: cluster.exposure,
    clusterMembers: cluster.members,
    cash,
    stopPrice: risk?.stopPrice ?? null,
    stopDistancePct: risk?.stopDistancePct ?? null,
    riskBudget: risk?.riskBudget ?? null,
    riskPerShare: risk?.riskPerShare ?? null,
    committedRisk: risk?.committedRisk ?? null,
    availableRisk: risk?.availableRisk ?? null,
    riskQuantity: Number.isFinite(riskQuantity) ? riskQuantity : null,
    capQuantity: Number.isFinite(capQuantity) ? capQuantity : null,
    sectorQuantity: Number.isFinite(sectorQuantity) ? sectorQuantity : null,
    clusterQuantity: Number.isFinite(clusterQuantity) ? clusterQuantity : null,
    cashQuantity: Number.isFinite(cashQuantity) ? cashQuantity : null,
    liquidityQuantity,
    quantity,
    weightPct:
      accountEquity > 0 ? (quantity * fillPrice * 100) / accountEquity : 0,
    boundBy: bound[0],
    boundLabel:
      quantity >= step
        ? `${bound[1]}에서 수량 확정`
        : `${bound[1]} 한도로 매수 가능 수량 0주`,
  };
}

function canFundPortfolio(state, instrument) {
  const accountEquity = equity(state, instrument.currency);
  return (
    planSizing(
      state,
      instrument,
      instrument.currency,
      accountEquity,
      planRisk(
        instrument,
        instrument.assessment,
        state.config,
        accountEquity,
        state.positions,
      ),
    ).quantity >= quantityStep(state.config, instrument.currency)
  );
}

/**
 * Trail on the highest confirmed daily close since entry, never on an intraday
 * print, so a backtest over the same bars reproduces the live stop exactly. The
 * trail only starts once the close has reached entry + trailActivateR x R;
 * before that the initial ATR stop stands alone.
 */
function advanceTrail(position, quote, config) {
  const risk = position.risk;
  const since = position.entrySessionDate ?? position.openedAt.slice(0, 10);
  risk.peakPrice = Math.max(risk.peakPrice ?? position.entryPrice, quote.price);
  risk.peakClose = Math.max(
    risk.peakClose ?? position.entryPrice,
    ...(quote.bars ?? [])
      .filter((bar) => bar.date >= since && Number.isFinite(bar.close))
      .map((bar) => bar.close),
  );
  const initialRisk =
    risk.initialRisk ??
    position.entryPrice - (risk.initialStop ?? risk.stopPrice);
  if (!(initialRisk > 0)) return;
  const activateAt =
    risk.trailActivatePrice ??
    position.entryPrice + initialRisk * (config.trailActivateR ?? 1);
  if (risk.peakClose < activateAt) return;
  risk.trailActive = true;
  risk.stopPrice = Math.max(
    risk.stopPrice,
    risk.peakClose - risk.atrAtEntry * config.atrTrailMultiple,
  );
}

/**
 * Shares to retire at the reward target. Returns 0 when scaling out is off, when
 * it already happened, or when the position is too small to leave a runner.
 */
function planScaleOut(position, config) {
  const pct = config.partialExitPct ?? 0;
  if (!position.risk || position.risk.partialExitDone) return 0;
  const step = quantityStep(config, position.currency);
  if (!(pct > 0) || pct >= 100 || position.quantity < 2 * step) return 0;
  const shares = floorQuantity((position.quantity * pct) / 100, step);
  return Math.min(
    Math.max(shares, step),
    roundQuantity(position.quantity - step, step),
  );
}

/**
 * One exit decision for both newly observed positions and queued partial exits.
 * A queued profit-taking order must never hide a later stop, market-risk or
 * time-based full exit.
 */
function positionExitPlan(
  state,
  position,
  instrument,
  assessment,
  now,
  { observation = false, swing = false } = {},
) {
  const move = (instrument.price / position.entryPrice - 1) * 100;
  const legacyReason =
    move <= -state.config.stopLossPct
      ? '손절 조건 도달'
      : move >= state.config.takeProfitPct
        ? '이익 실현 조건 도달'
        : now - Date.parse(position.openedAt) >=
            state.config.maxHoldingDays * 86_400_000
          ? '최대 보유 일수 도달'
          : instrument.price < instrument.indicators.sma20
            ? '현재 가격이 20일 평균 아래로 하락'
            : null;
  const r = position.risk;
  if (!r) return legacyReason ? { kind: 'full', reason: legacyReason } : null;

  const scaleOut = planScaleOut(position, state.config);
  const targetReached = instrument.price >= r.targetPrice && !r.partialExitDone;
  // Research switch: 0 leaves only stops, targets, market risk and the holding
  // clock, to test whether exits on a broken structure line cost more than they
  // save. Live ledgers never carry the key, so they keep every exit.
  const structureExit = state.config.structureExit !== 0;
  const reason =
    instrument.price <= r.stopPrice
      ? 'ATR 손절·추적 손절 도달'
      : targetReached && scaleOut
        ? `목표 ${state.config.rewardRiskMultiple}R 도달 · ${scaleOut}주 부분 익절 후 잔량은 추적 손절`
        : targetReached && !scaleOut
          ? '초기 위험 대비 목표 수익 도달'
          : (observation || swing
                ? ['PANIC', 'TREND_DOWN']
                : ['PANIC', 'HIGH_VOLATILITY', 'TREND_DOWN']
              ).includes(assessment.regime?.code) ||
              ((observation || swing) && assessment.marketTrendDown)
            ? '시장 상태 악화 · 위험 축소'
            : observation &&
                now - Date.parse(position.openedAt) >=
                  OBSERVATION_POLICY.holdingMinutes * 60_000
              ? '관측용 기준 매매 · 30분 관측 완료'
              : observation &&
                  Date.parse(instrument.sessionEnd) - now <=
                    OBSERVATION_POLICY.exitBeforeCloseMinutes * 60_000
                ? '관측용 기준 매매 · 장 마감 전 청산'
                : now - Date.parse(position.openedAt) >=
                    state.config.maxHoldingDays * 86_400_000
                  ? '최대 보유 일수 도달'
                  : structureExit &&
                      r.strategyId === 'breakout' &&
                      instrument.price < r.structureLevel
                    ? '돌파 기준선 재이탈'
                    : structureExit &&
                        r.strategyId === 'momentum' &&
                        instrument.price < instrument.indicators.sma20
                      ? '추세 기준선 이탈'
                      : structureExit &&
                          r.strategyId === SWING_STRATEGY &&
                          instrument.price < instrument.indicators.sma60
                        ? '스윙 포지션 · 60일 평균 이탈'
                        : r.strategyId === 'mean-reversion' &&
                            instrument.price >= instrument.indicators.sma20
                          ? '평균 회귀 완료'
                          : null;
  if (!reason) return null;
  return targetReached && scaleOut
    ? { kind: 'partial', quantity: scaleOut, reason }
    : { kind: 'full', reason };
}

function positionSlotsUsed(state, currency) {
  return (
    state.positions.filter((position) => position.currency === currency)
      .length +
    state.pending.filter(
      (order) => order.side === 'buy' && order.currency === currency,
    ).length
  );
}

export function assessInstrument(instrument, config) {
  const i = instrument.indicators;
  if (!i)
    return {
      eligible: false,
      reason: instrument.detail ?? '가격 이력 부족',
      checks: [],
    };
  const checks = [
    {
      label: '현재 가격 > 20일 평균',
      passed: instrument.price > i.sma20,
      value: `${instrument.price.toFixed(2)} > ${i.sma20.toFixed(2)}`,
    },
    {
      label: '20일 평균 > 60일 평균',
      passed: i.sma20 > i.sma60,
      value: `${i.sma20.toFixed(2)} > ${i.sma60.toFixed(2)}`,
    },
    {
      label: '20일 평균이 5거래일 전보다 상승',
      passed: i.sma20 > i.priorSma20,
      value: `${i.sma20.toFixed(2)} / ${i.priorSma20.toFixed(2)}`,
    },
    {
      label: `최근 확정 거래량 ≥ 이전 20일 평균의 ${config.minVolumeRatio}배`,
      passed: i.volumeRatio >= config.minVolumeRatio,
      value: `${i.volumeRatio.toFixed(2)}배`,
    },
    {
      label: `20일 평균 대비 과열 ${config.maxPriceAboveSmaPct}% 이내`,
      passed: i.priceAboveSmaPct <= config.maxPriceAboveSmaPct,
      value: `${i.priceAboveSmaPct.toFixed(2)}%`,
    },
  ];
  const failures = checks.filter((check) => !check.passed);
  return {
    eligible: failures.length === 0,
    reason: failures.length
      ? failures.map((check) => check.label).join(' · ')
      : '가격 추세·확정 거래량·과열 제한 조건 충족',
    checks,
  };
}

function evidenceFor(instrument, assessment, now) {
  return {
    strategy: assessment.setup ?? '20·60일 추세 + 확정 거래량',
    strategyVersion: assessment.regime
      ? 'evidence-router-v2'
      : 'market-trend-v1',
    strategyId: assessment.strategyId,
    regime: assessment.regime,
    relativeStrength: assessment.relativeStrength,
    features: instrument.features,
    missingEvidence: assessment.missingEvidence,
    decisionAt: new Date(now).toISOString(),
    source: instrument.provider,
    sourceUrl: instrument.sourceUrl,
    price: instrument.price,
    marketAt: instrument.at,
    receivedAt: instrument.receivedAt,
    indicators: instrument.indicators,
    checks: assessment.checks,
    bars: instrument.bars,
    relatedNews: instrument.relatedNews ?? [],
    newsUsedForDecision: Boolean(instrument.eventIntelligence),
    eventIntelligence: instrument.eventIntelligence,
    fillModel:
      '판단 이후 관측한 최근 거래가격에 불리한 가격차·수수료 적용. 실제 호가 체결 보장 없음.',
  };
}

function record(state, instrument, decision, reason, now, extra = {}) {
  state.eventSequence = (state.eventSequence ?? 0) + 1;
  state.events.unshift({
    id: `${state.id}-event-${state.eventSequence}`,
    symbol: instrument.symbol,
    name: instrument.name,
    title: `${instrument.name} · 실제 시세 기반 판단`,
    kind: '가격·거래량 규칙',
    decision,
    reason,
    observedAt: new Date(now).toISOString(),
    synthetic: false,
    sourceUrl: instrument.sourceUrl,
    ...extra,
  });
}

function queueOrder(
  state,
  instrument,
  side,
  reason,
  assessment,
  now,
  exit = {},
) {
  // Only a fill in this same session is bound by today's band. A replay that
  // decides on the close and fills on the next open meets a new band there.
  if (
    side === 'buy' &&
    priceLimitState(instrument) === 'upper' &&
    (instrument.expectedFillSessionDate ?? instrument.sessionDate) ===
      instrument.sessionDate
  ) {
    record(
      state,
      instrument,
      'skip',
      '상한가 · 매도 물량이 없다고 보고 매수하지 않습니다.',
      now,
    );
    return;
  }
  if (
    side === 'sell' &&
    [OBSERVATION_STRATEGY, SWING_STRATEGY].includes(state.strategySelection)
  )
    assessment = {
      ...assessment,
      strategyId: state.strategySelection,
      setup: STRATEGIES.find((s) => s.id === state.strategySelection).name,
    };
  const evidence = evidenceFor(instrument, assessment, now);
  if (side === 'buy' && state.strategyVersion === 'evidence-router-v2')
    evidence.risk = planRisk(
      instrument,
      assessment,
      state.config,
      equity(state, instrument.currency),
      state.positions,
    );
  const id = `${state.id}-signal-${instrument.symbol}-${state.tick}-${side}`;
  state.pending.push({
    id,
    symbol: instrument.symbol,
    currency: instrument.currency,
    side,
    reason,
    exitKind: exit.kind ?? (side === 'sell' ? 'full' : undefined),
    exitQuantity: exit.quantity,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    decisionSessionDate: instrument.sessionDate,
    sessionDate: instrument.expectedFillSessionDate ?? instrument.sessionDate,
    decisionQuoteAt: instrument.at,
    strategyId: assessment.strategyId,
    evidence,
  });
  record(
    state,
    instrument,
    'skip',
    `${side === 'buy' ? '매수' : '청산'} 조건 충족 · 판단 이후 새 시세를 기다립니다.`,
    now,
    { evidence },
  );
}

/**
 * How long the quote feed may stay silent before the gap counts as an outage.
 * A live round arrives about every minute, so ten minutes is far past a slow
 * provider round and far short of any real stoppage seen so far.
 */
const OUTAGE_THRESHOLD_MS = 600_000;

function openPositionCount(state) {
  return (
    state.positions.length +
    Object.values(state.comparisons ?? {}).reduce(
      (sum, child) => sum + child.positions.length,
      0,
    )
  );
}

function pendingOrderCount(state) {
  return (
    state.pending.length +
    Object.values(state.comparisons ?? {}).reduce(
      (sum, child) => sum + child.pending.length,
      0,
    )
  );
}

function outageDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}시간 ${minutes % 60}분` : `${minutes}분`;
}

/**
 * The host daemon has stopped four times in five days, and every gap so far was
 * noticed and written into the run log by hand afterwards. A forward test read a
 * month from now cannot depend on that: the ledger records its own silent
 * windows, so the stretch where no quote arrived is visible beside the result.
 * Nothing is filled for the missing window - a resumed round still needs a fresh
 * quote of its own - so this is a record, not a recovery.
 */
function recordOutage(state, previousCheckedAt, now) {
  const last = Date.parse(previousCheckedAt ?? '');
  if (!Number.isFinite(last) || now - last < OUTAGE_THRESHOLD_MS) return;
  const minutes = Math.round((now - last) / 60_000);
  const outage = {
    id: `outage-${state.tick}`,
    from: new Date(last).toISOString(),
    to: new Date(now).toISOString(),
    minutes,
    positionsHeld: openPositionCount(state),
    pendingOrders: pendingOrderCount(state),
  };
  state.outages = [outage, ...(state.outages ?? [])].slice(0, 50);
  // The list is capped, so the running total carries the windows that fall off it.
  state.outageTotalMinutes = (state.outageTotalMinutes ?? 0) + minutes;
  addJournal(
    state,
    `시세 갱신이 ${outageDuration(minutes)} 동안 끊겼습니다. 중단 구간의 시세와 ` +
      `신호는 소급 체결하지 않으며, 이 구간은 연속 운용 성과에서 분리해서 읽어야 합니다.`,
    now,
  );
}

export function updateMarketState(previous, frame, now = Date.now()) {
  const state = structuredClone(previous);
  if (state.mode !== 'market-paper')
    throw new Error('실제 데이터 계좌만 처리할 수 있습니다.');
  state.tick += 1;
  if (frame.universe) {
    if (!state.universe && frame.universe.totalCount > 0)
      addJournal(
        state,
        '고정 종목 목록에서 전체 시장 후보 선별로 탐색 범위를 확장했습니다. 이전 기록은 유지됩니다.',
        now,
      );
    state.universe = frame.universe;
  }
  if (frame.eventCoverage) state.eventCoverage = frame.eventCoverage;
  if (frame.earningsEvidence) state.earningsEvidence = frame.earningsEvidence;
  if (!state.comparison) {
    ensureBrokerPaperBook(state, now);
    state.priceHistory ??= {};
    for (const item of frame.instruments) {
      if (
        item.synthetic !== false ||
        !(item.price > 0) ||
        !Number.isFinite(Date.parse(item.at)) ||
        Date.parse(item.at) > now
      )
        continue;
      const history = state.priceHistory[item.symbol] ?? [];
      if (
        !history.length ||
        Date.parse(item.at) > Date.parse(history.at(-1).at)
      )
        history.push({ at: item.at, price: item.price });
      state.priceHistory[item.symbol] = history.slice(-240);
    }
    const newest = Object.entries(state.priceHistory)
      .sort(
        ([, a], [, b]) =>
          Date.parse(b.at(-1)?.at ?? 0) - Date.parse(a.at(-1)?.at ?? 0),
      )
      .slice(0, 200);
    state.priceHistory = Object.fromEntries(newest);
  }
  const enhanced = state.strategyVersion === 'evidence-router-v2';
  // A quote round can be fill-only. The replay uses it for the opening prices:
  // orders decided on the previous close fill there and stops still fire, but
  // no new entry is invented on a price the decision never saw. Live rounds
  // never set it, so they keep deciding on every quote.
  const entriesAllowed = frame.entriesAllowed !== false;
  const observation =
    enhanced &&
    state.comparison &&
    state.strategySelection === OBSERVATION_STRATEGY;
  const swing =
    enhanced && state.comparison && state.strategySelection === SWING_STRATEGY;
  state.benchmarks = (frame.benchmarks ?? []).map((item) => ({
    ...item,
    regime: classifyRegime(item, now),
  }));
  riskCheck(state, now);
  const configurationKey = strategyConfigurationKey(state.config);
  state.instruments = frame.instruments.map((instrument) => ({
    ...instrument,
    assessment: enhanced
      ? strategyAssessment(
          instrument,
          state.config,
          frame.benchmarks ?? [],
          now,
          state.strategySelection,
        )
      : assessInstrument(instrument, state.config),
  }));
  // Rebuild derived promotion authorization before routing. This prevents a
  // stale persisted permission from surviving for even one tick after its
  // source ledger was removed or became ineligible. A second rebuild below
  // incorporates outcomes closed during this frame.
  if (!state.comparison) syncStrategyEvidenceFromRecommendations(state, now);
  // The hybrid router starts as a shadow decision layer. It explains how the
  // same setup would be split into review/watch/block and deliberately cannot
  // change the existing paper ledger until its policy is validated separately.
  state.instruments = state.instruments.map((instrument) => {
    const account = state.accounts[instrument.currency];
    const risk =
      enhanced && account
        ? planRisk(
            instrument,
            instrument.assessment,
            state.config,
            equity(state, instrument.currency),
            state.positions,
          )
        : null;
    return {
      ...instrument,
      assessment: {
        ...instrument.assessment,
        decisionRoute: routeTradeDecision({
          instrument,
          assessment: instrument.assessment,
          risk,
          strategyEvidence: !state.weeklyCandidate
            ? state.strategyEvidence?.[
                strategyEvidenceKey(
                  instrument.assessment.strategyId,
                  instrument.market,
                )
              ]
            : null,
          configurationKey,
          eventRisk: instrument.eventRisk,
          operational: {
            accountBlocked: Boolean(account?.blocked),
          },
          now,
        }),
      },
    };
  });
  if (!state.comparison) {
    syncEventStudy(state, state.instruments, now);
    syncRecommendations(state, state.instruments, now);
    syncAutoPaperTrades(state, state.instruments, now);
    updateRecommendationOutcomes(state, state.instruments, now);
    syncStrategyEvidenceFromRecommendations(state, now);
  }
  if (observation || swing)
    state.instruments.sort(
      (a, b) =>
        (b.features?.averageTradingValue20 ?? 0) -
          (a.features?.averageTradingValue20 ?? 0) ||
        a.symbol.localeCompare(b.symbol),
    );
  const bySymbol = new Map(
    state.instruments.map((instrument) => [instrument.symbol, instrument]),
  );
  for (const position of state.positions) {
    const quote = bySymbol.get(position.symbol);
    const split = quote?.splits?.find(
      (item) => Date.parse(item.at) >= Date.parse(position.openedAt),
    );
    if (split && !position.corporateActionBlocked) {
      position.corporateActionBlocked = true;
      addJournal(
        state,
        `${position.name}: 보유 이후 주식분할 감지. 수량·원가 확인 전 평가 갱신과 체결을 보류합니다.`,
        now,
      );
    }
    if (
      !position.corporateActionBlocked &&
      quote?.synthetic === false &&
      quote.currency === position.currency &&
      Number.isFinite(quote.price) &&
      Date.parse(quote.at) <= now &&
      Date.parse(quote.at) > Date.parse(position.markedAt ?? position.openedAt)
    ) {
      position.lastPrice = quote.price;
      position.markedAt = quote.at;
      if (position.risk && usableQuote(quote, now))
        advanceTrail(position, quote, state.config);
    }
    position.markStale = !usableQuote(quote, now);
  }
  // An account whose holdings cannot be priced has an unknown equity, and every
  // entry gate - risk budget, exposure caps, daily loss - is measured against
  // that equity. Unknown is not permission, so the currency stops buying until
  // every position it holds has a fresh mark again. Exits stay open: they need
  // a fresh quote of their own anyway.
  const unpricedBooks = new Set(
    state.config.requireFreshMarks === 0
      ? []
      : state.positions
          .filter((position) => position.markStale)
          .map((position) => position.currency),
  );
  riskCheck(state, now);
  if (state.status === 'running') {
    const remaining = [];
    for (const pending of state.pending) {
      const instrument = bySymbol.get(pending.symbol);
      const position = state.positions.find(
        (item) => item.symbol === pending.symbol,
      );
      // Entry signals are intentionally short-lived because a later session can
      // invalidate their setup. Exit orders are safety controls: keep them alive
      // across quote gaps and session boundaries until the position disappears or
      // the exit condition is explicitly revalidated below.
      //
      // An order placed for a later session (a daily system deciding on the
      // close and filling on the next open) cannot be judged by the one-hour
      // clock: its own session is the deadline, and a different session date
      // cancels it on the check below.
      const forLaterSession =
        pending.decisionSessionDate &&
        pending.sessionDate &&
        pending.sessionDate !== pending.decisionSessionDate;
      if (
        pending.side === 'buy' &&
        ((!forLaterSession && Date.parse(pending.expiresAt) < now) ||
          (instrument?.sessionDate &&
            instrument.sessionDate !== pending.sessionDate))
      ) {
        record(
          state,
          instrument ?? { symbol: pending.symbol, name: pending.symbol },
          'skip',
          '대기 주문 만료 · 조건을 다시 평가합니다.',
          now,
        );
        continue;
      }
      if (position?.corporateActionBlocked) {
        record(
          state,
          instrument,
          'skip',
          '주식분할 확인 필요 · 주문 취소',
          now,
        );
        continue;
      }
      if (
        !usableQuote(instrument, now) ||
        instrument.currency !== pending.currency ||
        Date.parse(instrument.at) <= Date.parse(pending.createdAt) ||
        Date.parse(instrument.at) <= Date.parse(pending.decisionQuoteAt) ||
        Date.parse(instrument.at) <=
          Date.parse(
            state.lastUsedQuotes[pending.symbol] ?? '1970-01-01T00:00:00Z',
          )
      ) {
        remaining.push(pending);
        continue;
      }
      if (pending.side === 'sell') {
        if (!position) continue;
        let activePending = pending;
        if (pending.exitKind === 'partial') {
          const liveExit = positionExitPlan(
            state,
            position,
            instrument,
            instrument.assessment,
            now,
            { observation, swing },
          );
          if (!liveExit) {
            record(
              state,
              instrument,
              'skip',
              '부분 익절 조건 이탈 · 대기 주문 취소',
              now,
              { evidence: pending.evidence },
            );
            continue;
          }
          if (liveExit.kind === 'full')
            activePending = {
              ...pending,
              reason: liveExit.reason,
              exitKind: 'full',
              exitQuantity: position.quantity,
              evidence: {
                ...pending.evidence,
                supersededExitReason: pending.reason,
                revalidatedExitReason: liveExit.reason,
                revalidatedAt: new Date(now).toISOString(),
              },
            };
        }
        const intended = Math.min(
          position.quantity,
          activePending.exitQuantity ?? position.quantity,
        );
        const limit = priceLimitState(instrument);
        // Fill the intended size or nothing: a liquidity shortfall stays pending,
        // it never fabricates depth and never silently downsizes an exit. A
        // locked lower limit has a queue of sellers ahead, so the exit waits for
        // the band to open; a locked upper limit has a queue of buyers that
        // thin traded volume understates.
        const depth =
          limit === 'upper'
            ? Math.max(instrument.availableQuantity, intended)
            : instrument.availableQuantity;
        if (
          intended < quantityStep(state.config, position.currency) ||
          limit === 'lower' ||
          depth < intended
        ) {
          remaining.push(activePending);
          continue;
        }
        const filled = execute(
          state,
          {
            ...position,
            quantity: intended,
            evidence: activePending.evidence,
          },
          'sell',
          { ...instrument, availableQuantity: depth },
          activePending.id,
          activePending.reason,
          now,
        );
        if (filled && activePending.exitKind === 'partial') {
          const held = state.positions.find(
            (item) => item.symbol === activePending.symbol,
          );
          if (held?.risk) held.risk.partialExitDone = true;
        }
        state.lastUsedQuotes[activePending.symbol] = instrument.at;
        record(state, instrument, 'exit', activePending.reason, now, {
          evidence: activePending.evidence,
        });
      } else {
        let reason = null;
        if (instrument.entryUniverseAllowed === false)
          reason = '전체 시장 후보 갱신에서 제외 · 대기 매수 취소';
        else if (!eventEntryAllowedNow(instrument, now))
          reason = `뉴스·발표 재확인 · ${instrument.eventIntelligence?.reasons[0] ?? '발표 시간 또는 판단 최신성 확인 필요'} · 대기 매수 취소`;
        else if (!instrument.assessment.eligible)
          reason = '진입 조건이 바뀌어 대기 매수 취소';
        else if (
          enhanced &&
          instrument.assessment.strategyId !== pending.strategyId
        )
          reason = '선택 전략이 바뀌어 대기 매수 취소';
        else if (position) reason = '이미 보유한 종목 · 중복 진입 방지';
        else if (unpricedBooks.has(pending.currency))
          reason = '보유 종목 시세 확인 필요 · 대기 매수 취소';
        else if (priceLimitState(instrument) === 'upper')
          reason = '상한가 · 매도 물량이 없다고 보고 대기 매수 취소';
        else if (state.accounts[pending.currency].blocked)
          reason = '일일 손실 한도 도달';
        else if (
          state.positions.filter((item) => item.currency === pending.currency)
            .length >= state.config.maxPositions
        )
          reason = '시장별 최대 보유 종목 수 도달';
        if (reason) {
          record(state, instrument, 'skip', reason, now);
          continue;
        }
        const accountEquity = equity(state, pending.currency);
        const risk = enhanced
          ? planRisk(
              instrument,
              instrument.assessment,
              state.config,
              accountEquity,
              state.positions,
            )
          : null;
        const sizing = planSizing(
          state,
          instrument,
          pending.currency,
          accountEquity,
          risk,
          enhanced,
        );
        const { quantity } = sizing;
        if (quantity < quantityStep(state.config, pending.currency)) {
          record(state, instrument, 'skip', sizing.boundLabel, now, {
            evidence: { ...pending.evidence, fillSizing: sizing },
          });
          continue;
        }
        const filled = execute(
          state,
          {
            id: `market-position-${pending.id}`,
            symbol: instrument.symbol,
            name: instrument.name,
            currency: instrument.currency,
            quantity,
            risk,
            markedAt: instrument.at,
            entrySessionDate: instrument.sessionDate,
            evidence: {
              ...pending.evidence,
              fillRisk: risk,
              fillSizing: sizing,
              fillChecks: instrument.assessment.checks,
            },
          },
          'buy',
          instrument,
          pending.id,
          pending.reason,
          now,
        );
        if (filled) {
          state.tradedSessions[instrument.symbol] = instrument.sessionDate;
          state.lastUsedQuotes[instrument.symbol] = instrument.at;
          record(
            state,
            instrument,
            'buy',
            `${quantity}주 · 판단 이후 실제 관측 시세로 모의 매수`,
            now,
            { evidence: pending.evidence },
          );
        } else
          record(
            state,
            instrument,
            'skip',
            '수수료를 포함한 잔고 조건 미충족',
            now,
          );
      }
    }
    state.pending = remaining;
    for (const instrument of state.instruments) {
      if (
        !usableQuote(instrument, now) ||
        state.pending.some((item) => item.symbol === instrument.symbol)
      )
        continue;
      const position = state.positions.find(
        (item) => item.symbol === instrument.symbol,
      );
      if (position?.corporateActionBlocked) continue;
      const assessment = instrument.assessment;
      if (position) {
        const exit = positionExitPlan(
          state,
          position,
          instrument,
          assessment,
          now,
          { observation, swing },
        );
        if (exit)
          queueOrder(
            state,
            instrument,
            'sell',
            exit.reason,
            assessment,
            now,
            exit.kind === 'partial'
              ? { kind: 'partial', quantity: exit.quantity }
              : {},
          );
      } else if (!entriesAllowed) {
        continue;
      } else if (
        assessment.eligible &&
        eventEntryAllowedNow(instrument, now) &&
        ((!observation && !swing) || canFundPortfolio(state, instrument)) &&
        instrument.entryUniverseAllowed !== false &&
        !unpricedBooks.has(instrument.currency) &&
        !state.accounts[instrument.currency].blocked &&
        positionSlotsUsed(state, instrument.currency) <
          state.config.maxPositions &&
        state.tradedSessions[instrument.symbol] !== instrument.sessionDate
      ) {
        queueOrder(
          state,
          instrument,
          'buy',
          enhanced
            ? assessment.reason
            : '20·60일 상승 추세 및 확정 거래량 조건 충족',
          assessment,
          now,
        );
      } else {
        const reason =
          instrument.eventIntelligence?.entryAllowed === false
            ? `뉴스·발표: ${instrument.eventIntelligence.reasons[0]}`
            : unpricedBooks.has(instrument.currency)
              ? '보유 종목 시세 확인 필요 · 신규 매수 보류'
              : state.tradedSessions[instrument.symbol] ===
                  instrument.sessionDate
                ? '같은 거래일 재진입 방지'
                : state.accounts[instrument.currency].blocked
                  ? '일일 손실 한도 · 신규 매수 중단'
                  : instrument.entryUniverseAllowed === false
                    ? '전체 시장 후보에서 제외 · 신규 진입 보류'
                    : (observation || swing) &&
                        assessment.eligible &&
                        !canFundPortfolio(state, instrument)
                      ? `${observation ? '단타 관측 매매' : '스윙 포지션'} · 1주 위험 예산·배정 금액 부족`
                      : assessment.eligible
                        ? '시장별 보유·대기 종목 한도 도달'
                        : assessment.reason;
        const signature = `${instrument.sessionDate}:${reason}`;
        if (state.lastSignals[instrument.symbol] !== signature) {
          record(state, instrument, 'skip', reason, now, {
            evidence: evidenceFor(instrument, assessment, now),
          });
          state.lastSignals[instrument.symbol] = signature;
        }
      }
    }
    state.lastTickAt = new Date(now).toISOString();
  }
  // A replay steps the clock by whole sessions on purpose; only the live
  // ledger has a wall clock whose silence means something stopped.
  if (!state.comparison && !state.retainFullLedger) {
    // Uptime is only claimed for the stretch the ledger actually watched. The
    // last round before this one is the honest start: everything from there on
    // is either a recorded window or a minute the engine was awake for.
    state.outageWatchSince ??=
      previous.marketData?.checkedAt ?? new Date(now).toISOString();
    recordOutage(state, previous.marketData?.checkedAt, now);
  }
  state.marketData = {
    ...state.marketData,
    provider: frame.provider ?? state.marketData.provider,
    collectionCoverage: frame.collectionCoverage ?? null,
    checkedAt: new Date(now).toISOString(),
    nextCheckAt: new Date(now + 60_000).toISOString(),
    status: state.instruments.every((item) => item.state === 'error')
      ? 'error'
      : [...state.instruments, ...state.benchmarks].some(
            (item) => item.state === 'error' || item.state === 'stale',
          )
        ? 'partial'
        : 'connected',
  };
  state.updatedAt = new Date(now).toISOString();
  state.equityHistory.push({
    at: state.updatedAt,
    KRW: equity(state, 'KRW'),
    USD: equity(state, 'USD'),
  });
  state.equityHistory = state.equityHistory.slice(-300);
  state.events = state.events.slice(0, 100);
  if (!state.retainFullLedger) state.orders = state.orders.slice(0, 100);
  state.performance ??= {};
  for (const currency of ['KRW', 'USD']) {
    const value = equity(state, currency),
      prior = state.performance[currency] ?? {
        peak: state.accounts[currency].initialCash,
        maxDrawdownPct: 0,
      };
    prior.peak = Math.max(prior.peak, value);
    prior.maxDrawdownPct = Math.max(
      prior.maxDrawdownPct,
      (1 - value / prior.peak) * 100,
    );
    state.performance[currency] = prior;
  }
  if (enhanced && !state.comparison)
    for (const [id, child] of Object.entries(state.comparisons ?? {})) {
      child.status = state.status;
      state.comparisons[id] = updateMarketState(child, frame, now);
    }
  if (enhanced && !state.comparison && !state.weeklyCandidate)
    syncWeeklyReview(state, frame, now, weeklyDependencies);
  compactComparisonMarketData(state);
  return state;
}

export function marketCommand(previous, command, now = Date.now()) {
  const state = structuredClone(previous);
  switch (command.action) {
    case 'start':
      state.status = 'running';
      addJournal(
        state,
        '실제 시장 데이터 기반 자동 모의매매 시작 · 60초마다 확인합니다.',
        now,
      );
      break;
    case 'pause':
      state.status = 'paused';
      state.pending = [];
      addJournal(
        state,
        '자동 모의매매 일시정지 · 대기 주문 취소. 실제 시세 관찰은 계속됩니다.',
        now,
      );
      break;
    case 'stop':
      state.status = 'stopped';
      state.pending = [];
      addJournal(
        state,
        '자동 매매 중단 · 보유 종목과 원장 유지. 중단 중에는 자동 청산도 실행하지 않습니다.',
        now,
      );
      break;
    case 'configure':
      if (state.status === 'running')
        throw new Error('일시정지한 후 설정을 변경해 주세요.');
      state.config = validateMarketConfig(command.config);
      state.pending = [];
      addJournal(
        state,
        '실제 데이터 전략 설정 저장 · 수익성이 검증된 값은 아닙니다.',
        now,
      );
      break;
    case 'review': {
      const recommendation = decideRecommendation(state, command, now);
      const decisionLabel =
        recommendation.status === 'expired'
          ? '만료로 미적용'
          : command.verdict === 'approve'
            ? '승인 의도'
            : command.verdict === 'reject'
              ? '거절'
              : '보류';
      addJournal(
        state,
        `${recommendation.name}: 추천 ${decisionLabel} 기록 · shadow 단계이므로 기존 주문에는 영향이 없습니다.`,
        now,
      );
      break;
    }
    case 'strategy_propose':
    case 'strategy_cancel':
    case 'strategy_apply': {
      const proposal = weeklyStrategyCommand(
        state,
        command,
        now,
        weeklyDependencies,
      );
      addJournal(
        state,
        command.action === 'strategy_propose'
          ? '전략 변경 후보 등록 · 새 시세로 독립 전진 검증을 시작합니다.'
          : command.action === 'strategy_cancel'
            ? '전략 후보 검증을 취소하고 기록을 보존했습니다.'
            : `검증된 전략 후보 ${proposal.id}를 모의계좌에 적용했습니다.`,
        now,
      );
      break;
    }
    default:
      throw new Error('지원하지 않는 실제 데이터 매매 명령입니다.');
  }
  state.updatedAt = new Date(now).toISOString();
  for (const child of Object.values(state.comparisons ?? {})) {
    child.status = state.status;
    if (state.status !== 'running') child.pending = [];
  }
  return state;
}
