export async function GET() {
  const collectorUrl =
    process.env.INTELLIGENCE_API_URL?.replace(/\/$/, '') ??
    'http://127.0.0.1:4010';
  let collector: 'connected' | 'unavailable' = 'unavailable';
  try {
    const response = await fetch(`${collectorUrl}/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    collector = response.ok ? 'connected' : 'unavailable';
  } catch {
    collector = 'unavailable';
  }

  return Response.json({
    ok: true,
    service: 'world-observatory-web',
    mode: collector === 'connected' ? 'live-data-ready' : 'collector-offline',
    collector,
    checkedAt: new Date().toISOString(),
  });
}
