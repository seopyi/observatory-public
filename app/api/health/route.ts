export async function GET() {
  return Response.json({
    ok: true,
    service: 'world-observatory-web',
    mode: 'representative',
    checkedAt: new Date().toISOString(),
  });
}
