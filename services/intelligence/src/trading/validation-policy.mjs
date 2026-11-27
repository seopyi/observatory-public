import { createHash } from 'node:crypto';

export const DECISION_POLICY_VERSION = 'hybrid-shadow-v6';
// v3: outcomes whose minute record has an unexplained hole are left out, and the
// average R has to clear zero at its 95% lower bound, not only as a point value.
// v4: the forward record fills at the next minute's open like the automated
// ledger does, each trade is compared with its index over the same minutes, and
// the average R has to clear three clustered standard errors.
// v5: revalidation fills at its observed price and time, never an earlier open;
// uncertain intrabar paths take the stop-first loss, and double-cost stress
// includes entry as well as exit costs. All filled outcomes must be measurable.
// Prior samples remain readable but can never promote this policy.
export const FORWARD_VALIDATION_POLICY = 'hybrid-forward-v6';

export const MARKET_TIME_ZONES = Object.freeze({
  한국: 'Asia/Seoul',
  KR: 'Asia/Seoul',
  KRX: 'Asia/Seoul',
  미국: 'America/New_York',
  US: 'America/New_York',
  NASD: 'America/New_York',
  NYSE: 'America/New_York',
  AMEX: 'America/New_York',
});

export const FORWARD_PROMOTION_CRITERIA = Object.freeze({
  closedTrades: 200,
  averageR: 0.1,
  // Two hundred trades at +0.10 R is about one standard error from zero, so the
  // point value alone passes a strategy with no edge far too often. The bound
  // clusters trades by entry session, because signals that fire on the same
  // day share that day's market and are not independent draws.
  averageRLow95: 0,
  // Four strategy-market pairs are judged again every month and the first to
  // pass is promoted. Round three held seven candidates to t >= 3.0 for the
  // same reason; the forward gate is held to the same bar.
  averageRLowT3: 0,
  profitFactor: 1.2,
  doubleCostTotalR: 0,
  positiveCompletedWindows: 2,
  // Round three's most telling number was the index: +59% while the best rule
  // made +3%. A trade has to beat holding its index over the same minutes, net
  // of costs, and nearly every trade has to have that comparison.
  averageExcessReturn: 0,
  benchmarkCoverage: 0.9,
});

export const MONTHLY_STABILITY_CRITERIA = Object.freeze({
  closedTrades: 400,
  completedMonths: 6,
  regimes: 2,
  matureClosedTrades: 800,
  matureCompletedMonths: 12,
});

export function tradingTimeZone(market) {
  return MARKET_TIME_ZONES[String(market ?? '').trim()] ?? 'UTC';
}

export function tradingMarketCode(market) {
  const timeZone = tradingTimeZone(market);
  if (timeZone === 'Asia/Seoul') return 'KR';
  if (timeZone === 'America/New_York') return 'US';
  return null;
}

export function strategyEvidenceKey(strategyId, market) {
  const id = String(strategyId ?? '').trim();
  const marketCode = tradingMarketCode(market);
  return id && marketCode ? `${id}:${marketCode}` : null;
}

export function nextCalendarWindow(window) {
  if (!/^\d{4}-\d{2}$/.test(window ?? '')) return null;
  const [year, month] = window.split('-').map(Number);
  if (!(month >= 1 && month <= 12)) return null;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
}

export function validationCohortKey(configurationKey, market) {
  const marketCode = tradingMarketCode(market);
  const config = String(configurationKey ?? '').trim();
  return config && marketCode
    ? `${FORWARD_VALIDATION_POLICY}:${config}:${marketCode}`
    : null;
}

export function calendarWindow(at, timeZone = 'UTC') {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(date);
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    return year && month ? `${year}-${month}` : null;
  } catch {
    return null;
  }
}

/** The exchange-local trading date, YYYY-MM-DD. Regular sessions never cross midnight. */
export function calendarDate(at, timeZone = 'UTC') {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return null;
  }
}

const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stable(child)]),
    );
  return value;
};

export function strategyConfigurationKey(config = {}) {
  return createHash('sha256')
    .update(JSON.stringify(stable(config)))
    .digest('hex')
    .slice(0, 24);
}

export function forwardAssignment(
  at,
  decisionPolicyVersion,
  configurationKey,
  market = null,
  sessionDate = null,
  cohort = null,
) {
  const marketTimeZone = tradingTimeZone(market);
  const expectedCohortKey = validationCohortKey(configurationKey, market);
  const cohortMatches =
    Boolean(expectedCohortKey) &&
    cohort?.key === expectedCohortKey &&
    cohort?.configurationKey === configurationKey &&
    cohort?.marketTimeZone === marketTimeZone;
  const sessionWindow = /^\d{4}-\d{2}-\d{2}$/.test(sessionDate ?? '')
    ? sessionDate.slice(0, 7)
    : null;
  return {
    policyVersion: FORWARD_VALIDATION_POLICY,
    decisionPolicyVersion,
    configurationKey,
    window: sessionWindow ?? calendarWindow(at, marketTimeZone),
    windowBasis: 'exchange_session',
    marketTimeZone,
    cohortKey: cohortMatches ? cohort.key : null,
    cohortStartedAt: cohortMatches ? cohort.startedAt : null,
    eligibleFromWindow: cohortMatches ? cohort.eligibleFromWindow : null,
    fullWindowEligible: Boolean(
      cohortMatches &&
      cohort?.eligibleFromWindow &&
      (sessionWindow ?? calendarWindow(at, marketTimeZone)) >=
        cohort.eligibleFromWindow,
    ),
    frozenAtCreation: true,
  };
}

export function isCompletedWindow(window, now = Date.now(), timeZone = 'UTC') {
  const current = calendarWindow(now, timeZone);
  return Boolean(window && current && window < current);
}
