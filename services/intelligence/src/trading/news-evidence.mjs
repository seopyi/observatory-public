export const NEWS_EVIDENCE_POLICY = Object.freeze({
  version: 'news-evidence-v1',
  freshnessHalfLifeHours: 24,
  maximumAgeHours: 168,
  surpriseScalePct: 20,
  contractScalePct: 10,
  volumeScale: 2,
  maximumExtensionAtr: 2,
  minimumResearchScore: 65,
  // Pre-registered experimental candidates, not calibrated probabilities.
  profiles: Object.freeze([
    Object.freeze({
      id: 'source-first',
      label: '출처 중심',
      weights: Object.freeze({
        trust: 0.5,
        materiality: 0.25,
        freshness: 0.15,
        reaction: 0.1,
      }),
    }),
    Object.freeze({
      id: 'materiality-first',
      label: '중요도 중심',
      weights: Object.freeze({
        trust: 0.25,
        materiality: 0.45,
        freshness: 0.15,
        reaction: 0.15,
      }),
    }),
    Object.freeze({
      id: 'reaction-first',
      label: '가격 반응 중심',
      weights: Object.freeze({
        trust: 0.3,
        materiality: 0.2,
        freshness: 0.1,
        reaction: 0.4,
      }),
    }),
  ]),
});

const clamp = (value) => Math.max(0, Math.min(1, value));
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const at = (value) => Date.parse(value ?? '');

export function scoreEventEvidence(event, now = Date.now()) {
  const policy = NEWS_EVIDENCE_POLICY;
  const trust =
    event.trust === 'official' ? 1 : event.trust === 'publisher' ? 0.6 : 0;
  const published = at(event.firstPublishedAt ?? event.publishedAt);
  const firstKnown = at(event.firstObservedAt ?? event.firstSeenAt);
  const effective = at(event.effectiveAt);
  const ageHours =
    event.publishedTimeKnown &&
    Number.isFinite(published) &&
    published <= now &&
    Number.isFinite(firstKnown) &&
    firstKnown <= now &&
    Number.isFinite(effective) &&
    effective <= now
      ? (now - Math.min(published, firstKnown)) / 3_600_000
      : null;
  const freshness =
    ageHours !== null && ageHours <= policy.maximumAgeHours
      ? 2 ** (-ageHours / policy.freshnessHalfLifeHours)
      : null;
  const comparisons = (event.comparisons ?? []).filter(
    (value) => value.status === 'comparable' && finite(value.surprisePct),
  );
  const negative =
    comparisons.some((value) => value.surprisePct < 0) ||
    (event.comparisons ?? []).some(
      (value) => finite(value.revisionPct) && value.revisionPct < 0,
    ) ||
    (finite(event.materiality?.dilutionPct?.value) &&
      event.materiality.dilutionPct.value > 0) ||
    ['distress', 'contractCancel'].includes(event.category);
  let materiality = null;
  let direction = negative ? 'negative' : 'unknown';
  if (
    event.trust === 'official' &&
    event.category === 'earnings' &&
    comparisons.length >= 2
  ) {
    materiality = clamp(
      comparisons.reduce((sum, value) => sum + Math.abs(value.surprisePct), 0) /
        comparisons.length /
        policy.surpriseScalePct,
    );
    if (
      !negative &&
      comparisons.some(
        (value) =>
          ['eps', 'operating_income'].includes(value.metric) &&
          value.surprisePct > 0,
      )
    )
      direction = 'positive';
  } else if (
    event.trust === 'official' &&
    event.category === 'contract' &&
    finite(event.materiality?.contractRevenuePct?.value)
  ) {
    materiality = clamp(
      event.materiality.contractRevenuePct.value / policy.contractScalePct,
    );
    if (!negative && materiality > 0) direction = 'positive';
  } else if (finite(event.materiality?.dilutionPct?.value)) {
    materiality = clamp(
      event.materiality.dilutionPct.value / policy.contractScalePct,
    );
  }
  const observed = event.reaction?.status === 'observed';
  const extension = event.reaction?.extensionAtr;
  const extended = finite(extension) && extension > policy.maximumExtensionAtr;
  const reaction =
    observed &&
    finite(event.reaction.priceChangePct) &&
    finite(event.reaction.volumeRatio) &&
    finite(extension)
      ? event.reaction.priceChangePct > 0 && !extended
        ? clamp(event.reaction.volumeRatio / policy.volumeScale)
        : 0
      : null;
  const reasons = [];
  if (trust === 0) reasons.push('미확인 출처는 매수 근거에서 제외');
  if (materiality === null)
    reasons.push('비교 가능한 사전 예상치 또는 규모 수치 없음');
  if (freshness === null) reasons.push('발표 시각 미확인 또는 유효기간 초과');
  if (reaction === null) reasons.push('발표 이후 가격·거래량·ATR 확인 필요');
  if (extended) reasons.push('2 ATR 초과 확장 · 추격 진입 제외');
  if (negative) reasons.push('실적 하회·전망 하향·희석 등 부정적 근거');
  const complete =
    trust > 0 &&
    materiality !== null &&
    freshness !== null &&
    reaction !== null;
  const components = { trust, materiality, freshness, reaction };
  const scores = policy.profiles.map((profile) => ({
    id: profile.id,
    score:
      trust === 0
        ? 0
        : complete
          ? Math.round(
              100 *
                Object.entries(profile.weights).reduce(
                  (sum, [key, weight]) => sum + components[key] * weight,
                  0,
                ),
            )
          : null,
  }));
  return {
    policyVersion: policy.version,
    components,
    direction,
    ageHours,
    complete,
    extended,
    reasons,
    scores,
    duplicateBoost: 0,
    scoreMeaning: '가중치 후보의 근거 우선순위 · 수익확률 아님',
    // Publication + first receipt ordering is checked by compareFacts; this
    // clock gate also prevents an immediate chase on a newly received result.
    positiveEligible:
      complete &&
      event.trust === 'official' &&
      direction === 'positive' &&
      !extended &&
      reaction > 0 &&
      event.reaction.volumeRatio >= 1 &&
      now - effective >= 30 * 60_000,
  };
}

export function assessNewsEvidence(
  events,
  { now = Date.now(), researchEntryAllowed = false } = {},
) {
  const assessed = events.map((event) => ({
    event,
    evidence: scoreEventEvidence(event, now),
  }));
  const relevant = assessed.filter(({ event }) => event.trust !== 'unverified');
  const models = NEWS_EVIDENCE_POLICY.profiles.map((profile) => {
    const candidates = relevant.filter(
      ({ evidence }) =>
        evidence.positiveEligible &&
        evidence.scores.find((score) => score.id === profile.id)?.score >=
          NEWS_EVIDENCE_POLICY.minimumResearchScore,
    );
    // Evidence can't average away a negative, incomplete or unverified event.
    const allowed =
      researchEntryAllowed &&
      (!relevant.length || candidates.length === relevant.length);
    const selected = candidates.sort(
      (a, b) =>
        b.evidence.scores.find((score) => score.id === profile.id).score -
        a.evidence.scores.find((score) => score.id === profile.id).score,
    )[0];
    return {
      ...profile,
      researchEntryAllowed: allowed,
      score:
        selected?.evidence.scores.find((score) => score.id === profile.id)
          ?.score ?? null,
      selectedEventId: selected?.event.id ?? null,
      reasons: !researchEntryAllowed
        ? ['기존 공시·발표·위험 조건에서 진입 보류']
        : !relevant.length
          ? ['확인된 관련 사건 없음 · 기존 전략 유지']
          : allowed
            ? ['확정 수치·발표 후 반응과 후보 기준 충족']
            : ['후보 점수 또는 필수 근거 부족 · 모의 비교에서 진입 보류'],
    };
  });
  return {
    policyVersion: NEWS_EVIDENCE_POLICY.version,
    assessedAt: new Date(now).toISOString(),
    mode: 'shadow',
    automaticPromotion: false,
    scoreMeaning: '초기 후보 가중치 · 수익확률 아님 · 주문 비중 증가에 미사용',
    eventCount: events.length,
    verifiedEvents: relevant.length,
    ignoredRumors: events.length - relevant.length,
    informative: relevant.some(({ evidence }) => evidence.complete),
    models,
    events: assessed.map(({ event, evidence }) => ({
      id: event.id,
      ...evidence,
    })),
  };
}

export function newsResearchEntryAllowedNow(instrument, now, profileId) {
  const intelligence = instrument?.eventIntelligence;
  const assessedAt = at(intelligence?.newsEvidence?.assessedAt);
  const eventAssessedAt = at(intelligence?.assessedAt);
  return (
    intelligence?.researchEntryAllowed === true &&
    Number.isFinite(eventAssessedAt) &&
    eventAssessedAt <= now &&
    now - eventAssessedAt <= 120_000 &&
    intelligence?.newsEvidence?.policyVersion ===
      NEWS_EVIDENCE_POLICY.version &&
    Number.isFinite(assessedAt) &&
    assessedAt <= now &&
    now - assessedAt <= 120_000 &&
    !(intelligence.upcoming ?? []).some(
      (event) => at(event.windowStart) <= now && at(event.windowEnd) >= now,
    ) &&
    intelligence.newsEvidence.models.find((model) => model.id === profileId)
      ?.researchEntryAllowed === true
  );
}
