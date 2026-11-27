import { acquireClient, releaseClient } from '../db.mjs';
import { createHash } from 'node:crypto';
import {
  setTimeout as pause,
  setImmediate as defer,
} from 'node:timers/promises';

// KIS paper REST is account-scoped, 1 request/second (2026-04-20).
export const KIS_PAPER_MIN_SPACING_MS = 1_200;
const READ_QUEUE_AGE_MS = 10_000;
const REQUEST_TIMING_LIMIT = 128;

export function createKisRequestScheduler({
  account,
  pool,
  spacingMs = KIS_PAPER_MIN_SPACING_MS,
  sleep = (delay, signal) => pause(delay, undefined, { signal }),
  queueClock = () => performance.now(),
} = {}) {
  if (!Number.isFinite(spacingMs) || spacingMs < 0)
    throw new Error('KIS 호출 간격이 잘못됐습니다.');
  // Production callers cannot relax the account-wide paper quota.
  if (pool) spacingMs = Math.max(KIS_PAPER_MIN_SPACING_MS, spacingMs);
  const lock = BigInt.asIntN(
    64,
    BigInt(
      `0x${createHash('sha256').update(`kis-paper:${account}`).digest('hex').slice(0, 16)}`,
    ),
  ).toString();
  const queue = [];
  const recentRequests = [];
  let activeRequest = null;
  let draining = false;
  const stats = {
    requests: 0,
    pending: 0,
    lastRequestAt: null,
    rateLimitResponses: 0,
    lastRateLimitCode: null,
    cooldownUntil: null,
    agedQueueSelections: 0,
    maximumQueueWaitMs: 0,
  };

  const elapsed = (from) => Math.max(0, Math.round(queueClock() - from));
  async function execute(operation, signal, timing) {
    signal?.throwIfAborted();
    timing.phase = 'lock';
    const lockAt = queueClock();
    let client;
    let locked = false;
    let discard = false;
    try {
      if (pool) {
        client = await acquireClient(pool);
        // Join PostgreSQL's waiting lock queue. A tight try-lock loop can
        // let a busy collector repeatedly jump ahead of another process.
        // The short server-side timeout makes an aborted waiter recover
        // without leaving a lock acquisition running in the background.
        await client.query("SET statement_timeout = '500ms'");
        while (!locked) {
          signal?.throwIfAborted();
          try {
            await client.query('SELECT pg_advisory_lock($1::bigint)', [lock]);
            locked = true;
          } catch (error) {
            if (error?.code !== '57014') throw error;
          }
        }
      }
      timing.lockWaitMs = elapsed(lockAt);
      timing.phase = 'pacing';
      const pacingAt = queueClock();
      // Hold the account lock through the response. Waiting before *each*
      // request also preserves spacing across processes and process restarts,
      // without persisting credentials, tokens or budget rows in the DB.
      if (spacingMs) await sleep(spacingMs, signal);
      signal?.throwIfAborted();
      timing.pacingWaitMs = elapsed(pacingAt);
      timing.phase = 'operation';
      timing.dispatchedAt = new Date().toISOString();
      const operationAt = queueClock();
      stats.requests += 1;
      stats.lastRequestAt = new Date().toISOString();
      try {
        return await operation();
      } finally {
        // Includes buffered body receipt and any quota cooldown in the caller;
        // this is not broker acceptance or pure network latency.
        timing.operationMs = elapsed(operationAt);
      }
    } catch (error) {
      timing.failurePhase = timing.phase;
      throw error;
    } finally {
      // Capture interrupted lock/pacing waits as well as completed waits.
      if (timing.phase === 'lock') timing.lockWaitMs = elapsed(lockAt);
      if (timing.phase === 'pacing')
        timing.pacingWaitMs = Math.max(0, elapsed(lockAt) - timing.lockWaitMs);
      timing.phase = 'release';
      const releaseAt = queueClock();
      if (locked) {
        try {
          await client.query('SELECT pg_advisory_unlock($1::bigint)', [lock]);
        } catch {
          discard = true;
        }
      }
      if (client && !discard) {
        try {
          await client.query('RESET statement_timeout');
        } catch {
          discard = true;
        }
      }
      releaseClient(client, discard);
      timing.releaseMs = elapsed(releaseAt);
    }
  }

  async function drain() {
    while (queue.length) {
      const selectionAt = queueClock();
      const priority = (job) =>
        job.priority < 10 && selectionAt - job.queuedAt >= READ_QUEUE_AGE_MS
          ? 9
          : job.priority;
      // A continuous account chain must not starve collection/auth forever.
      // Aged queries remain below fresh quotes (10) and every order POST (20).
      queue.sort(
        (a, b) => priority(b) - priority(a) || a.queuedAt - b.queuedAt,
      );
      const job = queue.shift();
      const waited = Math.max(0, selectionAt - job.queuedAt);
      const timing = {
        path: job.path,
        method: job.method,
        priority: job.priority,
        queuedAt: job.queuedAtIso,
        queueWaitMs: Math.round(waited),
        lockWaitMs: null,
        pacingWaitMs: null,
        operationMs: null,
        releaseMs: null,
        dispatchedAt: null,
        failurePhase: null,
        phase: 'queue',
      };
      activeRequest = timing;
      stats.maximumQueueWaitMs = Math.max(stats.maximumQueueWaitMs, waited);
      if (job.priority < 10 && waited >= READ_QUEUE_AGE_MS)
        stats.agedQueueSelections += 1;
      try {
        const value = await execute(job.operation, job.signal, timing);
        timing.outcome = 'resolved';
        job.resolve(value);
      } catch (error) {
        timing.failurePhase ??= timing.phase;
        timing.outcome = job.signal?.aborted ? 'aborted' : 'rejected';
        job.reject(error);
      } finally {
        recentRequests.push({
          ...timing,
          phase: 'complete',
          elapsedMs: elapsed(job.queuedAt),
          completedAt: new Date().toISOString(),
        });
        if (recentRequests.length > REQUEST_TIMING_LIMIT)
          recentRequests.shift();
        activeRequest = null;
        stats.pending -= 1;
      }
      // Let the completed request's consumer parse its buffered response and
      // enqueue the next account/order step before selecting background work.
      await defer();
    }
    draining = false;
  }
  async function run(operation, { signal, priority = 0, path, method } = {}) {
    signal?.throwIfAborted();
    stats.pending += 1;
    const promise = new Promise((resolve, reject) =>
      queue.push({
        operation,
        signal,
        priority,
        resolve,
        reject,
        queuedAt: queueClock(),
        queuedAtIso: new Date().toISOString(),
        // Endpoint names only: never expose URLs, queries, headers or bodies.
        path:
          typeof path === 'string' &&
          path.length <= 160 &&
          /^\/(?:uapi|oauth2)\/[A-Za-z0-9/_-]+$/.test(path)
            ? path
            : null,
        method: ['GET', 'POST'].includes(method) ? method : null,
      }),
    );
    if (!draining) {
      draining = true;
      queueMicrotask(() => void drain());
    }
    return promise;
  }

  return Object.freeze({
    run,
    // Called while run() still owns the account lock, so the cooldown applies
    // to the API, research collector and separate one-off commands together.
    async cooldown(ms, code, signal) {
      stats.rateLimitResponses += 1;
      stats.lastRateLimitCode = code;
      stats.cooldownUntil = new Date(Date.now() + ms).toISOString();
      await sleep(ms, signal);
    },
    status: () => ({
      ...stats,
      counterScope: 'process',
      minimumSpacingMs: spacingMs,
      coordination: pool ? 'postgres-account-lock' : 'process-queue',
      responseSerialized: true,
      queuePolicy: 'bounded-query-wait-v1',
      queryAgeThresholdMs: READ_QUEUE_AGE_MS,
      requestTimingPolicy: 'kis-request-timing-v1',
      requestTimingLimit: REQUEST_TIMING_LIMIT,
      activeRequest: activeRequest ? { ...activeRequest } : null,
      recentRequests: recentRequests.map((request) => ({ ...request })),
    }),
  });
}
