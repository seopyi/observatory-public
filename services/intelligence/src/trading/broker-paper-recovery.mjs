import {
  killSwitchReleaseBlockers,
  releaseKillSwitch,
  brokerAccountReadiness,
} from './broker-paper.mjs';
import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
import {
  recoverablePaperTransportStop,
  resolvedPaperOrderStop,
} from './broker-paper-stop-policy.mjs';

export const PAPER_RECOVERY_POLICY = 'paper-account-isolation-v6';
const time = (value) => Date.parse(value ?? '');
const fresh = (value, now) =>
  Number.isFinite(time(value)) &&
  time(value) <= now &&
  now - time(value) <= 120_000;

// Only the active paper experiment can recover transport/reconciliation stops.
// Loss/operator stops and still-ambiguous orders always require intervention.
export function recoverBrokerPaperExperiment(book, now = Date.now()) {
  if (
    !book.intraday?.enabled ||
    book.environment !== 'paper' ||
    book.liveExecution !== false
  )
    return [];
  const recovery = (book.intraday.recovery ??= {
    policyVersion: PAPER_RECOVERY_POLICY,
    samples: {},
  });
  recovery.policyVersion = PAPER_RECOVERY_POLICY;
  const readiness = book.readiness;
  const ready =
    readiness?.configurationValid === true &&
    readiness.credentialsConfigured === true &&
    readiness.brokerConnected === true &&
    readiness.approvedMarketData === true &&
    readiness.accountReadReady === true &&
    readiness.paperSubmissionEnabled === true &&
    fresh(readiness.checkedAt, now);
  const released = [];
  const stops = [
    book.killSwitches?.system,
    ...Object.values(book.killSwitches?.accounts ?? {}),
  ];
  for (const stop of stops) {
    if (!stop?.active || stop.actor !== 'system') continue;
    const transport = recoverablePaperTransportStop(stop);
    const reconciliation =
      stop.scope === 'account' && /^계좌 대사 불일치 \d+건$/.test(stop.reason);
    const resolvedOrder = resolvedPaperOrderStop(book, stop, now);
    if (!transport && !reconciliation && !resolvedOrder) continue;
    const key = stop.scope === 'system' ? 'system' : stop.id;
    const command = {
      scope: stop.scope,
      id: stop.id,
      actor: 'paper-experiment-recovery',
      reason: `${PAPER_RECOVERY_POLICY}: ${resolvedOrder ? '중지 원인 주문의 공식 전량 체결 확인. ' : ''}30초 이상 간격의 정상 관측·대사 3회 확인. 미확정 주문·손실·수동 중지 유지.`,
    };
    const accountIds =
      stop.scope === 'account'
        ? [stop.id]
        : Object.keys(book.observations ?? {}).filter(
            (id) =>
              !(
                book.readiness.accounts &&
                book.killSwitches.accounts[id]?.active &&
                (!brokerAccountReadiness(book, id).accountReadReady ||
                  !brokerReconciliationAllowsTrading(book, id))
              ),
          );
    const observationsReady =
      accountIds.length > 0 &&
      accountIds.every(
        (id) =>
          fresh(book.observations?.[id]?.observedAt, now) &&
          brokerAccountReadiness(book, id).accountReadReady &&
          brokerAccountReadiness(book, id).approvedMarketData &&
          Boolean(book.accountBaselines?.[id]) &&
          !book.orders.some(
            (o) =>
              o.accountId === id &&
              ['unknown', 'submitting', 'cancel_pending'].includes(o.state),
          ) &&
          (stop.scope !== 'account' ||
            brokerReconciliationAllowsTrading(book, id)),
      );
    const healthy =
      ready &&
      observationsReady &&
      killSwitchReleaseBlockers(book, command, now).length === 0;
    let sample = recovery.samples[key];
    if (!sample || sample.engagedAt !== stop.engagedAt)
      sample = recovery.samples[key] = {
        engagedAt: stop.engagedAt,
        count: 0,
        lastAt: null,
        evidence: null,
      };
    const evidence = JSON.stringify(
      accountIds.map((id) => [
        brokerAccountReadiness(book, id).checkedAt,
        book.observations?.[id]?.observedAt,
      ]),
    );
    if (!healthy) {
      if (sample.count)
        Object.assign(sample, { count: 0, lastAt: null, evidence: null });
      continue;
    }
    if (
      sample.evidence === evidence ||
      (sample.lastAt && now - time(sample.lastAt) < 30_000)
    )
      continue;
    if (sample.lastAt && now - time(sample.lastAt) > 180_000) sample.count = 0;
    Object.assign(sample, {
      count: sample.count + 1,
      lastAt: new Date(now).toISOString(),
      evidence,
    });
    if (sample.count < 3) continue;
    releaseKillSwitch(book, command, now);
    recovery.lastRecoveredAt = new Date(now).toISOString();
    released.push(key);
  }
  return released;
}
