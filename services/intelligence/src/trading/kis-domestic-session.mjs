// KRX equities: continuous trading 09:00–15:20, closing auction 15:20–15:30.
// The clock alone never proves an open trading day; KIS evidence is also needed.
export function domesticSession(at) {
  const local = new Date(at + 9 * 3_600_000);
  const day = local.toISOString().slice(0, 10);
  const weekday = local.getUTCDay() !== 0 && local.getUTCDay() !== 6;
  const startAt = Date.parse(`${day}T09:00:00+09:00`);
  const auctionAt = Date.parse(`${day}T15:20:00+09:00`);
  const closeAt = Date.parse(`${day}T15:30:00+09:00`);
  return {
    startAt,
    auctionAt,
    closeAt,
    phase:
      !weekday || at < startAt || at >= closeAt
        ? 'closed'
        : at >= auctionAt
          ? 'closing-auction'
          : 'continuous',
    orderAllowed: weekday && at >= startAt && at < closeAt,
  };
}

export function domesticTradingMinuteIsValid(minuteAt, observedAt) {
  const session = domesticSession(observedAt);
  const at =
    typeof minuteAt === 'number' ? minuteAt : Date.parse(minuteAt ?? '');
  if (
    !session.orderAllowed ||
    !Number.isFinite(at) ||
    at < session.startAt ||
    at + 60_000 > observedAt
  )
    return false;
  // The last continuous trade remains evidence during the closing auction.
  // Do not mistake the absence of new trades for a feed outage in this phase.
  return session.phase === 'closing-auction'
    ? at >= session.auctionAt - 180_000 && at < session.closeAt
    : observedAt - at <= 180_000;
}

export function domesticOrderDeadline(createdAt, normalTtlMs) {
  const session = domesticSession(createdAt);
  return session.phase === 'closing-auction'
    ? Math.max(createdAt + normalTtlMs, session.closeAt + 30_000)
    : createdAt + normalTtlMs;
}
