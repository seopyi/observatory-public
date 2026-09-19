import { load } from 'cheerio';
import { compactObject, nullableText, plainText } from '../lib/text.mjs';
import { fingerprint } from '../lib/identity.mjs';

function dateRange(value) {
  const matches = [...String(value ?? '').matchAll(/(20\d{2})-(\d{2})-(\d{2})/g)];
  const iso = (match, end = false) =>
    match
      ? new Date(
          `${match[1]}-${match[2]}-${match[3]}T${end ? '23:59:59' : '00:00:00'}+09:00`,
        ).toISOString()
      : null;
  return { startsAt: iso(matches[0]), endsAt: iso(matches[1] ?? matches[0], true) };
}

export function parseSetecEvents(body, context) {
  const $ = load(body);
  const events = [];
  $('.exhibit_list > ul > li').each((_, element) => {
    const card = $(element);
    const anchor = card.find('a[onclick*="fn_view"]').first();
    const match = /fn_view\(['"]?(\d+)['"]?\)/.exec(anchor.attr('onclick') ?? '');
    const externalId = match?.[1] ?? null;
    const title = plainText(card.find('.txt strong').first().text(), 500);
    if (!externalId || !title) return;
    const lines = card
      .find('.txt li')
      .map((__, line) => plainText($(line).text(), 300))
      .get();
    const dateLabel = nullableText(
      lines.find((line) => line.startsWith('기간'))?.replace(/^기간\s*:\s*/, ''),
      120,
    );
    const venueLabel = nullableText(
      lines.find((line) => line.startsWith('장소'))?.replace(/^장소\s*:\s*/, ''),
      200,
    );
    const { startsAt, endsAt } = dateRange(dateLabel);
    const url = new URL(`/front/schedule/view.do?sIdx=${externalId}`, context.url).toString();
    events.push({
      fingerprint: fingerprint(context.sourceId, externalId),
      externalId,
      title,
      category: '전시·박람회',
      venue: venueLabel ? `SETEC · ${venueLabel}` : 'SETEC · 서울',
      startsAt,
      endsAt,
      url,
      metadata: compactObject({ dateLabel, region: '서울', organizerListing: 'SETEC' }),
    });
  });
  if ($('.exhibit_list > ul > li').length > 0 && events.length === 0) {
    throw new Error('SETEC event cards were found but none could be normalized.');
  }
  return { items: [], events, metrics: [] };
}
