import assert from 'node:assert/strict';
import test from 'node:test';
import { safeSourceUrl, sourceRegistry } from '../src/sources.mjs';

test('keyless sources are enabled and credential sources explain configuration', () => {
  const sources = sourceRegistry({});
  for (const id of [
    'aws-whats-new',
    'github-changelog',
    'openai-news',
    'kisa-security',
    'cisa-kev',
    'kcmi-seminars',
    'coex-events',
    'setec-events',
    'fred-sp500',
    'fred-nasdaq-composite',
    'us-treasury-10y',
    'bea-economic-calendar',
    'fed-fomc-calendar',
    'bok-mpb-calendar',
    'ecb-policy-calendar',
  ]) {
    assert.equal(sources.find((source) => source.id === id)?.enabled, true);
  }
  assert.equal(
    sources.find((source) => source.id === 'opendart-disclosures')?.enabled,
    false,
  );
  assert.equal(
    sources.find((source) => source.id === 'krx-index')?.enabled,
    false,
  );
});

test('source registry ids are unique and public sources use HTTPS', () => {
  const sources = sourceRegistry({});
  assert.equal(
    new Set(sources.map((source) => source.id)).size,
    sources.length,
  );
  for (const source of sources) {
    assert.match(source.url, /^https:\/\//);
    assert.ok(source.interval >= 60);
    assert.ok(source.parserVersion);
  }
});

test('FRED adapters map every series to a distinct metric key', () => {
  const fred = sourceRegistry({}).filter(
    (source) => source.adapter === 'fred-series',
  );
  const metricKeys = fred.map((source) => {
    const seriesId = source.allowedFields[1];
    return source.parse(`observation_date,${seriesId}\n2026-09-01,1`).metrics[0]
      .key;
  });
  assert.equal(fred.length, 12);
  assert.equal(new Set(metricKeys).size, fred.length);
});

test('registered source URL never exposes a DART key', () => {
  const source = sourceRegistry({ DART_API_KEY: 'very-secret-key' }).find(
    (candidate) => candidate.id === 'opendart-disclosures',
  );
  assert.equal(source.enabled, true);
  assert.doesNotMatch(safeSourceUrl(source), /very-secret-key/);
});
