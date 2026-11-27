import { createHash } from 'node:crypto';
import { completedMinute } from './forward-fill.mjs';
import {
  canonicalEventUrl,
  eventSourceTrust,
  normalizedEventTitle,
  officialSourceMatches,
} from './event-provenance.mjs';
import { assessNewsEvidence } from './news-evidence.mjs';

// Fixed research policy. A favourable event never bypasses a risk gate or
// authorizes an order. Changing any threshold starts a new study cohort.
export const EVENT_INTELLIGENCE_POLICY = Object.freeze({
  version: 'event-intelligence-v1',
  beforeAnnouncementMinutes: 60,
  afterAnnouncementMinutes: 30,
  earningsBeforeHours: 24,
  earningsAfterHours: 2,
  eventLifetimeDays: 7,
  maxExtensionAtr: 2,
  maxQuoteAgeSeconds: 180,
});
export const EVENT_FACT_KEYS = new Set([
  'revenue',
  'operating_income',
  'eps',
  'guidance_revenue',
  'contract_value',
  'annual_revenue',
  'new_shares',
  'existing_shares',
]);
const time = (at) => Date.parse(at ?? '');
const iso = (at) => (Number.isFinite(at) ? new Date(at).toISOString() : null);

// Re-evaluate the clock immediately before a fill/POST. A release window may
// begin after the last frame, even when the stored decision still says clear.
export function eventEntryAllowedNow(
  instrument,
  now = Date.now(),
  allowedField = 'entryAllowed',
) {
  const intelligence = instrument?.eventIntelligence;
  if (!intelligence) return true; // Historical replays without event inputs.
  const assessedAt = time(intelligence.assessedAt);
  return (
    intelligence[allowedField] === true &&
    Number.isFinite(assessedAt) &&
    assessedAt <= now &&
    now - assessedAt <= 120_000 &&
    !(intelligence.upcoming ?? []).some(
      (event) => time(event.windowStart) <= now && time(event.windowEnd) >= now,
    )
  );
}
export const eventFingerprint = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function safeEventUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
export function officialEventSource(sourceId, url) {
  return officialSourceMatches(sourceId, url);
}

/** Facts carry both the provider's publication time and our receipt time.
 * Imported past data cannot claim that this process knew it before receipt.
 * Consensus is never synthesized by an LLM or from a previous actual value. */
export function validateEventFact(input, receivedAt = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('수치 근거가 필요합니다.');
  if (input.requiresReview === true || input.method === 'ai-proposal')
    throw new Error('AI 추출 후보는 원문 대조 후 별도로 등록해야 합니다.');
  const published = time(input.publishedAt);
  const asOf = time(input.asOf ?? input.publishedAt);
  if (
    !EVENT_FACT_KEYS.has(input.metric) ||
    !Number.isFinite(input.value) ||
    !['actual', 'consensus', 'previous'].includes(input.role) ||
    !['KRW', 'USD', 'USD/share', 'KRW/share', 'shares'].includes(input.unit) ||
    !/^[\w.:/-]{1,80}$/.test(input.period ?? '') ||
    !Number.isFinite(published) ||
    published > receivedAt ||
    !Number.isFinite(asOf) ||
    asOf > published ||
    !safeEventUrl(input.sourceUrl) ||
    typeof input.evidence !== 'string' ||
    !input.evidence.trim() ||
    input.evidence.length > 1200 ||
    !['consolidated', 'standalone', 'as-reported'].includes(input.scope)
  )
    throw new Error(
      '수치·단위·기간·연결/별도·출처·공개 시각·근거 문장을 확인해 주세요.',
    );
  if (
    input.role === 'consensus' &&
    (typeof input.provider !== 'string' || !input.provider.trim())
  )
    throw new Error('시장 예상치 제공자가 필요합니다.');
  const expectedUnits =
    input.metric === 'eps'
      ? ['USD/share', 'KRW/share']
      : ['new_shares', 'existing_shares'].includes(input.metric)
        ? ['shares']
        : ['USD', 'KRW'];
  if (
    !expectedUnits.includes(input.unit) ||
    ([
      'new_shares',
      'existing_shares',
      'contract_value',
      'annual_revenue',
    ].includes(input.metric) &&
      input.value < 0) ||
    (['revenue', 'operating_income', 'eps', 'guidance_revenue'].includes(
      input.metric,
    ) &&
      input.scope === 'as-reported')
  )
    throw new Error('해당 수치의 단위와 연결·별도 기준이 일치하지 않습니다.');
  return {
    metric: input.metric,
    value: input.value,
    role: input.role,
    unit: input.unit,
    period: input.period,
    scope: input.scope,
    publishedAt: iso(published),
    asOf: iso(asOf),
    knownAt: iso(receivedAt),
    sourceUrl: safeEventUrl(input.sourceUrl),
    evidence: input.evidence.trim(),
    provider: String(input.provider ?? '').slice(0, 120),
    method: input.method === 'official-api' ? 'official-api' : 'reviewed-input',
    timestampCertainty:
      input.timestampCertainty === 'date-only' ? 'date-only' : 'exact',
  };
}

export function normalizeMarketEvents(
  items = [],
  now = Date.now(),
  previousEvents = [],
) {
  const events = new Map();
  const canonicalKeys = new Map();
  const previous = new Map(
    previousEvents.map((event) => [event.eventKey, event]),
  );
  for (const event of previousEvents)
    if (event.subject != null && event.url)
      canonicalKeys.set(
        `${event.trust}:${event.subject}:${canonicalEventUrl(event.url)}`,
        event.eventKey,
      );
  const earliest = (...values) => {
    const valid = values
      .map(time)
      .filter((value) => Number.isFinite(value) && value <= now);
    return valid.length ? iso(Math.min(...valid)) : null;
  };
  for (const item of items) {
    const firstSeen = time(item.firstSeenAt);
    const published = time(item.publishedAt);
    if (
      !Number.isFinite(firstSeen) ||
      firstSeen > now ||
      (Number.isFinite(published) && published > now)
    )
      continue;
    const trust = eventSourceTrust(item);
    const effective = Math.max(
      firstSeen,
      Number.isFinite(published) ? published : firstSeen,
    );
    const subject = item.stockCode ?? item.symbol ?? '';
    const titleKey = `${trust.tier}:${subject}:${item.category ?? item.kind}:${normalizedEventTitle(item.reportName ?? item.title)}`;
    const urlKey = `${trust.tier}:${subject}:${canonicalEventUrl(item.url) ?? item.id}`;
    const key =
      trust.tier === 'official' && item.eventKey
        ? `${item.sourceId}:${subject}:${item.eventKey}`
        : (canonicalKeys.get(urlKey) ?? titleKey);
    canonicalKeys.set(urlKey, key);
    const prior = events.get(key);
    const historical = previous.get(key);
    const event = {
      id: item.id,
      eventKey: key,
      subject,
      title: String(item.title ?? '').slice(0, 500),
      category: item.category ?? 'news',
      sourceId: item.sourceId,
      source: item.source,
      url: safeEventUrl(item.url),
      trust: trust.tier,
      trustLabel: trust.label,
      publishedAt: iso(published),
      firstSeenAt: iso(firstSeen),
      firstObservedAt: earliest(
        prior?.firstObservedAt,
        historical?.firstObservedAt,
        historical?.firstSeenAt,
        iso(firstSeen),
      ),
      firstPublishedAt: earliest(
        prior?.firstPublishedAt,
        historical?.firstPublishedAt,
        historical?.publishedAt,
        iso(published),
      ),
      effectiveAt: iso(effective),
      publishedTimeKnown:
        item.publishedTimeKnown !== false && Number.isFinite(published),
      matchBasis: item.matchBasis ?? null,
      duplicateCount: (prior?.duplicateCount ?? 0) + (prior ? 1 : 0),
      facts: (item.facts ?? []).filter(
        (fact) =>
          Number.isFinite(fact.value) &&
          EVENT_FACT_KEYS.has(fact.metric) &&
          time(fact.knownAt) <= now &&
          time(fact.publishedAt) <= now &&
          safeEventUrl(fact.sourceUrl),
      ),
      proposals: item.proposals ?? [],
      extractionStatus: item.extractionStatus ?? null,
    };
    // The newest correction replaces an older report; it can only take effect
    // after that corrected version was actually observed.
    if (!prior || effective >= time(prior.effectiveAt)) events.set(key, event);
    else {
      prior.duplicateCount++;
      prior.firstObservedAt = event.firstObservedAt;
      prior.firstPublishedAt = event.firstPublishedAt;
    }
  }
  return [...events.values()].sort(
    (a, b) => time(b.effectiveAt) - time(a.effectiveAt),
  );
}

function compareFacts(event, metric) {
  const actuals = event.facts.filter(
    (fact) =>
      fact.metric === metric &&
      fact.role === 'actual' &&
      officialEventSource(event.sourceId, fact.sourceUrl),
  );
  const actual = actuals.sort((a, b) => time(b.knownAt) - time(a.knownAt))[0];
  if (!actual)
    return {
      metric,
      status: 'missing_actual',
      actual: null,
      consensus: null,
      surprisePct: null,
    };
  const previous =
    metric === 'guidance_revenue'
      ? event.facts
          .filter(
            (fact) =>
              fact.metric === metric &&
              fact.role === 'previous' &&
              fact.period === actual.period &&
              fact.unit === actual.unit &&
              fact.scope === actual.scope &&
              time(fact.knownAt) < time(actual.publishedAt) &&
              time(fact.publishedAt) < time(actual.publishedAt) &&
              officialEventSource(event.sourceId, fact.sourceUrl),
          )
          .sort((a, b) => time(b.publishedAt) - time(a.publishedAt))[0]
      : null;
  const revision = {
    previous: previous ?? null,
    revisionPct:
      previous && previous.value !== 0
        ? ((actual.value - previous.value) / Math.abs(previous.value)) * 100
        : null,
  };
  // Require the estimate to have been received and frozen BEFORE publication
  // of this result. A date-only filing cannot establish that ordering.
  const matching = event.facts.filter(
    (fact) =>
      fact.metric === metric &&
      fact.role === 'consensus' &&
      fact.period === actual.period &&
      fact.unit === actual.unit &&
      fact.scope === actual.scope &&
      time(fact.knownAt) < time(actual.publishedAt) &&
      time(fact.publishedAt) < time(actual.publishedAt),
  );
  const consensus = matching.sort((a, b) => time(b.asOf) - time(a.asOf))[0];
  if (
    !consensus ||
    actual.timestampCertainty === 'date-only' ||
    (!event.publishedTimeKnown && actual.timestampCertainty !== 'exact')
  )
    return {
      metric,
      status: 'missing_preannouncement_consensus',
      ...revision,
      actual,
      consensus: null,
      surprisePct: null,
    };
  if (consensus.value === 0)
    return {
      metric,
      status: 'zero_baseline',
      ...revision,
      actual,
      consensus,
      surprisePct: null,
    };
  return {
    metric,
    status: 'comparable',
    ...revision,
    actual,
    consensus,
    surprisePct:
      ((actual.value - consensus.value) / Math.abs(consensus.value)) * 100,
  };
}

function materiality(event) {
  const fact = (key) =>
    event.facts.find(
      (value) =>
        value.metric === key &&
        value.role === 'actual' &&
        officialEventSource(event.sourceId, value.sourceUrl),
    );
  const ratio = (numeratorKey, denominatorKey) => {
    const numerator = fact(numeratorKey),
      denominator = fact(denominatorKey);
    return numerator &&
      denominator &&
      denominator.value > 0 &&
      numerator.value >= 0 &&
      numerator.unit === denominator.unit &&
      numerator.scope === denominator.scope
      ? {
          value: (numerator.value / denominator.value) * 100,
          numerator,
          denominator,
        }
      : null;
  };
  return {
    contractRevenuePct: ratio('contract_value', 'annual_revenue'),
    dilutionPct: ratio('new_shares', 'existing_shares'),
  };
}

function reactionToEvent(instrument, event, now) {
  const effective = time(event.effectiveAt);
  const bars = (instrument.intraday?.oneMinute ?? [])
    .filter((bar) => completedMinute(bar, now))
    .sort((a, b) => time(a.at) - time(b.at));
  const before = bars
    .filter((bar) => time(bar.at) + 60_000 <= effective)
    .at(-1);
  const quoteAt = time(instrument.at);
  if (
    !before ||
    effective - (time(before.at) + 60_000) > 15 * 60_000 ||
    quoteAt <= effective ||
    quoteAt > now ||
    now - quoteAt > EVENT_INTELLIGENCE_POLICY.maxQuoteAgeSeconds * 1000 ||
    !(instrument.price > 0) ||
    instrument.synthetic !== false ||
    instrument.state !== 'ready'
  )
    return {
      status: 'unavailable',
      priceChangePct: null,
      volumeRatio: null,
      extensionAtr: instrument.features?.extensionAtr ?? null,
      reflected: 'unknown',
    };
  const preVolume = bars.filter(
    (bar) =>
      time(bar.at) + 60_000 <= effective &&
      time(bar.at) >= effective - 30 * 60_000,
  );
  const postVolume = bars.filter(
    (bar) => time(bar.at) >= effective && time(bar.at) <= quoteAt,
  );
  const average = (values) =>
    values.length
      ? values.reduce((sum, bar) => sum + (bar.volume ?? 0), 0) / values.length
      : 0;
  const volumeBefore = average(preVolume);
  return {
    status: 'observed',
    baselineAt: before.at,
    quoteAt: instrument.at,
    priceChangePct: (instrument.price / before.close - 1) * 100,
    volumeRatio:
      preVolume.length >= 5 && volumeBefore > 0 && postVolume.length
        ? average(postVolume) / volumeBefore
        : null,
    extensionAtr: instrument.features?.extensionAtr ?? null,
    reflected: 'unknown',
  };
}

function scheduledWindows(instrument, schedules, now) {
  const country = instrument.currency === 'KRW' ? 'KR' : 'US';
  return schedules
    .flatMap((event) => {
      const firstSeen = time(event.firstSeenAt),
        start = time(event.startsAt);
      const match = event.symbol
        ? event.symbol === instrument.symbol
        : event.countryCode === country && event.importance >= 3;
      if (
        !match ||
        !Number.isFinite(start) ||
        !Number.isFinite(firstSeen) ||
        firstSeen > now
      )
        return [];
      const earnings = event.category === 'earnings';
      const exact = ['official', 'company-confirmed'].includes(
        event.timeCertainty,
      );
      // A date-only schedule is a whole local day, not a guessed noon release.
      const before = earnings
        ? EVENT_INTELLIGENCE_POLICY.earningsBeforeHours * 3600_000
        : EVENT_INTELLIGENCE_POLICY.beforeAnnouncementMinutes * 60_000;
      const after = earnings
        ? EVENT_INTELLIGENCE_POLICY.earningsAfterHours * 3600_000
        : EVENT_INTELLIGENCE_POLICY.afterAnnouncementMinutes * 60_000;
      const windowStart = exact ? start - before : start - 24 * 3600_000;
      const windowEnd = exact ? start + after : start + 24 * 3600_000;
      if (windowEnd < now || windowStart > now + 7 * 86_400_000) return [];
      return [
        {
          ...event,
          windowStart: iso(windowStart),
          windowEnd: iso(windowEnd),
          active: now >= windowStart && now <= windowEnd,
        },
      ];
    })
    .sort((a, b) => time(a.startsAt) - time(b.startsAt));
}

export function assessEventIntelligence({
  instrument,
  items = [],
  schedules = [],
  coverage = [],
  eventRisk,
  previousEvents = [],
  now = Date.now(),
}) {
  const events = normalizeMarketEvents(items, now, previousEvents)
    .filter(
      (event) =>
        now - time(event.effectiveAt) <=
        EVENT_INTELLIGENCE_POLICY.eventLifetimeDays * 86_400_000,
    )
    .map((event) => ({
      ...event,
      comparisons: [
        'revenue',
        'operating_income',
        'eps',
        'guidance_revenue',
      ].map((key) => compareFacts(event, key)),
      materiality: materiality(event),
      reaction: reactionToEvent(instrument, event, now),
    }));
  const windows = scheduledWindows(instrument, schedules, now);
  const country = instrument.currency === 'KRW' ? 'KR' : 'US';
  const disclosureCoverage = coverage.find((source) =>
    country === 'US'
      ? source.role === 'stock-disclosure' &&
        source.symbol === instrument.symbol
      : source.role === 'disclosure' && source.countryCode === country,
  );
  const calendarCoverage = coverage.filter(
    (source) => source.role === 'calendar' && source.countryCode === country,
  );
  const reasons = [];
  let status = 'clear';
  if (eventRisk?.status === 'blocked') {
    status = 'blocked';
    reasons.push(...eventRisk.reasons);
  } else if (
    disclosureCoverage?.status !== 'connected' ||
    !calendarCoverage.length ||
    calendarCoverage.some((source) => source.status !== 'connected')
  ) {
    status = 'unknown';
    reasons.push(
      '공시 또는 주요 발표 일정의 최신 수집 상태를 확인할 수 없습니다.',
    );
  }
  if (status !== 'blocked' && windows.some((event) => event.active)) {
    if (status !== 'unknown') status = 'hold';
    reasons.push(
      ...windows
        .filter((event) => event.active)
        .map((event) => `${event.title}: 발표 전후 신규 매수 보류`),
    );
  }
  const official = events.filter((event) => event.trust === 'official');
  const negative = official.filter((event) =>
    event.comparisons.some(
      (value) =>
        (value.status === 'comparable' && value.surprisePct < 0) ||
        value.revisionPct < 0,
    ),
  );
  const unresolved = official.filter((event) =>
    ['earnings', 'contract', 'dilution', 'governance', 'liability'].includes(
      event.category,
    ),
  );
  if (
    !['blocked', 'unknown'].includes(status) &&
    (negative.length ||
      unresolved.length ||
      events.some((event) => event.trust === 'publisher'))
  ) {
    status = 'review';
    reasons.push(
      negative.length
        ? '예상치 하회 또는 전망 악화: 매수·보유 비중 재검토'
        : '관련 사건의 수치·가격 반응과 검증 근거를 직접 확인해야 합니다.',
    );
  }
  const extended = official.some(
    (event) =>
      Number.isFinite(event.reaction.extensionAtr) &&
      event.reaction.extensionAtr > EVENT_INTELLIGENCE_POLICY.maxExtensionAtr,
  );
  if (extended && !['blocked', 'unknown', 'hold'].includes(status)) {
    status = 'review';
    reasons.push(
      '가격이 20일 평균에서 2 ATR 이상 높아 발표 후 추격 진입을 보류합니다.',
    );
  }
  if (!reasons.length)
    reasons.push(
      '수집 범위에서 활성 사건 위험이 없습니다. 기존 전략과 위험 조건을 별도로 확인합니다.',
    );
  const positiveCandidates = official.filter(
    (event) =>
      event.category === 'earnings' &&
      event.comparisons.filter((value) => value.status === 'comparable')
        .length >= 2 &&
      event.comparisons.some(
        (value) =>
          ['operating_income', 'eps'].includes(value.metric) &&
          value.surprisePct > 0,
      ) &&
      !event.comparisons.some(
        (value) =>
          (value.status === 'comparable' && value.surprisePct < 0) ||
          value.revisionPct < 0,
      ) &&
      event.reaction.status === 'observed' &&
      event.reaction.priceChangePct > 0 &&
      event.reaction.volumeRatio >= 1 &&
      now - time(event.effectiveAt) >=
        EVENT_INTELLIGENCE_POLICY.afterAnnouncementMinutes * 60_000,
  );
  const researchEntryAllowed =
    status === 'clear' ||
    (status === 'review' &&
      !extended &&
      !negative.length &&
      !windows.some((event) => event.active) &&
      unresolved.length > 0 &&
      unresolved.every((event) => positiveCandidates.includes(event)));
  return {
    policyVersion: EVENT_INTELLIGENCE_POLICY.version,
    assessedAt: iso(now),
    status,
    entryAllowed: status === 'clear',
    reasons,
    events,
    upcoming: windows,
    coverage,
    positionAction:
      status === 'blocked'
        ? 'exit_review'
        : status === 'clear'
          ? 'maintain_rules'
          : 'review_exposure',
    positionReason:
      status === 'clear'
        ? '기존 손절·목표 규칙 적용'
        : '보유 비중 검토 제안 · 뉴스만으로 자동 청산하지 않음',
    automaticPositiveEntry: false,
    researchEntryAllowed,
    positiveCandidateCount: positiveCandidates.length,
    newsEvidence: assessNewsEvidence(events, { now, researchEntryAllowed }),
  };
}
