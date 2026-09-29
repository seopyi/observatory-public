import { compactObject, nullableText, plainText } from '../lib/text.mjs';
import { fingerprint } from '../lib/identity.mjs';

function seminarDay(row) {
  const match = String(row?.sdate ?? '').match(
    /(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/,
  );
  if (!match) return { startsAt: null, endsAt: null };
  const [, year, month, day] = match;
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return {
    startsAt: new Date(`${date}T00:00:00+09:00`).toISOString(),
    endsAt: new Date(`${date}T23:59:59+09:00`).toISOString(),
  };
}

export function parseKcmiSeminars(body, context) {
  let rows;
  try {
    rows = JSON.parse(body);
  } catch {
    throw new Error('KCMI seminar response was not valid JSON.');
  }
  if (!Array.isArray(rows))
    throw new Error('KCMI seminar response was not a list.');

  const events = rows.flatMap((row) => {
    const externalId = String(row?.event_no ?? '').trim();
    const title = plainText(row?.event_title, 500);
    if (!externalId || !title) return [];
    const { startsAt, endsAt } = seminarDay(row);
    const year = String(row?.syear ?? '').trim();
    const url = new URL('/seminar/seminar_program', context.url);
    url.searchParams.set('eno', externalId);
    if (/^20\d{2}$/.test(year)) url.searchParams.set('syear', year);
    return [
      {
        fingerprint: fingerprint(context.sourceId, externalId),
        externalId,
        title,
        category: nullableText(row?.event_type_name, 120) ?? '세미나',
        venue: nullableText(row?.place, 300),
        startsAt,
        endsAt,
        url: url.toString(),
        metadata: compactObject({
          dateLabel: nullableText(row?.sdate, 120),
          host: nullableText(row?.host, 500),
          author: nullableText(row?.author, 300),
          region: '서울',
          organizerListing: '자본시장연구원',
          learningFocus: 'capital-market',
        }),
      },
    ];
  });
  return { items: [], events, metrics: [] };
}
