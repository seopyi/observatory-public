export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const input = new URL(request.url).searchParams,
      query = new URLSearchParams();
    for (const key of ['q', 'market', 'page'])
      if (input.has(key)) query.set(key, input.get(key)!.slice(0, 80));
    const base = process.env.INTELLIGENCE_API_URL ?? 'http://127.0.0.1:4010';
    const response = await fetch(
      `${base.replace(/\/$/, '')}/v1/trading/universe?${query}`,
      { cache: 'no-store', signal: AbortSignal.timeout(6000) },
    );
    return Response.json(await response.json(), {
      status: response.status,
      headers: { 'cache-control': 'no-store' },
    });
  } catch {
    return Response.json(
      { error: '전체 종목 목록에 연결할 수 없습니다.' },
      { status: 503 },
    );
  }
}
