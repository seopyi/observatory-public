import test from 'node:test';
import assert from 'node:assert/strict';
import { assessEventRisk } from '../src/trading/event-risk.mjs';

const now = Date.parse('2026-09-26T03:00:00Z');
const coverage = { status: 'connected' };
const disclosure = (reportName, firstSeenAt, extra = {}) => ({
  id: Math.random().toString(),
  kind: 'disclosure',
  sourceId: 'opendart-disclosures',
  official: true,
  stockCode: '005930',
  reportName,
  title: `삼성전자 · ${reportName}`,
  firstSeenAt,
  url: 'https://dart.fss.or.kr/',
  ...extra,
});
const trustedNews = (title, firstSeenAt, extra = {}) => ({
  id: title,
  kind: 'business-news',
  sourceId: 'bbc-business',
  source: 'BBC Business',
  official: true,
  matchBasis: 'company-name',
  title,
  url: `https://www.bbc.com/news/articles/${title.replaceAll(' ', '-')}`,
  publishedAt: firstSeenAt,
  firstSeenAt,
  ...extra,
});

test('only official DART hard events block and ordinary news never does', () => {
  const result = assessEventRisk(
    [
      disclosure('유상증자결정', new Date(now - 60_000).toISOString()),
      {
        id: 'news',
        kind: 'news',
        title: '확인되지 않은 악재 기사',
        firstSeenAt: new Date(now - 30_000).toISOString(),
      },
    ],
    coverage,
    now,
  );
  assert.equal(result.status, 'blocked');
  assert.equal(result.unverifiedNewsCount, 1);
  assert.match(result.reasons[0], /지분 희석/);
});

test('recent allowlisted publisher news can only lower a setup to caution', () => {
  const result = assessEventRisk(
    [
      trustedNews(
        'Samsung supply disruption',
        new Date(now - 60_000).toISOString(),
      ),
    ],
    coverage,
    now,
  );
  assert.equal(result.status, 'caution');
  assert.equal(result.policyVersion, 'event-risk-v3');
  assert.equal(result.trustedNewsItems.length, 1);
  assert.equal(result.trustedNewsItems[0].trustTier, 'established-publisher');
  assert.match(result.reasons[0], /확인 필요/);
});

test('trusted publishers stay display-only when the company link is unverified', () => {
  const result = assessEventRisk(
    [
      trustedNews(
        'Unrelated market story',
        new Date(now - 60_000).toISOString(),
        { matchBasis: null },
      ),
    ],
    coverage,
    now,
  );
  assert.equal(result.status, 'clear');
  assert.equal(result.trustedNewsItems.length, 0);
  assert.equal(result.unverifiedNewsCount, 1);
});

test('trusted news is deduplicated and future or expired timestamps are ignored', () => {
  const recent = new Date(now - 60_000).toISOString();
  const result = assessEventRisk(
    [
      trustedNews('Same report', recent, { id: 'newest' }),
      trustedNews('Same report', new Date(now - 120_000).toISOString(), {
        id: 'older',
        url: 'https://www.bbc.com/news/articles/Same-report?tracking=1',
      }),
      trustedNews('Future report', new Date(now + 60_000).toISOString()),
      trustedNews(
        'Expired report',
        new Date(now - 25 * 60 * 60_000).toISOString(),
      ),
    ],
    coverage,
    now,
  );
  assert.equal(result.status, 'caution');
  assert.deepEqual(
    result.trustedNewsItems.map((item) => item.id),
    ['newest'],
  );
  assert.equal(result.ignoredNewsCount, 3);
});

test('a correction replaces the earlier disclosure in the same report family', () => {
  const result = assessEventRisk(
    [
      disclosure('유상증자결정', new Date(now - 120_000).toISOString(), {
        id: 'old',
      }),
      disclosure('[정정]유상증자결정', new Date(now - 60_000).toISOString(), {
        id: 'new',
      }),
    ],
    coverage,
    now,
  );
  assert.equal(result.officialItems.length, 1);
  assert.equal(result.officialItems[0].id, 'new');
  assert.equal(result.officialItems[0].corrected, true);
});

test('earnings are caution rather than a positive or negative prediction', () => {
  const result = assessEventRisk(
    [disclosure('영업(잠정)실적', new Date(now - 60_000).toISOString())],
    coverage,
    now,
  );
  assert.equal(result.status, 'caution');
  assert.match(result.reasons[0], /실적/);
});

test('missing or stale DART coverage stays unknown and cannot certify safety', () => {
  const result = assessEventRisk(
    [],
    { status: 'stale', reason: '수집 지연' },
    now,
  );
  assert.equal(result.status, 'unknown');
  assert.deepEqual(result.reasons, ['수집 지연']);
});

test('invalid official disclosure timing fails safe instead of clearing risk', () => {
  const result = assessEventRisk(
    [disclosure('유상증자결정', new Date(now + 60_000).toISOString())],
    coverage,
    now,
  );
  assert.equal(result.status, 'unknown');
  assert.match(result.reasons[0], /시각/);
});

test('old hard events expire by policy without being deleted', () => {
  const result = assessEventRisk(
    [disclosure('유상증자결정', new Date(now - 4 * 86_400_000).toISOString())],
    coverage,
    now,
  );
  assert.equal(result.status, 'clear');
  assert.equal(result.officialItems.length, 1);
});
