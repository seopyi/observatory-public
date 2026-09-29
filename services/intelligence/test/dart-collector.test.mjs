import assert from 'node:assert/strict';
import test from 'node:test';
import { collectDart } from '../src/adapters/dart.mjs';
import { sourceRegistry } from '../src/sources.mjs';

const filing = (number, corpCls) => ({
  rcept_no: `20260930${String(number).padStart(6, '0')}`,
  rcept_dt: '20260930',
  corp_code: '00126380',
  corp_name: `회사${number}`,
  corp_cls: corpCls,
  stock_code: '005930',
  report_nm: '주요사항보고서(유상증자결정)',
});

/** A fake list API: `total` filings per market, newest first, 100 a page. */
function fakeDart(total) {
  const requests = [];
  const fetchPage = async (url) => {
    const query = new URL(url).searchParams;
    requests.push(Object.fromEntries(query));
    const corpCls = query.get('corp_cls');
    const page = Number(query.get('page_no'));
    const numbers = Array.from({ length: total[corpCls] }, (_, index) =>
      corpCls === 'Y' ? total.Y - index : 500_000 + total.K - index,
    );
    const body = JSON.stringify({
      status: numbers.length ? '000' : '013',
      total_count: numbers.length,
      total_page: Math.ceil(numbers.length / 100),
      list: numbers
        .slice((page - 1) * 100, page * 100)
        .map((number) => filing(number, corpCls)),
    });
    return { body, bytes: body.length };
  };
  return { fetchPage, requests };
}

void test('a busy day is walked to its end instead of stopping at the newest hundred', async () => {
  const dart = fakeDart({ Y: 250, K: 361 });
  const { parsed, response } = await collectDart({
    key: 'k',
    fetchPage: dart.fetchPage,
    knownIds: new Set(),
    sourceId: 'opendart-disclosures',
    now: new Date('2026-09-30T03:00:00Z'),
  });
  assert.equal(parsed.items.length, 611);
  assert.equal(new Set(parsed.items.map((item) => item.externalId)).size, 611);
  assert.deepEqual(
    dart.requests.map((request) => `${request.corp_cls}${request.page_no}`),
    ['Y1', 'Y2', 'Y3', 'K1', 'K2', 'K3', 'K4'],
  );
  assert.equal(response.status, 200);
});

void test('a quiet poll stops at the first page with nothing new', async () => {
  const dart = fakeDart({ Y: 250, K: 361 });
  const everything = await collectDart({
    key: 'k',
    fetchPage: dart.fetchPage,
    knownIds: new Set(),
    sourceId: 'opendart-disclosures',
  });
  const known = new Set(everything.parsed.items.map((item) => item.externalId));
  const again = fakeDart({ Y: 250, K: 361 });
  const result = await collectDart({
    key: 'k',
    fetchPage: again.fetchPage,
    knownIds: known,
    sourceId: 'opendart-disclosures',
  });
  assert.deepEqual(
    again.requests.map((request) => `${request.corp_cls}${request.page_no}`),
    ['Y1', 'K1'],
  );
  assert.equal(result.parsed.items.length, 200);
});

void test('the window is a Seoul date computed at the call, not at start-up', async () => {
  const dart = fakeDart({ Y: 0, K: 0 });
  // 05:00 on 30 September in Seoul is still the 29th in UTC.
  await collectDart({
    key: 'k',
    fetchPage: dart.fetchPage,
    knownIds: new Set(),
    sourceId: 'opendart-disclosures',
    now: new Date('2026-09-29T20:00:00Z'),
  });
  assert.equal(dart.requests[0].end_de, '20260930');
  assert.equal(dart.requests[0].bgn_de, '20260923');
  assert.deepEqual(
    dart.requests.map((request) => request.corp_cls),
    ['Y', 'K'],
  );
});

void test('the registered DART source polls through the paging collector', () => {
  const source = sourceRegistry({ DART_API_KEY: 'very-secret-key' }).find(
    (candidate) => candidate.id === 'opendart-disclosures',
  );
  assert.equal(typeof source.collect, 'function');
  assert.equal(source.parserVersion, 'dart-v2');
  assert.doesNotMatch(source.url, /very-secret-key|bgn_de|end_de/);
  const disabled = sourceRegistry({}).find(
    (candidate) => candidate.id === 'opendart-disclosures',
  );
  assert.equal(disabled.collect, undefined);
});
