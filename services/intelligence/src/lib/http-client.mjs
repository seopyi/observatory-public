const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const SECRET_QUERY_KEY = /(api[-_]?key|auth|token|secret|crtfc_key)/i;

export class FetchPolicyError extends Error {
  constructor(message, { code = 'fetch_failed', status = null, retryable = false } = {}) {
    super(message);
    this.name = 'FetchPolicyError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export function redactUrl(value) {
  try {
    const url = new URL(value);
    for (const key of [...url.searchParams.keys()]) {
      if (SECRET_QUERY_KEY.test(key)) url.searchParams.set(key, '[redacted]');
    }
    return url.toString();
  } catch {
    return '[invalid-url]';
  }
}

function retryDelay(response, attempt) {
  const retryAfter = response?.headers?.get?.('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(30_000, Math.max(0, seconds * 1_000));
    const at = new Date(retryAfter).getTime();
    if (Number.isFinite(at)) return Math.min(30_000, Math.max(0, at - Date.now()));
  }
  return Math.min(10_000, 500 * 2 ** attempt + Math.floor(Math.random() * 200));
}

const defaultSleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function fetchWithPolicy(
  url,
  {
    fetchImpl = globalThis.fetch,
    sleep = defaultSleep,
    timeoutMs = 12_000,
    retries = 2,
    maxBytes = 6 * 1024 * 1024,
    userAgent = 'PersonalWorldObservatory/0.1 (+local-metadata-collector)',
    etag,
    lastModified,
    headers = {},
    responseType = 'text',
  } = {},
) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new FetchPolicyError('Only HTTP(S) sources are supported.', {
      code: 'unsupported_protocol',
    });
  }

  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has('accept')) {
    requestHeaders.set(
      'accept',
      'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.1',
    );
  }
  if (!requestHeaders.has('user-agent')) requestHeaders.set('user-agent', userAgent);
  if (etag) requestHeaders.set('if-none-match', etag);
  if (lastModified) requestHeaders.set('if-modified-since', lastModified);

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(parsed, {
        method: 'GET',
        headers: requestHeaders,
        redirect: 'follow',
        signal: controller.signal,
      });

      if (response.status === 304) {
        return {
          notModified: true,
          status: 304,
          body: null,
          bytes: 0,
          etag: response.headers.get('etag') ?? etag ?? null,
          lastModified: response.headers.get('last-modified') ?? lastModified ?? null,
          contentType: response.headers.get('content-type'),
        };
      }

      if (!response.ok) {
        throw new FetchPolicyError(
          `Source returned HTTP ${response.status}: ${redactUrl(parsed.toString())}`,
          {
            code: `http_${response.status}`,
            status: response.status,
            retryable: RETRYABLE_STATUS.has(response.status),
          },
        );
      }

      const advertisedLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(advertisedLength) && advertisedLength > maxBytes) {
        throw new FetchPolicyError('Source response exceeded the configured size limit.', {
          code: 'response_too_large',
        });
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        throw new FetchPolicyError('Source response exceeded the configured size limit.', {
          code: 'response_too_large',
        });
      }

      return {
        notModified: false,
        status: response.status,
        body: responseType === 'binary' ? new Uint8Array(buffer) : new TextDecoder('utf-8', { fatal: false }).decode(buffer),
        bytes: buffer.byteLength,
        etag: response.headers.get('etag'),
        lastModified: response.headers.get('last-modified'),
        contentType: response.headers.get('content-type'),
      };
    } catch (error) {
      const normalized =
        error instanceof FetchPolicyError
          ? error
          : new FetchPolicyError(
              controller.signal.aborted ? 'Source request timed out.' : 'Source request failed.',
              {
                code: controller.signal.aborted ? 'fetch_timeout' : 'network_error',
                retryable: true,
              },
            );
      lastError = normalized;
      if (!normalized.retryable || attempt >= retries) throw normalized;
      await sleep(retryDelay(response, attempt));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}
