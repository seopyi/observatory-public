export const dynamic = 'force-dynamic';

async function proxy(request: Request) {
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) {
      return Response.json(
        { error: '허용되지 않은 요청입니다.' },
        { status: 403 },
      );
    }
    if (!request.headers.get('content-type')?.includes('application/json')) {
      return Response.json(
        { error: 'JSON 요청이 필요합니다.' },
        { status: 415 },
      );
    }
  }
  try {
    const base = process.env.INTELLIGENCE_API_URL ?? 'http://127.0.0.1:4010';
    const body = request.method === 'POST' ? await request.text() : undefined;
    if (body && body.length > 16_384) {
      return Response.json({ error: '요청이 너무 큽니다.' }, { status: 413 });
    }
    // The archived simulation is read-only, and the backend enforces that on
    // the query it receives. Dropping the query on POST would send a command
    // meant for the archive to the live account instead.
    const archiveQuery =
      new URL(request.url).searchParams.get('mode') === 'simulation'
        ? '?mode=simulation'
        : '';
    const headers = new Headers({ accept: 'application/json' });
    if (request.method === 'POST') {
      headers.set('content-type', 'application/json');
    } else {
      const etag = request.headers.get('if-none-match');
      if (etag) headers.set('if-none-match', etag);
    }
    const response = await fetch(
      `${base.replace(/\/$/, '')}/v1/trading${archiveQuery}`,
      {
        method: request.method,
        headers,
        body,
        cache: 'no-store',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(6_000)]),
      },
    );
    const responseHeaders = new Headers();
    for (const name of ['content-type', 'cache-control', 'etag', 'vary']) {
      const value = response.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    if (!responseHeaders.has('cache-control')) {
      responseHeaders.set('cache-control', 'no-store');
    }
    return new Response(response.status === 304 ? null : response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  } catch {
    return Response.json(
      {
        error:
          '모의매매 서버에 연결할 수 없습니다. 서버가 실행 중인지 확인해 주세요.',
      },
      {
        status: 503,
        headers: { 'cache-control': 'no-store' },
      },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
