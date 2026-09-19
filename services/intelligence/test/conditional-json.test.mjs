import test from 'node:test';
import assert from 'node:assert/strict';
import { sendConditionalJson } from '../src/lib/conditional-json.mjs';

function send(payload, { tag, method = 'GET' } = {}) {
  const response = {
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };
  sendConditionalJson(
    { method, headers: { 'if-none-match': tag } },
    response,
    payload,
    'http://localhost:3000',
  );
  return response;
}

test('unchanged views are serialized once and conditional GET carries no body', () => {
  let serializations = 0;
  const view = {
    toJSON() {
      serializations++;
      return { status: '실행 중' };
    },
  };
  const first = send(view);
  assert.equal(first.status, 200);
  assert.equal(first.headers['content-length'], Buffer.byteLength(first.body));
  const unchanged = send(view, { tag: first.headers.etag });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, undefined);
  assert.equal(unchanged.headers['content-length'], undefined);
  assert.equal(serializations, 1);
  assert.equal(
    send(view, { tag: `"other", W/${first.headers.etag}` }).status,
    304,
  );
});

test('changed view is sent and commands always receive their full result', () => {
  const first = send({ status: 'running' });
  const changed = send({ status: 'paused' }, { tag: first.headers.etag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.etag, first.headers.etag);
  const post = send({ status: 'paused' }, { tag: '*', method: 'POST' });
  assert.equal(post.status, 200);
  assert.deepEqual(JSON.parse(post.body), { status: 'paused' });
});
