export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin)
    return Response.json(
      { error: '허용되지 않은 요청입니다.' },
      { status: 403 },
    );
  if (!request.headers.get('content-type')?.includes('application/json'))
    return Response.json({ error: 'JSON 요청이 필요합니다.' }, { status: 415 });
  try {
    const body = await request.text();
    if (body.length > 16_384)
      return Response.json({ error: '요청이 너무 큽니다.' }, { status: 413 });
    const base = process.env.INTELLIGENCE_API_URL ?? 'http://127.0.0.1:4010';
    const response = await fetch(
      `${base.replace(/\/$/, '')}/v1/trading/event-evidence`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        cache: 'no-store',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
      },
    );
    return new Response(response.body, {
      status: response.status,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      },
    });
  } catch {
    return Response.json(
      { error: '근거 저장 서버에 연결할 수 없습니다.' },
      { status: 503 },
    );
  }
}
