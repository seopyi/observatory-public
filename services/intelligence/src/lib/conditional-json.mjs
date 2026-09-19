import { createHash } from 'node:crypto';

const representations = new WeakMap();

export function sendConditionalJson(request, response, payload, origin) {
  let representation = representations.get(payload);
  if (!representation) {
    const body = JSON.stringify(payload);
    representation = {
      body,
      length: Buffer.byteLength(body),
      etag: `"${createHash('sha256').update(body).digest('hex')}"`,
    };
    representations.set(payload, representation);
  }
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-cache',
    'access-control-allow-origin': origin,
    'access-control-expose-headers': 'ETag',
    vary: 'Origin',
    etag: representation.etag,
  };
  const candidates = String(request.headers['if-none-match'] ?? '')
    .split(',').map((value) => value.trim().replace(/^W\//, ''));
  if (request.method === 'GET' &&
      (candidates.includes('*') || candidates.includes(representation.etag))) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': representation.length });
  response.end(representation.body);
}
