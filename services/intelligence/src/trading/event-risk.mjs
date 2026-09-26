import { classifyByRules, reportNameOf } from './disclosure-classify.mjs';
import { DISCLOSURE_CATEGORIES } from './disclosure-taxonomy.mjs';

export const EVENT_RISK_POLICY_VERSION = 'event-risk-v1';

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

const activeSinceFirstSeen = (item, days, now) => {
  const firstSeen = Date.parse(item.firstSeenAt ?? '');
  return (
    Number.isFinite(firstSeen) &&
    firstSeen <= now &&
    now - firstSeen <= days * 86_400_000
  );
};

const correctionKey = (item) =>
  `${item.stockCode ?? ''}:${reportNameOf(item.reportName ?? item.title)}`;

/**
 * Only the official DART stream can hard-block. News remains visible evidence
 * but never moves money in this policy. DART provides a filing date, not a
 * trustworthy intraday release time here, so firstSeenAt is the effective time:
 * an item can block after collection, never retroactively.
 */
export function assessEventRisk(items = [], coverage, now = Date.now()) {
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
      unverifiedNewsCount: items.filter((item) => item.kind !== 'disclosure')
        .length,
    };

  const newestByCorrection = new Map();
  for (const item of items) {
    if (
      item.kind !== 'disclosure' ||
      item.sourceId !== 'opendart-disclosures' ||
      item.official !== true
    )
      continue;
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
  return {
    status: blocked.length ? 'blocked' : caution.length ? 'caution' : 'clear',
    policyVersion: EVENT_RISK_POLICY_VERSION,
    assessedAt: new Date(now).toISOString(),
    reasons: blocked.length
      ? blocked.map(summary)
      : caution.length
        ? caution.map(summary)
        : ['현재 연결된 공식 공시에서 활성 중대 위험을 찾지 못했습니다.'],
    officialItems: officialItems.map((item) => ({
      id: item.id,
      title: item.title,
      url: item.url,
      category: item.category,
      corrected: item.corrected,
      firstSeenAt: item.firstSeenAt,
    })),
    unverifiedNewsCount: items.filter((item) => item.kind !== 'disclosure')
      .length,
  };
}
