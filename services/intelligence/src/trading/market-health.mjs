export const MARKET_COLLECTION_STALE_MS = 5 * 60_000;

// Receipt freshness is separate from exchange quote freshness or market hours.
// A closed market still has a collector cycle and must not hide a stuck loop.
export function marketCollectionHealth(
  checkedAt,
  { now = Date.now(), startedAt = 0 } = {},
) {
  const receivedAt = Date.parse(checkedAt ?? '');
  const ageMs = Number.isFinite(receivedAt) ? now - receivedAt : null;
  const current =
    ageMs !== null && ageMs >= 0 && ageMs <= MARKET_COLLECTION_STALE_MS;
  const starting = !current && now - startedAt < 180_000;
  return {
    status: current ? 'current' : starting ? 'starting' : 'stale',
    checkedAt: Number.isFinite(receivedAt)
      ? new Date(receivedAt).toISOString()
      : null,
    ageMs,
    maxAgeMs: MARKET_COLLECTION_STALE_MS,
  };
}
