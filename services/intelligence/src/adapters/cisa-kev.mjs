import { compactObject, isoDate, nullableText, plainText } from '../lib/text.mjs';
import { itemFingerprint } from '../lib/identity.mjs';

const CATALOG_URL = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';

const dateOnly = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return isoDate(value);
  return `${value}T00:00:00.000Z`;
};

export function parseCisaKev(body, context) {
  const payload = JSON.parse(body);
  if (!payload || !Array.isArray(payload.vulnerabilities)) {
    throw new Error('CISA KEV payload did not contain a vulnerabilities array.');
  }

  const items = payload.vulnerabilities
    .map((entry) => {
      const cve = plainText(entry?.cveID, 40).toUpperCase();
      const vulnerabilityName = plainText(entry?.vulnerabilityName, 420);
      if (!/^CVE-\d{4}-\d{4,}$/i.test(cve) || !vulnerabilityName) return null;

      const item = {
        externalId: cve,
        kind: 'security-advisory',
        title: `${cve}: ${vulnerabilityName}`,
        summary: nullableText(entry.shortDescription, 1_200),
        url: CATALOG_URL,
        publishedAt: dateOnly(entry.dateAdded),
        metadata: compactObject({
          vendor: nullableText(entry.vendorProject, 200),
          product: nullableText(entry.product, 200),
          dateAdded: nullableText(entry.dateAdded, 20),
          dueDate: nullableText(entry.dueDate, 20),
          requiredAction: nullableText(entry.requiredAction, 600),
          knownRansomwareCampaignUse: nullableText(
            entry.knownRansomwareCampaignUse,
            60,
          ),
          cwes: Array.isArray(entry.cwes)
            ? entry.cwes.map((value) => plainText(value, 40)).filter(Boolean).slice(0, 20)
            : [],
          notes: nullableText(entry.notes, 500),
        }),
      };
      return { ...item, fingerprint: itemFingerprint(context.sourceId, item) };
    })
    .filter(Boolean);

  const observedAt = isoDate(payload.dateReleased);
  const declaredCount = Number(payload.count);
  const ransomwareCount = payload.vulnerabilities.filter(
    (entry) => String(entry.knownRansomwareCampaignUse).toLowerCase() === 'known',
  ).length;
  const metrics = observedAt
    ? [
        {
          key: 'cisa_kev_total',
          label: 'CISA KEV catalog entries',
          numericValue: String(
            Number.isSafeInteger(declaredCount) ? declaredCount : payload.vulnerabilities.length,
          ),
          unit: 'vulnerabilities',
          observedAt,
          metadata: compactObject({ catalogVersion: payload.catalogVersion }),
        },
        {
          key: 'cisa_kev_known_ransomware',
          label: 'CISA KEV entries with known ransomware use',
          numericValue: String(ransomwareCount),
          unit: 'vulnerabilities',
          observedAt,
          metadata: {},
        },
      ]
    : [];

  return { items, events: [], metrics };
}
