import { ObservatoryApp } from '@/components/observatory/observatory-app';
import { createDashboardSnapshot } from '@/lib/observatory';

export default function Home() {
  return <ObservatoryApp initialData={createDashboardSnapshot()} />;
}
