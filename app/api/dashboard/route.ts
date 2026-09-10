import { createDashboardSnapshot } from '@/lib/observatory';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json(createDashboardSnapshot(), {
    headers: {
      'cache-control': 'no-store',
      'x-observatory-mode': 'representative',
    },
  });
}
