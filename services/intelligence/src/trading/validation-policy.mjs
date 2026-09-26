import { createHash } from 'node:crypto';

export const DECISION_POLICY_VERSION = 'hybrid-shadow-v1';
export const FORWARD_VALIDATION_POLICY = 'hybrid-forward-v1';

export const FORWARD_PROMOTION_CRITERIA = Object.freeze({
  closedTrades: 200,
  averageR: 0.1,
  profitFactor: 1.2,
  doubleCostTotalR: 0,
  positiveCompletedWindows: 2,
});

export function calendarWindow(at) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 7);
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

export function forwardAssignment(at, decisionPolicyVersion, configurationKey) {
  return {
    policyVersion: FORWARD_VALIDATION_POLICY,
    decisionPolicyVersion,
    configurationKey,
    window: calendarWindow(at),
    frozenAtCreation: true,
  };
}

export function isCompletedWindow(window, now = Date.now()) {
  const current = calendarWindow(now);
  return Boolean(window && current && window < current);
}
