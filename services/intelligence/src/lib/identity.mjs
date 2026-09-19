import { createHash } from 'node:crypto';

const TRACKING_KEYS = new Set([
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'ref_src',
]);

export function canonicalHttpUrl(value, baseUrl) {
  if (!value) return null;
  try {
    const url = new URL(String(value), baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_') || TRACKING_KEYS.has(key.toLowerCase())) {
        url.searchParams.delete(key);
      }
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function fingerprint(...parts) {
  const stable = parts
    .flat()
    .filter((value) => value != null && value !== '')
    .map((value) => String(value).normalize('NFKC').trim().toLowerCase())
    .join('\u001f');
  return createHash('sha256').update(stable).digest('hex');
}

export function itemFingerprint(sourceId, { externalId, url, title, publishedAt }) {
  return fingerprint(
    sourceId,
    externalId || canonicalHttpUrl(url) || title,
    externalId || url ? null : publishedAt,
  );
}
