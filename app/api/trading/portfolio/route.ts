export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const base = (
      process.env.INTELLIGENCE_API_URL ?? 'http://127.0.0.1:4010'
    ).replace(/\/$/, '');
    const etag = request.headers.get('if-none-match');
    const response = await fetch(`${base}/v1/trading/portfolio`, {
      headers: etag ? { 'if-none-match': etag } : {},
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
    });
    const headers = new Headers();
    for (const name of ['content-type', 'cache-control', 'etag', 'vary']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.status === 304 ? null : response.body, {
      status: response.status,
      headers,
    });
  } catch {
    return Response.json(
      { error: '계좌 정보를 불러오지 못했습니다. 잠시 후 다시 연결합니다.' },
      { status: 503 },
    );
  }
}
