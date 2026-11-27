// Source IDs are local collector identities. A claimed ID alone is not proof:
// its original HTTPS URL must also match the configured publisher.
const OFFICIAL_HOSTS = Object.freeze({
  'opendart-disclosures': ['dart.fss.or.kr', 'opendart.fss.or.kr'],
  'sec-filings': ['www.sec.gov', 'sec.gov', 'data.sec.gov'],
});
const PUBLISHER_HOSTS = Object.freeze({
  'bbc-business': ['www.bbc.co.uk', 'bbc.co.uk', 'www.bbc.com', 'bbc.com'],
  'bbc-world': ['www.bbc.co.uk', 'bbc.co.uk', 'www.bbc.com', 'bbc.com'],
});

export function safeOriginalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

export function officialSourceMatches(sourceId, value) {
  const url = safeOriginalUrl(value);
  return Boolean(url && OFFICIAL_HOSTS[sourceId]?.includes(url.hostname));
}

export function publisherSourceMatches(sourceId, value) {
  const url = safeOriginalUrl(value);
  return Boolean(url && PUBLISHER_HOSTS[sourceId]?.includes(url.hostname));
}

export function eventSourceTrust(item) {
  if (item.official === true && officialSourceMatches(item.sourceId, item.url))
    return { tier: 'official', value: 1, label: '공식 공시 원본' };
  if (item.official === true && publisherSourceMatches(item.sourceId, item.url))
    return { tier: 'publisher', value: 0.6, label: '출처를 확인한 언론 원본' };
  return {
    tier: 'unverified',
    value: 0,
    label: '출처 미확인 · 매수 근거 제외',
  };
}

export function canonicalEventUrl(value) {
  const url = safeOriginalUrl(value);
  if (!url) return null;
  url.hash = '';
  const trackingKeys = Array.from(url.searchParams.keys()).filter(
    (key) =>
      /^utm_/i.test(key) ||
      ['fbclid', 'gclid', 'at_medium', 'at_campaign', 'ref'].includes(key),
  );
  for (const key of trackingKeys) url.searchParams.delete(key);
  url.searchParams.sort();
  url.pathname = url.pathname.replace(/\/$/, '') || '/';
  return url.href;
}

export function normalizedEventTitle(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*\[(?:기재)?정정\]\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
