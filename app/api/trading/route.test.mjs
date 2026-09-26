import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET, POST } from './route.ts';

test('GET forwards the validator and returns an empty 304 with cache headers', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/v1/trading'));
    assert.equal(options.headers.get('if-none-match'), '"revision-7"');
    assert.equal(options.method, 'GET');
    return new Response(null, {
      status: 304,
      headers: { etag: '"revision-7"', 'cache-control': 'private, no-cache' },
    });
  });
  const response = await GET(
    new Request('http://localhost:3000/api/trading', {
      headers: { 'if-none-match': '"revision-7"' },
    }),
  );
  assert.equal(response.status, 304);
  assert.equal(response.headers.get('etag'), '"revision-7"');
  assert.equal(response.headers.get('cache-control'), 'private, no-cache');
  assert.equal(response.body, null);
});

test('GET streams the original bytes without parsing or reserializing JSON', async (t) => {
  const body = '{ "value": 9007199254740993, "label": "시세" }\n';
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(url.endsWith('/v1/trading?mode=simulation'));
    return new Response(body, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        etag: '"revision-8"',
        vary: 'Accept-Encoding',
      },
    });
  });
  const response = await GET(
    new Request('http://localhost:3000/api/trading?mode=simulation'),
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), body);
  assert.equal(response.headers.get('etag'), '"revision-8"');
  assert.equal(response.headers.get('vary'), 'Accept-Encoding');
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('POST forwards the command once without sending a read validator', async (t) => {
  const command = JSON.stringify({
    action: 'pause',
    requestId: 'test-command',
  });
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    async (_url, options) => {
      assert.equal(options.method, 'POST');
      assert.equal(options.body, command);
      assert.equal(options.headers.get('content-type'), 'application/json');
      assert.equal(options.headers.get('if-none-match'), null);
      return Response.json({ status: 'paused' });
    },
  );
  const response = await POST(
    new Request('http://localhost:3000/api/trading', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        'if-none-match': '"old-revision"',
      },
      body: command,
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'paused' });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('POST preserves review decision fields byte-for-byte', async (t) => {
  const command = JSON.stringify({
    action: 'review',
    requestId: '123e4567-e89b-42d3-a456-426614174000',
    recommendationId: 'market:recommendation:TEST:2026-09-26:breakout',
    verdict: 'hold',
    note: '분봉 추가 확인',
  });
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.body, command);
    return Response.json({ recommendations: [] });
  });
  const response = await POST(
    new Request('http://localhost:3000/api/trading', {
      method: 'POST',
      headers: {
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
      },
      body: command,
    }),
  );
  assert.equal(response.status, 200);
});

test('invalid commands never reach the backend', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('must not call backend');
  });
  for (const [headers, body, status] of [
    [
      {
        origin: 'http://another-site.test',
        'content-type': 'application/json',
      },
      '{}',
      403,
    ],
    [{ 'content-type': 'text/plain' }, '{}', 415],
    [{ 'content-type': 'application/json' }, ' '.repeat(16_385), 413],
  ]) {
    const response = await POST(
      new Request('http://localhost:3000/api/trading', {
        method: 'POST',
        headers,
        body,
      }),
    );
    assert.equal(response.status, status);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('client cancellation propagates to the backend request', async (t) => {
  const controller = new AbortController();
  let upstreamSignal;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    upstreamSignal = options.signal;
    return Response.json({ status: 'running' });
  });
  await GET(
    new Request('http://localhost:3000/api/trading', {
      signal: controller.signal,
    }),
  );
  assert.equal(upstreamSignal.aborted, false);
  controller.abort();
  assert.equal(upstreamSignal.aborted, true);
});

test('connection failures return the existing service-unavailable response', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('connection refused');
  });
  const response = await GET(new Request('http://localhost:3000/api/trading'));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match((await response.json()).error, /서버에 연결/);
});
