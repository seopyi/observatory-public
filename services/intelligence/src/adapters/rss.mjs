import { XMLParser } from 'fast-xml-parser';
import { asArray, compactObject, isoDate, nullableText, plainText, scalarText } from '../lib/text.mjs';
import { canonicalHttpUrl, itemFingerprint } from '../lib/identity.mjs';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  allowBooleanAttributes: true,
});

const valueAt = (object, ...names) => {
  if (!object || typeof object !== 'object') return undefined;
  for (const name of names) {
    if (object[name] != null) return object[name];
    const match = Object.keys(object).find(
      (key) => key.toLowerCase() === name.toLowerCase(),
    );
    if (match) return object[match];
  }
  return undefined;
};

function atomLink(entry, feedUrl) {
  const links = asArray(valueAt(entry, 'link'));
  const candidate =
    links.find((link) => typeof link === 'object' && ['alternate', ''].includes(link['@_rel'] ?? '')) ??
    links[0];
  const raw =
    typeof candidate === 'object'
      ? candidate?.['@_href'] ?? candidate?.['#text']
      : candidate;
  return canonicalHttpUrl(scalarText(raw), feedUrl);
}

function rssLink(entry, feedUrl) {
  const link = asArray(valueAt(entry, 'link'))[0];
  const raw =
    typeof link === 'object'
      ? link?.['@_href'] ?? link?.['#text'] ?? link?.['@_resource']
      : link;
  return canonicalHttpUrl(scalarText(raw), feedUrl);
}

function categories(entry) {
  return asArray(valueAt(entry, 'category'))
    .map((category) =>
      plainText(
        typeof category === 'object'
          ? category['@_term'] ?? category['#text']
          : category,
        100,
      ),
    )
    .filter(Boolean)
    .slice(0, 20);
}

function normalizeEntry(entry, { sourceId, feedUrl, kind, atom }) {
  const title = plainText(valueAt(entry, 'title'), 500);
  if (!title) return null;

  const url = atom ? atomLink(entry, feedUrl) : rssLink(entry, feedUrl);
  const externalId = nullableText(
    valueAt(entry, 'guid', 'id', 'dc:identifier'),
    500,
  );
  const publishedAt = isoDate(
    scalarText(
      valueAt(entry, 'pubDate', 'published', 'updated', 'dc:date', 'date'),
    ),
  );
  const summary = nullableText(
    valueAt(entry, 'description', 'summary', 'content:encoded', 'content'),
    1_200,
  );
  const author = nullableText(
    valueAt(valueAt(entry, 'author'), 'name') ??
      valueAt(entry, 'dc:creator', 'author'),
    200,
  );
  const item = {
    externalId,
    kind,
    title,
    summary,
    url,
    publishedAt,
    metadata: compactObject({ author, categories: categories(entry) }),
  };
  return { ...item, fingerprint: itemFingerprint(sourceId, item) };
}

export function parseRss(body, context) {
  if (/^\s*(?:<\?xml[^>]*>\s*)?<!DOCTYPE/i.test(body)) {
    throw new Error('RSS with a DOCTYPE is not accepted.');
  }
  const document = parser.parse(body);
  const rss = valueAt(document, 'rss');
  const feed = valueAt(document, 'feed');
  const rdfKey = Object.keys(document).find((key) => key.toLowerCase().endsWith(':rdf'));
  const rdf = rdfKey ? document[rdfKey] : valueAt(document, 'RDF');

  let entries;
  let atom = false;
  if (rss) {
    entries = asArray(valueAt(valueAt(rss, 'channel'), 'item'));
  } else if (feed) {
    atom = true;
    entries = asArray(valueAt(feed, 'entry'));
  } else if (rdf) {
    entries = asArray(valueAt(rdf, 'item'));
  } else {
    throw new Error('Unsupported RSS/Atom document.');
  }

  const items = entries
    .map((entry) =>
      normalizeEntry(entry, {
        sourceId: context.sourceId,
        feedUrl: context.url,
        kind: context.kind ?? 'news',
        atom,
      }),
    )
    .filter(Boolean);

  return { items, events: [], metrics: [] };
}
