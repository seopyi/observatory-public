import { withDeadline } from '../lib/deadline.mjs';
import { BROKER_PAPER_ACCOUNTS } from './broker-paper-runtime.mjs';
import {
  refreshBrokerPaperState,
  updateBrokerPaperReadiness,
} from './market-store.mjs';
import { kisPaperFailureCode } from './kis-paper-adapter.mjs';
import { intradaySession } from './intraday-engine.mjs';
import { readBrokerState } from './broker-state-store.mjs';
import {
  recoverablePaperTransportStop,
  resolvedPaperOrderStop,
} from './broker-paper-stop-policy.mjs';
import { brokerAccountFailureDiagnostic } from './broker-account-diagnostics.mjs';

export function brokerAccountCadenceMs(target, at, book) {
  if (target.market === 'KR')
    return intradaySession('KRW', at).open ? 30_000 : 60_000;
  const stop = book?.killSwitches?.accounts?.[target.accountId];
  const systemStop = book?.killSwitches?.system;
  const recovering =
    (systemStop?.active && recoverablePaperTransportStop(systemStop)) ||
    (stop?.active &&
      (recoverablePaperTransportStop(stop) ||
        resolvedPaperOrderStop(book, stop, at) ||
        (stop.actor === 'system' &&
          /^계좌 대사 불일치 \d+건$/.test(stop.reason))));
  const exposure =
    book?.observations?.[target.accountId]?.positions?.some(
      (p) => p.quantity !== 0,
    ) ||
    book?.orders?.some(
      (o) =>
        o.accountId === target.accountId &&
        [
          'submitting',
          'accepted',
          'partially_filled',
          'cancel_pending',
          'unknown',
        ].includes(o.state),
    );
  return intradaySession('USD', at).open ||
    recovering ||
    exposure ||
    book?.paperBudgetReviews?.[target.accountId]?.candidate
    ? 60_000
    : 300_000;
}

// Each account owns its deadline, retry clock and result. Slow US reads cannot
// invalidate a successful domestic snapshot or consume its timeout budget.
export function createBrokerAccountRunner(
  pool,
  adapter,
  {
    now = Date.now,
    update = updateBrokerPaperReadiness,
    refresh = refreshBrokerPaperState,
    readState = readBrokerState,
    onBrokerWork,
    reportFailure = (record) =>
      process.stderr.write(
        `[broker-account-diagnostic] ${JSON.stringify(record)}\n`,
      ),
    configurationValid = true,
    credentialsConfigured = true,
    submissionEnabled = false,
    timeoutFor = (target) => (target.market === 'KR' ? 30_000 : 60_000),
    cadenceFor = (target, at, state) =>
      brokerAccountCadenceMs(target, at, state?.brokerPaper),
  } = {},
) {
  const jobs = new Map();
  let healthAt = 0,
    healthBusy = false,
    stopped = false;
  const configured = {
    configurationValid,
    credentialsConfigured,
    paperSubmissionEnabled: submissionEnabled,
    adapterId: adapter.id,
    contractVerifiedAt: adapter.contractVerifiedAt,
  };
  const tasks = new Set();
  const launch = (job) => {
    const task = job().catch((error) =>
      process.stderr.write(
        `[broker-account] state persistence failed: ${kisPaperFailureCode(error)}\n`,
      ),
    );
    tasks.add(task);
    task.finally(() => tasks.delete(task));
  };
  async function checkHealth() {
    healthBusy = true;
    healthAt = now() + 60_000;
    try {
      await withDeadline(
        async (signal) => {
          await adapter.health();
          signal.throwIfAborted();
        },
        { timeoutMs: 45_000, message: 'broker_connection_probe_timeout' },
      );
      await update(
        pool,
        {
          ...configured,
          checkedAt: new Date(now()).toISOString(),
          brokerConnected: true,
          connectionErrorCode: null,
        },
        now(),
      );
    } catch (error) {
      await update(
        pool,
        {
          ...configured,
          checkedAt: new Date(now()).toISOString(),
          brokerConnected: false,
          connectionErrorCode: kisPaperFailureCode(error),
        },
        now(),
      );
    } finally {
      healthBusy = false;
    }
  }
  async function checkAccount(target) {
    const start = now();
    const job = jobs.get(target.accountId);
    job.busy = true;
    job.nextAt = start + cadenceFor(target, start);
    let stage = 'quote',
      marketDataReady = false;
    const priority = target.market === 'KR' ? 8 : 2;
    let failure = null,
      failureAt;
    try {
      await withDeadline(
        async (signal) => {
          const state = await readState(pool);
          signal.throwIfAborted();
          job.nextAt = start + cadenceFor(target, start, state);
          await adapter.getQuote({
            symbol: target.market === 'KR' ? '005930.KS' : 'AAPL',
            market: target.market,
            exchange: target.exchange,
            signal,
            priority,
          });
          marketDataReady = true;
          await refresh(pool, adapter, now(), {
            clock: now,
            accounts: [target],
            signal,
            priority,
            onStep: (s) => {
              stage = s;
            },
          });
          signal.throwIfAborted();
          stage = 'complete';
        },
        {
          timeoutMs: timeoutFor(target),
          message: `broker_${target.market}_account_timeout`,
        },
      );
    } catch (error) {
      failure = error;
      failureAt = now();
      // Capture before DB persistence or later requests rotate the live ring.
      // This evidence is a bounded log entry, never part of the order ledger.
      try {
        const reported = reportFailure(
          brokerAccountFailureDiagnostic({
            adapter,
            accountId: target.accountId,
            stage,
            error,
            start,
            at: failureAt,
            timeoutMs: timeoutFor(target),
          }),
        );
        if (reported?.then) void Promise.resolve(reported).catch(() => {});
      } catch {
        // A diagnostic sink must never prevent the readiness/guard update.
      }
    }
    try {
      const at = failureAt ?? now(),
        deadline = failure?.name === 'TimeoutError';
      if (failure) {
        job.failureStreak = (job.failureStreak ?? 0) + 1;
        // A failed cycle has already closed this account's submission gate.
        // Give the shared quote queue time to drain before retrying the chain.
        job.nextAt = Math.max(
          job.nextAt,
          at +
            Math.min(60_000, 10_000 * 2 ** Math.min(job.failureStreak - 1, 3)),
        );
      } else job.failureStreak = 0;
      await update(
        pool,
        {
          ...configured,
          checkedAt: new Date(at).toISOString(),
          ...(!failure
            ? { brokerConnected: true, connectionErrorCode: null }
            : {}),
          accounts: {
            [target.accountId]: {
              readReady: !failure,
              marketDataReady,
              checkedAt: new Date(at).toISOString(),
              errorCode: failure
                ? deadline
                  ? 'BROKER_ACCOUNT_DEADLINE'
                  : kisPaperFailureCode(failure)
                : null,
              errorKind: failure ? (deadline ? 'deadline' : 'request') : null,
              requestPath: failure?.requestPath ?? null,
              stage,
              elapsedMs: Math.max(0, at - start),
              timeoutMs: timeoutFor(target),
              priority,
            },
          },
        },
        at,
      );
      if (failure)
        process.stderr.write(
          `[broker-account] ${target.accountId} ${stage} ${deadline ? 'BROKER_ACCOUNT_DEADLINE' : kisPaperFailureCode(failure)} ${Math.max(0, at - start)}ms\n`,
        );
      if (!failure) await onBrokerWork?.();
    } finally {
      job.busy = false;
    }
  }
  const run = () => {
    if (stopped) return;
    if (!healthBusy && now() >= healthAt) launch(checkHealth);
    for (const target of BROKER_PAPER_ACCOUNTS) {
      if (!jobs.has(target.accountId))
        jobs.set(target.accountId, { busy: false, nextAt: 0 });
      const job = jobs.get(target.accountId);
      if (!job.busy && now() >= job.nextAt) launch(() => checkAccount(target));
    }
  };
  return Object.assign(run, {
    busy: () => tasks.size > 0,
    stop: () => {
      stopped = true;
    },
    settled: () => Promise.all(tasks),
  });
}
