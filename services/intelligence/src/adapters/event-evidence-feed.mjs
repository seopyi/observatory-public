import {
  saveEventEvidence,
  validateEventEvidence,
} from '../trading/event-intelligence-store.mjs';

// A user-configured/licensed provider supplies snapshots using the same schema
// as reviewed inputs. All bundles validate before any of the batch is saved.
export async function collectEventEvidenceFeed({ pool, fetchPage }, url) {
  const response = await fetchPage(url);
  const payload = JSON.parse(response.body);
  const rows = payload.evidence;
  if (!Array.isArray(rows) || rows.length > 100)
    throw new Error('Evidence feed must contain at most 100 bundles');
  const now = Date.now();
  for (const row of rows) validateEventEvidence(row, now);
  for (const row of rows) await saveEventEvidence(pool, row, now);
  return { response, parsed: { items: [], events: [], metrics: [] } };
}
