import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWithPolicy, redactUrl } from '../src/lib/http-client.mjs';

test('conditional fetch accepts 304 and retains validators', async () => {
  let requestHeaders;
  const result = await fetchWithPolicy('https://example.com/feed', {
    etag: 'old-tag',
    lastModified: 'Wed, 09 Sep 2026 00:00:00 GMT',
    fetchImpl: async (_url, options) => {
      requestHeaders = options.headers;
      return new Response(null, { status: 304, headers: { etag: 'new-tag' } });
    },
  });
  assert.equal(requestHeaders.get('if-none-match'), 'old-tag');
  assert.equal(result.notModified, true);
  assert.equal(result.etag, 'new-tag');
});

test('retry policy retries a transient status but not a permanent status', async () => {
  let attempts = 0;
  const result = await fetchWithPolicy('https://example.com/feed', {
    retries: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      attempts += 1;
      return attempts === 1
        ? new Response('busy', { status: 503 })
        : new Response('ok', { status: 200 });
    },
  });
  assert.equal(result.body, 'ok');
  assert.equal(attempts, 2);

  await assert.rejects(
    fetchWithPolicy('https://example.com/missing', {
      retries: 3,
      sleep: async () => {},
      fetchImpl: async () => new Response('missing', { status: 404 }),
    }),
    (error) => error.code === 'http_404' && error.retryable === false,
  );
});

test('secret query values are redacted', () => {
  const result = redactUrl(
    'https://example.com/data?crtfc_key=secret&query=ok',
  );
  assert.doesNotMatch(result, /secret/);
  assert.match(result, /%5Bredacted%5D/);
});
