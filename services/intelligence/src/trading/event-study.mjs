import {
  EVENT_INTELLIGENCE_POLICY,
  eventFingerprint,
  eventEntryAllowedNow,
} from './event-intelligence.mjs';
import { validRiskPlan } from './forward-fill.mjs';
import { updateShadowOutcomeRows, netR } from './recommendation-outcomes.mjs';
import {
  strategyConfigurationKey,
  calendarWindow,
  nextCalendarWindow,
  tradingTimeZone,
} from './validation-policy.mjs';
import {
  NEWS_EVIDENCE_POLICY,
  newsResearchEntryAllowedNow,
} from './news-evidence.mjs';

export const EVENT_STUDY_POLICY = Object.freeze({
  version: 'event-paired-forward-v2',
  minimumPairs: 200,
  minimumCompletedMonths: 2,
  minimumIndependentDays: 30,
  clusteredT: 3,
  requirePositiveDoubleCost: true,
  automaticPromotion: false,
});
const active = (row) =>
  ['awaiting_entry', 'open'].includes(row.outcome?.status);
const measured = (row) =>
  row.outcome?.status === 'closed' &&
  ['complete', 'verified'].includes(row.outcome?.coverage?.status) &&
  Number.isFinite(row.outcome.r);
const policyKey = (config) =>
  eventFingerprint([
    EVENT_STUDY_POLICY,
    EVENT_INTELLIGENCE_POLICY,
    NEWS_EVIDENCE_POLICY,
    strategyConfigurationKey(config),
  ]).slice(0, 24);

/** Pair identical technical signals. Only the event entry filter differs. Both
 * arms revalidate at receipt of the next completed minute, incur identical
 * costs, retain missing coverage, and can never write an order or promotion. */
export function syncEventStudy(state, instruments, now = Date.now()) {
  const key = policyKey(state.config);
  const study = (state.eventStudy ??= {
    policyVersion: EVENT_STUDY_POLICY.version,
    startedAt: new Date(now).toISOString(),
    pairs: [],
  });
  study.cohorts ??= {};
  for (const pair of study.pairs) {
    updateShadowOutcomeRows(
      [pair.baseline, pair.events, ...Object.values(pair.newsModels ?? {})],
      instruments,
      now,
      state.benchmarks ?? [],
      key,
      () => {},
      (row, instrument) =>
        instrument.assessment?.eligible === true &&
        instrument.assessment.strategyId === row.strategyId &&
        instrument.entryUniverseAllowed !== false &&
        instrument.tradable === true &&
        instrument.synthetic === false &&
        row.configurationKey === key &&
        !state.accounts?.[instrument.currency]?.blocked &&
        validRiskPlan(instrument.assessment?.decisionRoute?.plan) &&
        instrument.assessment.decisionRoute.plan.maxQuantity > 0 &&
        ['clear', 'caution'].includes(instrument.eventRisk?.status) &&
        (row.arm === 'baseline' ||
          (row.arm === 'news-model'
            ? newsResearchEntryAllowedNow(instrument, now, row.profileId)
            : eventEntryAllowedNow(instrument, now, 'researchEntryAllowed'))),
    );
    // If the technical arm entered but newly received event information stopped
    // its paired entry, that is a cash decision, not a discarded observation.
    if (
      pair.events.outcome?.status === 'unfilled' &&
      pair.events.outcome.exitKind === 'signal_lapsed' &&
      ['open', 'closed'].includes(pair.baseline.outcome?.status)
    ) {
      pair.events.outcome.status = 'skipped';
      pair.events.outcome.reason =
        '다음 관측 시세에서 뉴스·발표 조건으로 진입 보류';
    }
    for (const row of Object.values(pair.newsModels ?? {}))
      if (
        row.outcome?.status === 'unfilled' &&
        row.outcome.exitKind === 'signal_lapsed' &&
        ['open', 'closed'].includes(pair.baseline.outcome?.status)
      ) {
        row.outcome.status = 'skipped';
        row.outcome.reason =
          '다음 완료 분봉에서 필수 뉴스 근거·후보 가중치 조건으로 진입 보류';
      }
  }
  for (const instrument of instruments) {
    const assessment = instrument.assessment;
    const plan = assessment?.decisionRoute?.plan;
    if (
      !instrument.eventIntelligence ||
      !assessment?.eligible ||
      instrument.state !== 'ready' ||
      instrument.synthetic !== false ||
      instrument.entryUniverseAllowed === false ||
      !['clear', 'caution'].includes(instrument.eventRisk?.status) ||
      !validRiskPlan(plan) ||
      !(plan.maxQuantity > 0) ||
      state.accounts?.[instrument.currency]?.blocked
    )
      continue;
    const id = [
      key,
      instrument.symbol,
      instrument.sessionDate,
      assessment.strategyId,
    ].join(':');
    if (study.pairs.some((pair) => pair.id === id)) continue;
    const cohortKey = `${key}:${instrument.market}`;
    const window = calendarWindow(now, tradingTimeZone(instrument.market));
    study.cohorts[cohortKey] ??= {
      startedAt: new Date(now).toISOString(),
      eligibleFromWindow: nextCalendarWindow(window),
    };
    const create = (arm, allowed) => ({
      id: `${id}:${arm}`,
      arm,
      symbol: instrument.symbol,
      strategyId: assessment.strategyId,
      configurationKey: key,
      policyVersion: EVENT_STUDY_POLICY.version,
      currency: instrument.currency,
      createdAt: new Date(now).toISOString(),
      marketAt: instrument.at,
      status: allowed ? 'pending' : 'skipped',
      outcome: allowed
        ? {
            status: 'awaiting_entry',
            intendedPlan: structuredClone(plan),
            plan: null,
            entryDeadline: new Date(now + 5 * 60_000).toISOString(),
            maxHoldingDays: state.config.maxHoldingDays,
            benchmarkSymbol: instrument.benchmark,
            lastBarAt: null,
            maxFavorableR: 0,
            maxAdverseR: 0,
            observedBars: 0,
          }
        : {
            status: 'skipped',
            reason: instrument.eventIntelligence.reasons.join(' · '),
          },
    });
    study.pairs.push({
      id,
      configurationKey: key,
      symbol: instrument.symbol,
      market: instrument.market,
      sessionDate: instrument.sessionDate,
      window,
      eligibleFromWindow: study.cohorts[cohortKey].eligibleFromWindow,
      createdAt: new Date(now).toISOString(),
      intelligence: structuredClone(instrument.eventIntelligence),
      baseline: create('baseline', true),
      events: create(
        'events',
        eventEntryAllowedNow(instrument, now, 'researchEntryAllowed'),
      ),
      newsModels: Object.fromEntries(
        NEWS_EVIDENCE_POLICY.profiles.map((profile) => {
          const row = create(
            'news-model',
            newsResearchEntryAllowedNow(instrument, now, profile.id),
          );
          row.id = `${id}:news-model:${profile.id}`;
          row.profileId = profile.id;
          row.weights = structuredClone(profile.weights);
          if (row.outcome.status === 'skipped')
            row.outcome.reason =
              instrument.eventIntelligence.newsEvidence?.models
                .find((model) => model.id === profile.id)
                ?.reasons.join(' · ') ?? '뉴스 근거 평가 없음';
          return [profile.id, row];
        }),
      ),
    });
  }
  study.updatedAt = new Date(now).toISOString();
  return study;
}

function sum(rows, key) {
  return rows.reduce(
    (total, row) =>
      total +
      (key === 'doubleCostR'
        ? (netR(row.outcome.plan, row.outcome.exitMarketPrice, 2) ?? 0)
        : (row.outcome?.[key] ?? 0)),
    0,
  );
}
function drawdown(rows) {
  let total = 0,
    peak = 0,
    max = 0;
  for (const row of [...rows].sort(
    (a, b) => Date.parse(a.outcome.closedAt) - Date.parse(b.outcome.closedAt),
  )) {
    total += row.outcome.r;
    peak = Math.max(peak, total);
    max = Math.max(max, peak - total);
  }
  return max;
}
function clusteredDifference(
  pairs,
  clusterKey = (pair) => pair.baseline.outcome.filledAt.slice(0, 10),
) {
  if (!pairs.length)
    return { average: null, lowerT3: null, independentDays: 0 };
  const average =
    pairs.reduce((total, pair) => total + pair.differenceR, 0) / pairs.length;
  const groups = new Map();
  for (const pair of pairs) {
    // Both markets share global news; cluster on UTC entry day, not on ticker.
    const day = clusterKey(pair);
    groups.set(day, (groups.get(day) ?? 0) + pair.differenceR - average);
  }
  const n = groups.size;
  if (n < 2) return { average, lowerT3: null, independentDays: n };
  const error =
    Math.sqrt(
      (n / (n - 1)) *
        [...groups.values()].reduce((total, value) => total + value ** 2, 0),
    ) / pairs.length;
  return {
    average,
    lowerT3: average - EVENT_STUDY_POLICY.clusteredT * error,
    independentDays: n,
  };
}

function newsModelStudyView(current, now) {
  return {
    policyVersion: NEWS_EVIDENCE_POLICY.version,
    scoreMeaning: '초기 후보 가중치 · 수익확률 아님',
    automaticPromotion: false,
    models: NEWS_EVIDENCE_POLICY.profiles.map((profile) => {
      const candidates = current.filter(
        (pair) => pair.newsModels?.[profile.id],
      );
      const paired = candidates
        .filter(
          (pair) =>
            measured(pair.baseline) &&
            (measured(pair.newsModels[profile.id]) ||
              pair.newsModels[profile.id].outcome?.status === 'skipped'),
        )
        .map((pair) => ({
          ...pair,
          events: pair.newsModels[profile.id],
          differenceR:
            (pair.newsModels[profile.id].outcome?.r ?? 0) -
            pair.baseline.outcome.r,
        }));
      const completedWindow = (pair) =>
        pair.eligibleFromWindow &&
        pair.window >= pair.eligibleFromWindow &&
        pair.window < calendarWindow(now, tradingTimeZone(pair.market));
      const completed = paired.filter(
        (pair) =>
          pair.intelligence.newsEvidence?.informative && completedWindow(pair),
      );
      const comparison = clusteredDifference(completed);
      const eventComparison = clusteredDifference(completed, (pair) =>
        [
          pair.symbol,
          ...(pair.intelligence.events ?? [])
            .filter((event) => event.trust !== 'unverified')
            .map((event) => event.eventKey ?? event.id)
            .sort(),
        ].join(':'),
      );
      const baseline = paired.map((pair) => pair.baseline);
      const rows = paired
        .filter((pair) => measured(pair.events))
        .map((pair) => pair.events);
      const completedRows = completed
        .filter((pair) => measured(pair.events))
        .map((pair) => pair.events);
      const doubleCostDifference =
        sum(completedRows, 'doubleCostR') -
        sum(
          completed.map((pair) => pair.baseline),
          'doubleCostR',
        );
      const months = [...new Set(completed.map((pair) => pair.window))];
      const reasons = [];
      if (completed.length < EVENT_STUDY_POLICY.minimumPairs)
        reasons.push('완료된 월의 확인된 사건 비교 200쌍 필요');
      if (
        months.length < EVENT_STUDY_POLICY.minimumCompletedMonths ||
        months.some(
          (month) =>
            completed
              .filter((pair) => pair.window === month)
              .reduce((total, pair) => total + pair.differenceR, 0) <= 0,
        )
      )
        reasons.push('완료된 두 달 이상에서 각각 기존 조건 대비 개선 필요');
      if (
        comparison.independentDays <
          EVENT_STUDY_POLICY.minimumIndependentDays ||
        !(comparison.lowerT3 > 0) ||
        eventComparison.independentDays <
          EVENT_STUDY_POLICY.minimumIndependentDays ||
        !(eventComparison.lowerT3 > 0)
      )
        reasons.push(
          '진입일·사건 집합 각각 30개 및 같은 날·같은 사건을 각각 묶은 t=3 개선 하한 양수 필요',
        );
      if (!(doubleCostDifference > 0 && sum(completedRows, 'doubleCostR') > 0))
        reasons.push(
          '비용 2배에서도 후보 손익과 기존 조건 대비 개선이 양수여야 함',
        );
      if (
        candidates
          .filter(
            (pair) =>
              pair.intelligence.newsEvidence?.informative &&
              completedWindow(pair),
          )
          .some(
            (pair) =>
              active(pair.baseline) ||
              active(pair.newsModels[profile.id]) ||
              (pair.baseline.outcome?.status === 'closed' &&
                !measured(pair.baseline)) ||
              (measured(pair.baseline) &&
                !measured(pair.newsModels[profile.id]) &&
                pair.newsModels[profile.id].outcome?.status !== 'skipped'),
          )
      )
        reasons.push('완료된 월의 열린 거래·관측 공백이 남아 있음');
      return {
        ...profile,
        totalPairs: candidates.length,
        measuredPairs: paired.length,
        informativePairs: paired.filter(
          (pair) => pair.intelligence.newsEvidence?.informative,
        ).length,
        completedInformativePairs: completed.length,
        pendingPairs: candidates.filter(
          (pair) =>
            active(pair.baseline) || active(pair.newsModels[profile.id]),
        ).length,
        unmeasuredPairs: candidates.filter(
          (pair) =>
            pair.baseline.outcome?.status === 'closed' &&
            (!measured(pair.baseline) ||
              (!measured(pair.newsModels[profile.id]) &&
                pair.newsModels[profile.id].outcome?.status !== 'skipped')),
        ).length,
        skippedEntries: candidates.filter(
          (pair) => pair.newsModels[profile.id].outcome?.status === 'skipped',
        ).length,
        trades: rows.length,
        cumulativeR: sum(rows, 'r'),
        doubleCostR: sum(rows, 'doubleCostR'),
        maxDrawdownR: drawdown(rows),
        averageDifferenceR: paired.length
          ? (sum(rows, 'r') - sum(baseline, 'r')) / paired.length
          : null,
        completedDifference: comparison,
        completedEventDifference: {
          average: eventComparison.average,
          lowerT3: eventComparison.lowerT3,
          independentEvents: eventComparison.independentDays,
        },
        verdict: reasons.length
          ? 'insufficient_evidence'
          : 'eligible_for_review',
        reasons,
      };
    }),
  };
}

export function eventStudyView(state, now = Date.now()) {
  const study = state.eventStudy;
  const key = policyKey(state.config);
  const current = (study?.pairs ?? []).filter(
    (pair) => pair.configurationKey === key,
  );
  const pairs = current
    .filter(
      (pair) =>
        measured(pair.baseline) &&
        (measured(pair.events) || pair.events.outcome?.status === 'skipped'),
    )
    .map((pair) => ({
      ...pair,
      differenceR: (pair.events.outcome?.r ?? 0) - pair.baseline.outcome.r,
    }));
  const baseline = pairs.map((pair) => pair.baseline);
  const events = pairs
    .filter((pair) => measured(pair.events))
    .map((pair) => pair.events);
  const difference = clusteredDifference(pairs);
  const completed = pairs.filter(
    (pair) =>
      pair.eligibleFromWindow &&
      pair.window >= pair.eligibleFromWindow &&
      pair.window < calendarWindow(now, tradingTimeZone(pair.market)),
  );
  const months = [...new Set(completed.map((pair) => pair.window))];
  const monthResults = months.map((window) => ({
    window,
    differenceR: completed
      .filter((pair) => pair.window === window)
      .reduce((total, pair) => total + pair.differenceR, 0),
  }));
  const reasons = [];
  if (completed.length < EVENT_STUDY_POLICY.minimumPairs)
    reasons.push('완료된 월의 측정 가능 비교 200쌍 필요');
  if (
    months.length < EVENT_STUDY_POLICY.minimumCompletedMonths ||
    monthResults.some((row) => row.differenceR <= 0)
  )
    reasons.push('완료된 두 달 이상에서 각각 개선 필요');
  if (!(clusteredDifference(completed).lowerT3 > 0))
    reasons.push(
      '완료된 월에서 같은 날 신호를 묶은 개선폭 t=3 하한이 0보다 커야 함',
    );
  if (
    clusteredDifference(completed).independentDays <
    EVENT_STUDY_POLICY.minimumIndependentDays
  )
    reasons.push('완료된 월의 독립 진입일 30일 이상 필요');
  const doubleCostDifference =
    sum(events, 'doubleCostR') - sum(baseline, 'doubleCostR');
  const completedEvents = completed
    .filter((pair) => measured(pair.events))
    .map((pair) => pair.events);
  if (
    !(
      sum(completedEvents, 'doubleCostR') -
        sum(
          completed.map((pair) => pair.baseline),
          'doubleCostR',
        ) >
        0 && sum(completedEvents, 'doubleCostR') > 0
    )
  )
    reasons.push(
      '완료된 월에서 비용 2배 손익과 기존 전략 대비 개선이 모두 양수여야 함',
    );
  if (
    current
      .filter(
        (pair) =>
          pair.eligibleFromWindow &&
          pair.window >= pair.eligibleFromWindow &&
          pair.window < calendarWindow(now, tradingTimeZone(pair.market)),
      )
      .some(
        (pair) =>
          active(pair.baseline) ||
          active(pair.events) ||
          (pair.baseline.outcome?.status === 'closed' &&
            !measured(pair.baseline)) ||
          (pair.events.outcome?.status === 'closed' &&
            !measured(pair.events)) ||
          (measured(pair.baseline) &&
            !measured(pair.events) &&
            pair.events.outcome?.status !== 'skipped'),
      )
  )
    reasons.push(
      '완료된 월의 열린 거래 또는 관측 공백이 있는 결과를 완료 근거로 사용할 수 없음',
    );
  return {
    policyVersion: EVENT_STUDY_POLICY.version,
    configurationKey: key,
    mode: 'shadow',
    newsModels: newsModelStudyView(current, now),
    startedAt: study?.startedAt ?? null,
    updatedAt: study?.updatedAt ?? null,
    totalPairs: current.length,
    measuredPairs: pairs.length,
    pendingPairs: current.filter(
      (pair) => active(pair.baseline) || active(pair.events),
    ).length,
    unmeasuredPairs: current.filter(
      (pair) =>
        pair.baseline.outcome?.status === 'closed' &&
        (!measured(pair.baseline) ||
          (!measured(pair.events) &&
            pair.events.outcome?.status !== 'skipped')),
    ).length,
    skippedEntries: current.filter(
      (pair) => pair.events.outcome?.status === 'skipped',
    ).length,
    baseline: {
      trades: baseline.length,
      cumulativeR: sum(baseline, 'r'),
      doubleCostR: sum(baseline, 'doubleCostR'),
      maxDrawdownR: drawdown(baseline),
    },
    events: {
      trades: events.length,
      cumulativeR: sum(events, 'r'),
      doubleCostR: sum(events, 'doubleCostR'),
      maxDrawdownR: drawdown(events),
    },
    difference,
    doubleCostDifference,
    monthResults,
    verdict: !reasons.length ? 'eligible_for_review' : 'insufficient_evidence',
    reasons,
    automaticPromotion: false,
    recent: current
      .slice(-12)
      .reverse()
      .map((pair) => ({
        id: pair.id,
        symbol: pair.symbol,
        createdAt: pair.createdAt,
        eventStatus: pair.intelligence.status,
        reasons: pair.intelligence.reasons,
        baselineStatus: pair.baseline.outcome?.status,
        eventsStatus: pair.events.outcome?.status,
        baselineR: pair.baseline.outcome?.r ?? null,
        eventsR: pair.events.outcome?.r ?? null,
      })),
  };
}
