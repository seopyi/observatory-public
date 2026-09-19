import { loadDashboardSnapshot } from '@/lib/dashboard-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const snapshot = await loadDashboardSnapshot();
  return Response.json(snapshot, {
    headers: {
      'cache-control': 'no-store',
      'x-observatory-mode': snapshot.mode,
    },
  });
}
