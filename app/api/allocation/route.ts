export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const amount = Number(new URL(request.url).searchParams.get('amount'));
    const query = new URLSearchParams();
    if (Number.isFinite(amount) && amount > 0)
      query.set('amount', String(Math.round(amount)));
    const base = process.env.INTELLIGENCE_API_URL ?? 'http://127.0.0.1:4010';
    const response = await fetch(
      `${base.replace(/\/$/, '')}/v1/allocation?${query}`,
      { cache: 'no-store', signal: AbortSignal.timeout(8000) },
    );
    return Response.json(await response.json(), {
      status: response.status,
      headers: { 'cache-control': 'no-store' },
    });
  } catch {
    return Response.json(
      { error: '배분 계좌 자료에 연결할 수 없습니다.' },
      { status: 503 },
    );
  }
}
