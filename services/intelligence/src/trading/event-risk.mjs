import { classifyByRules, reportNameOf } from './disclosure-classify.mjs';
import { DISCLOSURE_CATEGORIES } from './disclosure-taxonomy.mjs';
import { officialEventSource } from './event-intelligence.mjs';
import { publisherSourceMatches } from './event-provenance.mjs';

export const EVENT_RISK_POLICY_VERSION = 'event-risk-v4';

const BLOCK_DAYS = Object.freeze({
  dilution: 3,
  contractCancel: 3,
  distress: 7,
});
const CAUTION_DAYS = Object.freeze({
  earnings: 1,
  governance: 2,
  liability: 2,
});
const TRUSTED_NEWS_SOURCES = Object.freeze({
  'bbc-business': Object.freeze({
    tier: 'established-publisher',
    label: '검증된 언론 원본 RSS',
  }),
  'bbc-world': Object.freeze({
    tier: 'established-publisher',
    label: '검증된 언론 원본 RSS',
  }),
});
const NEWS_KINDS = new Set(['news', 'business-news', 'world-news']);
const NEWS_MATCH_BASES = new Set(['stock-code', 'company-name', 'ticker-tag']);
const NEWS_CAUTION_MS = 24 * 60 * 60_000;

const activeSinceFirstSeen = (item, days, now) => {
  const firstSeen = Date.parse(item.firstSeenAt ?? '');
  return (
    Number.isFinite(firstSeen) &&
    firstSeen <= now &&
    now - firstSeen <= days * 86_400_000
  );
};

const correctionKey = (item) =>
  item.sourceId === 'sec-filings'
    ? (item.eventKey ?? item.id)
    : `${item.stockCode ?? ''}:${reportNameOf(item.reportName ?? item.title)}`;

const newsKey = (item) => {
  try {
    const url = new URL(item.url);
    return `url:${url.hostname.toLowerCase()}${url.pathname.replace(/\/$/, '')}`;
  } catch {
    return `title:${String(item.title ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()}`;
  }
};

const trustedNews = (items, now) => {
  const newest = new Map();
  let unverifiedNewsCount = 0;
  let ignoredNewsCount = 0;
  for (const item of items) {
    if (!NEWS_KINDS.has(item.kind)) continue;
    const trust = TRUSTED_NEWS_SOURCES[item.sourceId];
    const firstSeenAt = Date.parse(item.firstSeenAt ?? '');
    const publishedAt = Date.parse(item.publishedAt ?? '');
    if (
      !trust ||
      item.official !== true ||
      !publisherSourceMatches(item.sourceId, item.url) ||
      !NEWS_MATCH_BASES.has(item.matchBasis)
    ) {
      unverifiedNewsCount += 1;
      continue;
    }
    if (
      !String(item.title ?? '').trim() ||
      !Number.isFinite(firstSeenAt) ||
      !Number.isFinite(publishedAt) ||
      firstSeenAt > now ||
      publishedAt > now
    ) {
      ignoredNewsCount += 1;
      continue;
    }
    const effectiveAt = Math.max(firstSeenAt, publishedAt);
    if (now - effectiveAt > NEWS_CAUTION_MS) {
      ignoredNewsCount += 1;
      continue;
    }
    const normalized = {
      id: item.id,
      title: item.title,
      url: item.url,
      source: item.source,
      sourceId: item.sourceId,
      matchBasis: item.matchBasis,
      trustTier: trust.tier,
      trustLabel: trust.label,
      publishedAt: new Date(publishedAt).toISOString(),
      firstSeenAt: new Date(firstSeenAt).toISOString(),
      effectiveAt: new Date(effectiveAt).toISOString(),
    };
    const key = newsKey(item);
    const prior = newest.get(key);
    if (prior) ignoredNewsCount += 1;
    if (
      !prior ||
      Date.parse(normalized.effectiveAt) > Date.parse(prior.effectiveAt)
    )
      newest.set(key, normalized);
  }
  return {
    items: [...newest.values()].sort(
      (a, b) => Date.parse(b.effectiveAt) - Date.parse(a.effectiveAt),
    ),
    unverifiedNewsCount,
    ignoredNewsCount,
  };
};

/**
 * Official DART and SEC streams can hard-block. A recent item from an explicit
 * publisher allowlist can make the setup caution/review, but never strengthens
 * a buy or creates an automatic trade. DART provides a filing date, not a
 * trustworthy intraday release time here, so firstSeenAt is the effective time:
 * an item can block after collection, never retroactively.
 */
export function assessEventRisk(items = [], coverage, now = Date.now()) {
  const news = trustedNews(items, now);
  if (coverage?.status !== 'connected')
    return {
      status: 'unknown',
      policyVersion: EVENT_RISK_POLICY_VERSION,
      assessedAt: new Date(now).toISOString(),
      reasons: [
        coverage?.reason ??
          'OpenDART 수집 상태를 확인할 수 없어 이벤트 안전성을 확정하지 않습니다.',
      ],
      officialItems: [],
      trustedNewsItems: news.items,
      unverifiedNewsCount: news.unverifiedNewsCount,
      ignoredNewsCount: news.ignoredNewsCount,
    };

  const newestByCorrection = new Map();
  let invalidOfficialTiming = false;
  for (const item of items) {
    if (
      item.kind !== 'disclosure' ||
      !['opendart-disclosures', 'sec-filings'].includes(item.sourceId) ||
      item.official !== true
    )
      continue;
    if (!officialEventSource(item.sourceId, item.url)) continue;
    const firstSeenAt = Date.parse(item.firstSeenAt ?? '');
    if (!Number.isFinite(firstSeenAt) || firstSeenAt > now) {
      invalidOfficialTiming = true;
      continue;
    }
    const normalized = {
      ...item,
      category: item.category ?? classifyByRules(item.reportName ?? item.title),
      corrected: /^\s*\[정정/.test(item.reportName ?? reportNameOf(item.title)),
    };
    const key = correctionKey(normalized);
    const prior = newestByCorrection.get(key);
    if (
      !prior ||
      Date.parse(normalized.firstSeenAt ?? '') >
        Date.parse(prior.firstSeenAt ?? '')
    )
      newestByCorrection.set(key, normalized);
  }
  const officialItems = [...newestByCorrection.values()];
  const blocked = officialItems.filter(
    (item) =>
      BLOCK_DAYS[item.category] &&
      activeSinceFirstSeen(item, BLOCK_DAYS[item.category], now),
  );
  const caution = officialItems.filter(
    (item) =>
      CAUTION_DAYS[item.category] &&
      activeSinceFirstSeen(item, CAUTION_DAYS[item.category], now),
  );
  const summary = (item) =>
    `${DISCLOSURE_CATEGORIES[item.category]?.label ?? item.category}: ${reportNameOf(item.reportName ?? item.title)}${item.corrected ? ' · 정정 최신본' : ''}`;
  const newsSummary = (item) =>
    `신뢰 언론 관련 보도 확인 필요: ${item.title} · ${item.source}`;
  const status = invalidOfficialTiming
    ? 'unknown'
    : blocked.length
      ? 'blocked'
      : caution.length || news.items.length
        ? 'caution'
        : 'clear';
  return {
    status,
    policyVersion: EVENT_RISK_POLICY_VERSION,
    assessedAt: new Date(now).toISOString(),
    reasons: invalidOfficialTiming
      ? [
          '공식 공시의 최초 관측 시각이 유효하지 않아 안전성을 확정하지 않습니다.',
        ]
      : blocked.length
        ? blocked.map(summary)
        : caution.length || news.items.length
          ? [...caution.map(summary), ...news.items.map(newsSummary)]
          : [
              '현재 연결된 공식 공시와 신뢰 보도에서 활성 중대 위험을 찾지 못했습니다.',
            ],
    officialItems: officialItems.map((item) => ({
      id: item.id,
      title: item.title,
      url: item.url,
      category: item.category,
      corrected: item.corrected,
      firstSeenAt: item.firstSeenAt,
    })),
    trustedNewsItems: news.items,
    unverifiedNewsCount: news.unverifiedNewsCount,
    ignoredNewsCount: news.ignoredNewsCount,
  };
}
