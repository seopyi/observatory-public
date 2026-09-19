import { ObservatoryApp } from '@/components/observatory/observatory-app';
import { loadDashboardSnapshot } from '@/lib/dashboard-server';

export const dynamic = 'force-dynamic';

export default async function Home() {
  return <ObservatoryApp initialData={await loadDashboardSnapshot()} />;
}
