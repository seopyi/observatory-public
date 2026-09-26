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

test('old hard events expire by policy without being deleted', () => {
  const result = assessEventRisk(
    [disclosure('유상증자결정', new Date(now - 4 * 86_400_000).toISOString())],
    coverage,
    now,
  );
  assert.equal(result.status, 'clear');
  assert.equal(result.officialItems.length, 1);
});
