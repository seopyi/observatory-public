import { XMLParser } from 'fast-xml-parser';
import { compactObject } from '../lib/text.mjs';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
});

function findDatedCubes(value, result = []) {
  if (!value || typeof value !== 'object') return result;
  if (!Array.isArray(value) && value['@_time'] && value.Cube) result.push(value);
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) child.forEach((entry) => findDatedCubes(entry, result));
    else findDatedCubes(child, result);
  }
  return result;
}

export function parseEcbFx(body) {
  if (/^\s*(?:<\?xml[^>]*>\s*)?<!DOCTYPE/i.test(body)) {
    throw new Error('ECB XML with a DOCTYPE is not accepted.');
  }
  const document = parser.parse(body);
  const dated = findDatedCubes(document)
    .filter((cube) => /^\d{4}-\d{2}-\d{2}$/.test(cube['@_time']))
    .sort((left, right) => right['@_time'].localeCompare(left['@_time']));
  if (dated.length === 0) throw new Error('ECB feed did not contain a dated rate cube.');

  const trackedCurrencies = new Set(['USD', 'KRW', 'JPY', 'CNY']);
  const metrics = dated.slice(0, 95).flatMap((cube) => {
    const observedAt = `${cube['@_time']}T16:00:00.000Z`;
    const rows = Array.isArray(cube.Cube) ? cube.Cube : [cube.Cube];
    return rows
      .map((row) => {
        const currency = String(row?.['@_currency'] ?? '').toUpperCase();
        const rate = String(row?.['@_rate'] ?? '');
        if (!trackedCurrencies.has(currency) || !/^\d+(?:\.\d+)?$/.test(rate)) return null;
        return {
          key: `ecb_eur_${currency.toLowerCase()}`,
          label: `ECB EUR/${currency} reference rate`,
          numericValue: rate,
          unit: `${currency} per EUR`,
          observedAt,
          metadata: compactObject({
            baseCurrency: 'EUR',
            quoteCurrency: currency,
            group: 'market',
            provider: 'European Central Bank',
          }),
        };
      })
      .filter(Boolean);
  });

  if (metrics.length === 0) throw new Error('ECB feed did not contain valid rates.');
  return { items: [], events: [], metrics };
}
