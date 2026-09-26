import { ensureHybridLedger, readHybridLedger } from './hybrid-ledger.mjs';
import {
  DECISION_POLICY_VERSION,
  FORWARD_PROMOTION_CRITERIA,
  FORWARD_VALIDATION_POLICY,
  isCompletedWindow,
  strategyConfigurationKey,
} from './validation-policy.mjs';

const finite = (value) => Number.isFinite(value);

function netR(plan, marketExitPrice, costMultiple = 1) {
  if (!(plan?.initialRisk > 0 && marketExitPrice > 0)) return null;
  const cost = plan.cost ?? {};
  const exitPrice =
    marketExitPrice * (1 - ((cost.slippageBps ?? 0) * costMultiple) / 10_000);
  const buyFee = (plan.entryPrice * (cost.feeBps ?? 0) * costMultiple) / 10_000;
  const sellFee =
    (exitPrice * ((cost.feeBps ?? 0) + (cost.sellTaxBps ?? 0)) * costMultiple) /
    10_000;
  return (exitPrice - plan.entryPrice - buyFee - sellFee) / plan.initialRisk;
}

function close(outcome, kind, marketPrice, at) {
  outcome.status = 'closed';
  outcome.exitKind = kind;
  outcome.exitMarketPrice = marketPrice;
  outcome.closedAt = at;
  outcome.r = netR(outcome.plan, marketPrice);
}

/**
 * Counterfactual shadow outcome for every recommendation, regardless of the
 * user's choice. Completed one-minute bars decide stop/target ordering. If both
 * levels appear inside one bar there is no honest ordering, so the outcome is
 * marked ambiguous and excluded from performance statistics.
 */
function updateRows(rows, instruments, now, onTransition = () => {}) {
  const current = new Map(instruments.map((item) => [item.symbol, item]));
  for (const recommendation of rows) {
    const outcome = recommendation.outcome;
    if (!outcome || outcome.status !== 'open') continue;
    const previousStatus = outcome.status;
    const instrument = current.get(recommendation.symbol);
    if (!instrument) continue;
    const unseen = (instrument.intraday?.oneMinute ?? [])
      .filter((bar) => {
        const at = Date.parse(bar.at);
        return (
          finite(at) &&
          at > Date.parse(outcome.lastBarAt ?? recommendation.marketAt) &&
          at > Date.parse(recommendation.marketAt)
        );
      })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const bar of unseen) {
      outcome.lastBarAt = bar.at;
      outcome.observedBars = (outcome.observedBars ?? 0) + 1;
      outcome.maxFavorableR = Math.max(
        outcome.maxFavorableR,
        (bar.high - outcome.plan.entryPrice) / outcome.plan.initialRisk,
      );
      outcome.maxAdverseR = Math.min(
        outcome.maxAdverseR,
        (bar.low - outcome.plan.entryPrice) / outcome.plan.initialRisk,
      );
      const stop = bar.low <= outcome.plan.stopPrice;
      const target = bar.high >= outcome.plan.targetPrice;
      if (stop && target) {
        outcome.status = 'ambiguous';
        outcome.exitKind = 'same_minute_stop_and_target';
        outcome.closedAt = bar.at;
        outcome.r = null;
        break;
      }
      if (stop) {
        close(
          outcome,
          'stop',
          Math.min(outcome.plan.stopPrice, bar.open),
          bar.at,
        );
        break;
      }
      if (target) {
        close(outcome, 'target', outcome.plan.targetPrice, bar.at);
        break;
      }
    }
    if (
      outcome.status === 'open' &&
      instrument.eventRisk?.status === 'blocked' &&
      instrument.state === 'ready' &&
      instrument.price > 0 &&
      Date.parse(instrument.at ?? '') > Date.parse(recommendation.marketAt)
    ) {
      close(outcome, 'event_block', instrument.price, instrument.at);
    }
    if (
      outcome.status === 'open' &&
      now >= Date.parse(outcome.maxHoldingAt) &&
      instrument.state === 'ready' &&
      instrument.price > 0 &&
      Date.parse(instrument.at ?? '') > Date.parse(recommendation.marketAt)
    )
      close(outcome, 'max_holding', instrument.price, instrument.at);
    if (outcome.status !== previousStatus) onTransition(recommendation);
  }
}

export function updateRecommendationOutcomes(
  state,
  instruments,
  now = Date.now(),
) {
  const ledger = ensureHybridLedger(state);
  updateRows(ledger.recommendations, instruments, now);
  updateRows(ledger.autoPaperTrades, instruments, now, (trade) => {
    trade.status = trade.outcome.status;
    ledger.audit.unshift({
      type: 'auto_paper_outcome',
      tradeId: trade.id,
      status: trade.outcome.status,
      exitKind: trade.outcome.exitKind ?? null,
      r: trade.outcome.r ?? null,
      at: trade.outcome.closedAt,
    });
    ledger.audit = ledger.audit.slice(0, 5_000);
  });
  ledger.updatedAt = new Date(now).toISOString();
}

const stats = (items) => {
  const ordered = [...items].sort(
    (a, b) =>
      Date.parse(a.outcome?.closedAt ?? a.createdAt ?? '') -
      Date.parse(b.outcome?.closedAt ?? b.createdAt ?? ''),
  );
  const values = ordered.map((item) => item.outcome.r).filter(finite);
  const wins = values.filter((value) => value > 0);
  const losses = values.filter((value) => value < 0);
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = -losses.reduce((sum, value) => sum + value, 0);
  let equity = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const value of values) {
    equity += value;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const doubleCostValues = ordered
    .map((item) => netR(item.outcome.plan, item.outcome.exitMarketPrice, 2))
    .filter(finite);
  return {
    count: values.length,
    winRate: values.length ? wins.length / values.length : null,
    averageR: values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : null,
    totalR: values.reduce((sum, value) => sum + value, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    profitFactorUnbounded: values.length > 0 && grossLoss === 0 && grossWin > 0,
    maxDrawdownR,
    doubleCostTotalR: doubleCostValues.reduce((sum, value) => sum + value, 0),
  };
};

const groupedStats = (items, key) => {
  const groups = new Map();
  for (const item of items) {
    const label = key(item) ?? 'UNKNOWN';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  return Object.fromEntries(
    [...groups.entries()].map(([label, rows]) => [label, stats(rows)]),
  );
};

function promotionEvidence(rows, now, configurationKey) {
  const forward = rows.filter(
    (item) =>
      item.evaluation?.policyVersion === FORWARD_VALIDATION_POLICY &&
      item.evaluation?.decisionPolicyVersion === DECISION_POLICY_VERSION &&
      Boolean(configurationKey) &&
      item.evaluation?.configurationKey === configurationKey &&
      item.evaluation?.frozenAtCreation === true &&
      isCompletedWindow(item.evaluation?.window, now),
  );
  const result = stats(forward);
  const windows = groupedStats(forward, (item) => item.evaluation.window);
  const positiveWindows = Object.values(windows).filter(
    (item) => item.count > 0 && item.totalR > 0,
  ).length;
  const completedWindows = Object.keys(windows).length;
  const checks = [
    {
      id: 'closedTrades',
      passed: result.count >= FORWARD_PROMOTION_CRITERIA.closedTrades,
    },
    {
      id: 'averageR',
      passed:
        (result.averageR ?? -Infinity) >= FORWARD_PROMOTION_CRITERIA.averageR,
    },
    {
      id: 'profitFactor',
      passed:
        result.profitFactorUnbounded ||
        (result.profitFactor ?? 0) >= FORWARD_PROMOTION_CRITERIA.profitFactor,
    },
    {
      id: 'doubleCostTotalR',
      passed:
        result.doubleCostTotalR > FORWARD_PROMOTION_CRITERIA.doubleCostTotalR,
    },
    {
      id: 'positiveCompletedWindows',
      passed:
        positiveWindows >= FORWARD_PROMOTION_CRITERIA.positiveCompletedWindows,
    },
  ];
  return {
    policyVersion: FORWARD_VALIDATION_POLICY,
    decisionPolicyVersion: DECISION_POLICY_VERSION,
    configurationKey,
    locked: true,
    eligible: checks.every((item) => item.passed),
    closedTrades: result.count,
    averageR: result.averageR,
    profitFactor: result.profitFactor,
    profitFactorUnbounded: result.profitFactorUnbounded,
    doubleCostCumulativeR: result.doubleCostTotalR,
    maxDrawdownR: result.maxDrawdownR,
    completedWindows,
    positiveWindows,
    checks,
  };
}

export function summarizeRecommendationOutcomes(
  recommendations = [],
  now = Date.now(),
  configurationKey = null,
) {
  const measured = recommendations.filter(
    (item) => item.outcome?.status === 'closed' && finite(item.outcome.r),
  );
  const byVerdict = {};
  for (const verdict of ['approve', 'reject', 'hold', 'unreviewed']) {
    const rows = measured.filter(
      (item) => (item.userVerdict ?? 'unreviewed') === verdict,
    );
    byVerdict[verdict] = stats(rows);
  }
  const strategies = new Set(
    recommendations.map((item) => item.strategyId).filter(Boolean),
  );
  const promotionByStrategy = Object.fromEntries(
    [...strategies].map((strategyId) => [
      strategyId,
      promotionEvidence(
        measured.filter((item) => item.strategyId === strategyId),
        now,
        configurationKey,
      ),
    ]),
  );
  return {
    ...stats(measured),
    open: recommendations.filter((item) => item.outcome?.status === 'open')
      .length,
    ambiguous: recommendations.filter(
      (item) => item.outcome?.status === 'ambiguous',
    ).length,
    byVerdict,
    byStrategy: groupedStats(measured, (item) => item.strategyId),
    byRegime: groupedStats(measured, (item) => item.regimeCode),
    byScoreBucket: groupedStats(measured, (item) => item.scoreBucket),
    byWindow: groupedStats(measured, (item) => item.evaluation?.window),
    promotionByStrategy,
    validationPolicy: {
      id: FORWARD_VALIDATION_POLICY,
      criteria: FORWARD_PROMOTION_CRITERIA,
      currentWindowExcluded: true,
    },
    claim:
      measured.length >= 200
        ? '전체 표본은 200개 이상입니다. 자동 승격은 완료된 월의 사전등록 표본만 따로 판정합니다.'
        : `자동 승격 표본까지 ${Math.max(0, 200 - measured.length)}개 부족합니다.`,
  };
}

export function summarizeAutoPaperOutcomes(trades = []) {
  const measured = trades.filter(
    (item) => item.outcome?.status === 'closed' && finite(item.outcome.r),
  );
  const result = stats(measured);
  return {
    ...result,
    awaitingEntry: trades.filter((item) => item.status === 'awaiting_entry')
      .length,
    open: trades.filter((item) => item.outcome?.status === 'open').length,
    ambiguous: trades.filter((item) => item.outcome?.status === 'ambiguous')
      .length,
    cancelled: trades.filter((item) => item.status === 'cancelled').length,
    expired: trades.filter((item) => item.status === 'expired').length,
    byStrategy: groupedStats(measured, (item) => item.strategyId),
    byRegime: groupedStats(measured, (item) => item.regimeCode),
    claim: measured.length
      ? `자동 모의매매 ${measured.length}건의 비용 반영 사후 성과입니다.`
      : '승격 기준을 통과한 전략의 자동 모의 체결 표본을 기다리고 있습니다.',
  };
}

export function syncStrategyEvidenceFromRecommendations(
  state,
  now = Date.now(),
) {
  const ledger = readHybridLedger(state);
  const summary = summarizeRecommendationOutcomes(
    ledger.recommendations,
    now,
    strategyConfigurationKey(state.config),
  );
  state.strategyEvidence ??= {};
  for (const [strategyId, evidence] of Object.entries(
    summary.promotionByStrategy,
  ))
    state.strategyEvidence[strategyId] = evidence;
  return summary;
}

export const _test = { netR };
