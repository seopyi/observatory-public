import { compactObject, nullableText, plainText } from '../lib/text.mjs';
import { itemFingerprint } from '../lib/identity.mjs';

const disclosureDate = (value) => {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value ?? ''));
  if (!match) return null;
  return new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00+09:00`).toISOString();
};

export function parseDart(body, context) {
  const payload = JSON.parse(body);
  if (payload?.status === '013') return { items: [], events: [], metrics: [] };
  if (payload?.status !== '000' || !Array.isArray(payload.list)) {
    throw new Error(`OpenDART returned status ${plainText(payload?.status, 10) || 'unknown'}.`);
  }
  const items = payload.list
    .map((row) => {
      const receiptNumber = plainText(row?.rcept_no, 30);
      const reportName = plainText(row?.report_nm, 350);
      const companyName = plainText(row?.corp_name, 140);
      if (!/^\d+$/.test(receiptNumber) || !reportName) return null;
      const item = {
        externalId: receiptNumber,
        kind: 'disclosure',
        title: companyName ? `${companyName} · ${reportName}` : reportName,
        summary: null,
        url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${encodeURIComponent(receiptNumber)}`,
        publishedAt: disclosureDate(row.rcept_dt),
        metadata: compactObject({
          companyName: companyName || null,
          companyCode: nullableText(row.corp_code, 20),
          stockCode: nullableText(row.stock_code, 20),
          filerName: nullableText(row.flr_nm, 140),
          reportName,
          remark: nullableText(row.rm, 80),
        }),
      };
      return { ...item, fingerprint: itemFingerprint(context.sourceId, item) };
    })
    .filter(Boolean);
  return { items, events: [], metrics: [] };
}
