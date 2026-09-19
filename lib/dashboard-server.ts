import {
  createLiveDashboardSnapshot,
  createOfflineDashboardSnapshot,
  type CollectorSnapshot,
} from '@/lib/live-observatory';

const DEFAULT_COLLECTOR_URL = 'http://127.0.0.1:4010';

export async function loadDashboardSnapshot() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const baseUrl =
      process.env.INTELLIGENCE_API_URL?.replace(/\/$/, '') ??
      DEFAULT_COLLECTOR_URL;
    const response = await fetch(`${baseUrl}/v1/snapshot`, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`collector returned ${response.status}`);
    const payload = (await response.json()) as CollectorSnapshot;
    return createLiveDashboardSnapshot(payload);
  } catch {
    return createOfflineDashboardSnapshot();
  } finally {
    clearTimeout(timeout);
  }
}
