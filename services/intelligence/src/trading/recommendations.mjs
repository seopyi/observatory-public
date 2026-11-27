import { ensureHybridLedger } from './hybrid-ledger.mjs';
import { completedMinute, validRiskPlan } from './forward-fill.mjs';
import {
  FORWARD_VALIDATION_POLICY,
  calendarWindow,
  forwardAssignment,
  nextCalendarWindow,
  strategyConfigurationKey,
  tradingTimeZone,
  validationCohortKey,
} from './validation-policy.mjs';

const ACTIVE = new Set(['pending', 'held', 'approved_pending_revalidation']);
const VERDICTS = new Set(['approve', 'reject', 'hold']);
const routeConfigurationKey = (state, route) =>
  route.configurationKey ?? strategyConfigurationKey(state.config);

function ensureValidationCohort(state, ledger, instrument, now) {
  const configurationKey = strategyConfigurationKey(state.config);
  const key = validationCohortKey(configurationKey, instrument.market);
  if (!key) return null;
  ledger.validationCohorts ??= {};
  if (!ledger.validationCohorts[key]) {
    const marketTimeZone = tradingTimeZone(instrument.market);
    const observedWindow = /^\d{4}-\d{2}-\d{2}$/.test(
      instrument.sessionDate ?? '',
    )
      ? instrument.sessionDate.slice(0, 7)
      : calendarWindow(now, marketTimeZone);
    ledger.validationCohorts[key] = {
      key,
      policyVersion: FORWARD_VALIDATION_POLICY,
      configurationKey,
      market: instrument.market,
      marketTimeZone,
      startedAt: new Date(now).toISOString(),
      eligibleFromWindow: nextCalendarWindow(observedWindow),
    };
  }
  return ledger.validationCohorts[key];
}

const recommendationId = (state, instrument, route) =>
  [
    state.id,
    'recommendation',
    instrument.symbol,
    instrument.sessionDate ?? 'unknown-session',
    route.strategyId ?? 'no-strategy',
    route.policyVersion,
    routeConfigurationKey(state, route),
  ].join(':');

const signalKey = (state, instrument, route) =>
  [
    instrument.symbol,
    instrument.sessionDate ?? 'unknown-session',
    route.strategyId ?? 'no-strategy',
    route.policyVersion,
    routeConfigurationKey(state, route),
  ].join(':');

export function syncRecommendations(state, instruments, now = Date.now()) {
  const ledger = ensureHybridLedger(state);
  for (const instrument of instruments)
    ensureValidationCohort(state, ledger, instrument, now);
  const current = new Map(instruments.map((item) => [item.symbol, item]));

  for (const recommendation of ledger.recommendations) {
    if (!ACTIVE.has(recommendation.status)) continue;
    const instrument = current.get(recommendation.symbol);
    const route = instrument?.assessment?.decisionRoute;
    const expiresAt = Date.parse(recommendation.expiresAt ?? '');
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      recommendation.status = 'expired';
      recommendation.closedAt = new Date(now).toISOString();
      recommendation.closeReason = '추천 유효시간이 지났습니다.';
      continue;
    }
    if (
      !instrument ||
      route?.route !== 'REVIEW' ||
      !(Date.parse(route.expiresAt ?? '') > now) ||
      route.strategyId !== recommendation.strategyId ||
      route.policyVersion !== recommendation.policyVersion ||
      routeConfigurationKey(state, route) !==
        recommendation.evaluation?.configurationKey
    ) {
      recommendation.status = 'invalidated';
      recommendation.closedAt = new Date(now).toISOString();
      recommendation.closeReason =
        route?.hardBlocks?.[0] ?? '전략 또는 진입 조건이 변경됐습니다.';
      continue;
    }
    recommendation.lastEvaluatedAt = route.evaluatedAt;
    recommendation.latestScore = route.score;
    if (
      recommendation.status === 'approved_pending_revalidation' &&
      Number.isFinite(instrument.price) &&
      instrument.price > 0 &&
      Date.parse(instrument.at ?? '') <= now &&
      Date.parse(instrument.at ?? '') >
        Date.parse(recommendation.approvedMarketAt ?? '')
    ) {
      recommendation.status = 'approved_shadow';
      recommendation.revalidatedAt = new Date(now).toISOString();
      recommendation.revalidatedMarketAt = instrument.at;
      recommendation.revalidatedPrice = instrument.price;
      recommendation.closeReason =
        '새 시세에서 조건을 재확인했습니다. shadow 단계라 주문은 생성하지 않습니다.';
    }
  }

  const knownSignals = new Set(
    ledger.recommendations.map((item) => item.signalKey),
  );
  for (const instrument of instruments) {
    const route = instrument.assessment?.decisionRoute;
    if (route?.route !== 'REVIEW' || !(Date.parse(route.expiresAt ?? '') > now))
      continue;
    const key = signalKey(state, instrument, route);
    if (knownSignals.has(key)) continue;
    knownSignals.add(key);
    ledger.recommendations.unshift({
      id: recommendationId(state, instrument, route),
      signalKey: key,
      symbol: instrument.symbol,
      name: instrument.name,
      currency: instrument.currency,
      market: instrument.market,
      strategyId: route.strategyId,
      regimeCode: instrument.assessment?.regime?.code ?? 'UNKNOWN',
      scoreBucket:
        route.score >= 90
          ? '90-100'
          : route.score >= 80
            ? '80-89'
            : route.score >= 70
              ? '70-79'
              : '0-69',
      evaluation: forwardAssignment(
        now,
        route.policyVersion,
        routeConfigurationKey(state, route),
        instrument.market,
        instrument.sessionDate,
        ensureValidationCohort(state, ledger, instrument, now),
      ),
      setup: instrument.assessment.setup ?? '진입 조건 충족',
      status: 'pending',
      score: route.score,
      latestScore: route.score,
      scoreMeaning: route.scoreMeaning,
      createdAt: new Date(now).toISOString(),
      evaluatedAt: route.evaluatedAt,
      lastEvaluatedAt: route.evaluatedAt,
      expiresAt: route.expiresAt,
      marketAt: instrument.at,
      price: instrument.price,
      plan: route.plan,
      // The counterfactual enters at the next minute's open, as the automated
      // ledger does, not at the quote that produced the signal.
      outcome: validRiskPlan(route.plan)
        ? {
            status: 'awaiting_entry',
            intendedPlan: route.plan,
            plan: null,
            entryDeadline: route.expiresAt,
            maxHoldingDays: state.config?.maxHoldingDays ?? 10,
            benchmarkSymbol: instrument.benchmark ?? null,
            lastBarAt: null,
            maxFavorableR: 0,
            maxAdverseR: 0,
            observedBars: 0,
          }
        : null,
      reasons: route.reviewReasons,
      policyVersion: route.policyVersion,
      shadow: true,
    });
  }
  // Promotion is computed from this ledger, so a row that can count toward it
  // is never trimmed; only history outside the current forward policy is.
  const indispensable = ledger.recommendations.filter(
    (item) =>
      ACTIVE.has(item.status) ||
      ['open', 'awaiting_entry'].includes(item.outcome?.status) ||
      (item.evaluation?.policyVersion === FORWARD_VALIDATION_POLICY &&
        item.evaluation?.fullWindowEligible === true),
  );
  const retainedIds = new Set(indispensable.map((item) => item.id));
  const history = ledger.recommendations.filter(
    (item) => !retainedIds.has(item.id),
  );
  ledger.recommendations = [
    ...indispensable,
    ...history.slice(0, Math.max(0, 2_000 - indispensable.length)),
  ];
  ledger.actions = ledger.actions.slice(0, 5_000);
  ledger.updatedAt = new Date(now).toISOString();
  return state;
}

export function decideRecommendation(state, command, now = Date.now()) {
  if (!VERDICTS.has(command.verdict))
    throw new Error('승인·보류·거절 중 하나를 선택해 주세요.');
  const ledger = ensureHybridLedger(state);
  const recommendation = ledger.recommendations.find(
    (item) => item.id === command.recommendationId,
  );
  if (!recommendation) throw new Error('추천 기록을 찾을 수 없습니다.');
  if (!['pending', 'held'].includes(recommendation.status))
    throw new Error('이미 종료됐거나 처리된 추천입니다.');
  const expiresAt = Date.parse(recommendation.expiresAt ?? '');
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    recommendation.status = 'expired';
    recommendation.closedAt = new Date(now).toISOString();
    recommendation.closeReason =
      '추천 유효시간이 지나 선택을 적용하지 않았습니다.';
    return recommendation;
  }
  if (command.verdict === 'approve') {
    const instrument = (state.instruments ?? []).find(
      (item) => item.symbol === recommendation.symbol,
    );
    const route = instrument?.assessment?.decisionRoute;
    if (
      route?.route !== 'REVIEW' ||
      !(Date.parse(route.expiresAt ?? '') > now) ||
      route.strategyId !== recommendation.strategyId ||
      route.policyVersion !== recommendation.policyVersion ||
      routeConfigurationKey(state, route) !==
        recommendation.evaluation?.configurationKey
    )
      throw new Error('전략 또는 진입 조건이 변경돼 승인할 수 없습니다.');
    const marketAt = Date.parse(instrument.at ?? '');
    if (
      !Number.isFinite(marketAt) ||
      marketAt > now ||
      now - marketAt > 5 * 60_000
    )
      throw new Error('추천을 승인할 최신 시세가 없습니다.');
    const latestMinute = instrument?.intraday?.oneMinute?.at(-1);
    const minuteAt = Date.parse(latestMinute?.at ?? '');
    if (
      !Number.isFinite(minuteAt) ||
      now - minuteAt > 5 * 60_000 ||
      !completedMinute(latestMinute, now)
    )
      throw new Error('5분 이내의 완성된 1분봉이 없어 승인할 수 없습니다.');
  }

  const at = new Date(now).toISOString();
  recommendation.status =
    command.verdict === 'approve'
      ? 'approved_pending_revalidation'
      : command.verdict === 'reject'
        ? 'rejected'
        : 'held';
  recommendation.decidedAt = at;
  recommendation.userVerdict = command.verdict;
  recommendation.note = command.note ?? null;
  if (command.verdict === 'approve') {
    recommendation.approvedMarketAt = state.instruments.find(
      (item) => item.symbol === recommendation.symbol,
    ).at;
    recommendation.closeReason =
      '승인 의도를 기록했습니다. 다음 새 시세에서 조건을 다시 확인합니다.';
  } else if (command.verdict === 'reject') {
    recommendation.closedAt = at;
    recommendation.closeReason = '사용자가 추천을 거절했습니다.';
  } else {
    recommendation.closeReason = '사용자가 추천을 보류했습니다.';
  }
  ledger.actions.unshift({
    id: command.requestId,
    recommendationId: recommendation.id,
    verdict: command.verdict,
    note: command.note ?? null,
    at,
    shadow: true,
  });
  ledger.updatedAt = at;
  return recommendation;
}
