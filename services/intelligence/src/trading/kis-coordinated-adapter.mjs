import { withDeadline } from '../lib/deadline.mjs';
import { createKisPaperAdapter } from './kis-paper-adapter.mjs';
import { createKisRequestScheduler } from './kis-request-scheduler.mjs';

// Use this factory in the API and one-off commands alike: their shared DB
// account lock covers token issuance, quotes, reconciliation and order POSTs.
export function createCoordinatedKisPaperAdapter(options = {}) {
  if (!options.pool)
    throw new Error('KIS 계좌 호출 제어에 DB 연결이 필요합니다.');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const scheduler = createKisRequestScheduler({
    account: options.account,
    pool: options.pool,
  });
  const timeoutMs = options.timeoutMs ?? 12_000;
  let quotaFailureStreak = 0;
  const quotaWaitApplied = new WeakSet();
  const adapter = createKisPaperAdapter({
    ...options,
    // Identify this exact response only after its shared cooldown completes.
    // The read retry can rejoin its priority queue without another local wait.
    quotaWaitApplied: (response) => quotaWaitApplied.has(response),
    scheduleRequest: (operation, context = {}) =>
      scheduler.run(async () => {
        const response = await operation();
        const body = await response
          .clone()
          .json()
          .catch(() => null);
        const code = body?.msg_cd;
        if (['EGW00201', 'EGW00215'].includes(code)) {
          quotaFailureStreak += 1;
          await scheduler.cooldown(
            Math.min(30_000, 3_000 * 2 ** Math.min(quotaFailureStreak - 1, 4)),
            code,
            context.signal,
          );
          quotaWaitApplied.add(response);
        } else quotaFailureStreak = 0;
        return response;
      }, context),
    fetchImpl: (url, init) =>
      withDeadline(
        async (signal) => {
          const response = await fetchImpl(url, { ...init, signal });
          const bytes = await response.arrayBuffer();
          signal.throwIfAborted();
          // Fully read the response under the deadline and account lock. A
          // server sending headers then hanging cannot jam the request queue.
          return new Response(bytes, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        },
        { timeoutMs, signal: init.signal, message: 'KIS 응답 수신 시간 초과' },
      ),
  });
  return Object.freeze({
    ...adapter,
    requestBudget: () => ({
      ...scheduler.status(),
      quotaRetryPolicy: 'single-shared-cooldown-v1',
    }),
  });
}
