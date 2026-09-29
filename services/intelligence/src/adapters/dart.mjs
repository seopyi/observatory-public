import { compactObject, nullableText, plainText } from '../lib/text.mjs';
import { itemFingerprint } from '../lib/identity.mjs';

const disclosureDate = (value) => {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(String(value ?? ''));
  if (!match) return null;
  return new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00+09:00`).toISOString();
};

export const DART_LIST_URL = 'https://opendart.fss.or.kr/api/list.json';
// KOSPI and KOSDAQ: the only companies the trading engine can hold.
export const DART_LISTED_CLASSES = Object.freeze(['Y', 'K']);
const MAX_PAGES_PER_CLASS = 40;

const seoulDate = (at) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(at)
    .replaceAll('-', '');

/**
 * Walk the listed-company list newest first until a page holds nothing new.
 *
 * Asking once for the newest hundred loses every filing past the hundredth, so a
 * busy afternoon or a stopped stack lost most of a day: on 2026-09-22 the feed
 * kept 44 of 361 listed filings, and event risk cannot block a filing it never
 * saw. The window is also computed at every poll in Seoul dates. Built once at
 * start-up, its end date froze, and a worker that stayed up past the next UTC
 * midnight stopped receiving new filings at all.
 */
export async function collectDart({
  key,
  fetchPage,
  knownIds,
  sourceId,
  now = new Date(),
  days = 7,
}) {
  const end = seoulDate(now);
  const begin = seoulDate(new Date(now.valueOf() - days * 86_400_000));
  const items = new Map();
  let bytes = 0;
  for (const corpCls of DART_LISTED_CLASSES) {
    for (let page = 1; page <= MAX_PAGES_PER_CLASS; page += 1) {
      const query = new URLSearchParams({
        crtfc_key: key,
        bgn_de: begin,
        end_de: end,
        corp_cls: corpCls,
        page_no: String(page),
        page_count: '100',
      });
      const url = `${DART_LIST_URL}?${query}`;
      const response = await fetchPage(url);
      bytes += response.bytes ?? 0;
      const parsed = parseDart(response.body, { sourceId, url });
      const fresh = parsed.items.filter(
        (item) => !knownIds.has(item.externalId) && !items.has(item.externalId),
      );
      for (const item of parsed.items) items.set(item.externalId, item);
      const totalPages = Number(JSON.parse(response.body)?.total_page) || 0;
      if (!fresh.length || page >= totalPages) break;
    }
  }
  return {
    parsed: { items: [...items.values()], events: [], metrics: [] },
    response: { status: 200, bytes, etag: null, lastModified: null },
  };
}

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
