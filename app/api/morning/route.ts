import { applyMorningAction, loadMorningSnapshot } from '@/lib/morning-server';

export const dynamic = 'force-dynamic';

function localRequest(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  return (
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    request.headers.get('sec-fetch-site') !== 'cross-site' &&
    (!origin || origin === url.origin)
  );
}

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

export async function GET(request: Request) {
  if (!localRequest(request)) return json({ ok: false }, 403);
  try {
    return json(await loadMorningSnapshot());
  } catch {
    return json({ ok: false }, 503);
  }
}

export async function POST(request: Request) {
  if (!localRequest(request)) return json({ ok: false }, 403);
  if (
    request.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    return json({ ok: false }, 415);
  }
  try {
    const status = await applyMorningAction(
      await request.json().catch(() => null),
    );
    return json({ ok: status === 200 }, status);
  } catch {
    return json({ ok: false }, 503);
  }
}
