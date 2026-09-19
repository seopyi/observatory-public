import { load } from 'cheerio';
import { compactObject, nullableText, plainText } from '../lib/text.mjs';
import { canonicalHttpUrl, fingerprint } from '../lib/identity.mjs';

function parseDateLabel(label) {
  const matches = [...String(label ?? '').matchAll(/(20\d{2})[.\/-](\d{1,2})[.\/-](\d{1,2})/g)];
  const toIso = (match, endOfDay = false) => {
    if (!match) return null;
    const [, year, month, day] = match;
    const time = endOfDay ? '23:59:59+09:00' : '00:00:00+09:00';
    const result = new Date(
      `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${time}`,
    );
    return Number.isNaN(result.getTime()) ? null : result.toISOString();
  };
  return {
    startsAt: toIso(matches[0]),
    endsAt: toIso(matches[1] ?? matches[0], true),
  };
}

export function parseCoexEvents(body, context) {
  const $ = load(body);
  const events = [];
  $('.BlogEventItem-link').each((_, element) => {
    const link = $(element);
    const container = link.closest('.BlogEventItem').length
      ? link.closest('.BlogEventItem')
      : link;
    const title = plainText(container.find('.BlogEventItemCont-tit').first().text(), 500);
    if (!title) return;
    const category = nullableText(
      container.find('.BlogEventItemCont-cate').first().text(),
      120,
    );
    const venue = nullableText(container.find('.BlogEventItemCont-hall').first().text(), 300);
    const dateLabel = nullableText(
      container.find('.BlogEventItemCont-date').first().text(),
      160,
    );
    const url = canonicalHttpUrl(link.attr('href'), context.url);
    const { startsAt, endsAt } = parseDateLabel(dateLabel);
    const externalId = url ? new URL(url).pathname.replace(/\/$/, '').split('/').pop() || null : null;
    events.push({
      fingerprint: fingerprint(context.sourceId, externalId || url || title, startsAt),
      externalId,
      title,
      category,
      venue,
      startsAt,
      endsAt,
      url,
      metadata: compactObject({ dateLabel, organizerListing: 'COEX' }),
    });
  });

  if ($('.BlogEventItem-link').length > 0 && events.length === 0) {
    throw new Error('COEX event cards were found but none could be normalized.');
  }
  return { items: [], events, metrics: [] };
}
