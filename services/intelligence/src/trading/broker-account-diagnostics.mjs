import { kisPaperFailureCode } from './kis-paper-adapter.mjs';

const RECENT_LIMIT = 24;
const MAX_BYTES = 16_384;
const phases = ['queue', 'lock', 'pacing', 'operation', 'release', 'complete'];
const stages = [
  'quote',
  'open_orders',
  'executions',
  'balance',
  'balance_NASD',
  'balance_NYSE',
  'balance_AMEX',
  'buying_power',
  'complete',
];
const number = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(value))
    : null;
const timestamp = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value))
    ? value
    : null;
const code = (value) =>
  typeof value === 'string' && /^[A-Z0-9_-]{1,64}$/.test(value) ? value : null;

function requestTiming(request) {
  if (!request || typeof request !== 'object') return null;
  // Keep only fixed API paths and scheduler measurements. Never copy URL
  // queries, account numbers, request/response bodies, headers or errors.
  const result = {
    path:
      typeof request.path === 'string' &&
      request.path.length <= 160 &&
      /^\/(?:uapi|oauth2)\/[A-Za-z0-9/_-]+$/.test(request.path)
        ? request.path
        : null,
    method: ['GET', 'POST'].includes(request.method) ? request.method : null,
    priority: [0, 2, 5, 8, 10, 20].includes(request.priority)
      ? request.priority
      : null,
    phase: phases.includes(request.phase) ? request.phase : null,
    failurePhase: phases.includes(request.failurePhase)
      ? request.failurePhase
      : null,
    outcome: ['resolved', 'rejected', 'aborted'].includes(request.outcome)
      ? request.outcome
      : null,
  };
  for (const key of ['queuedAt', 'dispatchedAt', 'completedAt'])
    result[key] = timestamp(request[key]);
  for (const key of [
    'queueWaitMs',
    'lockWaitMs',
    'pacingWaitMs',
    'operationMs',
    'releaseMs',
    'elapsedMs',
  ])
    result[key] = number(request[key]);
  return result;
}

export function brokerAccountFailureDiagnostic({
  adapter,
  accountId,
  stage,
  error,
  start,
  at,
  timeoutMs,
}) {
  let budget;
  try {
    budget = adapter.requestBudget?.();
  } catch {
    /* Diagnostics are optional. */
  }
  const record = {
    event: 'kis-account-read-failure-v1',
    at: new Date(at).toISOString(),
    accountId: ['paper-krw', 'paper-usd'].includes(accountId)
      ? accountId
      : null,
    stage: stages.includes(stage) ? stage : null,
    errorCode:
      error?.name === 'TimeoutError'
        ? 'BROKER_ACCOUNT_DEADLINE'
        : kisPaperFailureCode(error),
    upstreamCode: /^EGW\d{5}$/.test(error?.upstreamCode ?? '')
      ? error.upstreamCode
      : null,
    httpStatus:
      Number.isInteger(error?.status) &&
      error.status >= 100 &&
      error.status <= 599
        ? error.status
        : null,
    requestPath: requestTiming({ path: error?.requestPath })?.path ?? null,
    elapsedMs: number(Math.max(0, at - start)),
    timeoutMs: number(timeoutMs),
    timingAvailable: Boolean(budget),
    requestBudget: {},
    activeRequest: requestTiming(budget?.activeRequest),
    recentRequests: Array.isArray(budget?.recentRequests)
      ? budget.recentRequests
          .slice(-RECENT_LIMIT)
          .map(requestTiming)
          .filter(Boolean)
      : [],
  };
  for (const key of [
    'requests',
    'pending',
    'rateLimitResponses',
    'minimumSpacingMs',
    'maximumQueueWaitMs',
  ])
    record.requestBudget[key] = number(budget?.[key]);
  for (const key of ['lastRequestAt', 'cooldownUntil'])
    record.requestBudget[key] = timestamp(budget?.[key]);
  record.requestBudget.lastRateLimitCode = code(budget?.lastRateLimitCode);
  // A failure must not create an unbounded log entry even if future scheduler
  // measurements grow. Keep the newest completed requests and active phase.
  while (
    record.recentRequests.length &&
    Buffer.byteLength(JSON.stringify(record)) > MAX_BYTES
  )
    record.recentRequests.shift();
  return record;
}
