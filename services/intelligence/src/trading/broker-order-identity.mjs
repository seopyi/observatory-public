// KIS submits zero-padded order numbers and can omit those zeros in inquiry
// responses. Keep the raw number for broker requests; normalize comparisons
// as strings so large identifiers never lose precision.
export function brokerOrderIdKey(value) {
  const id = String(value ?? '').trim();
  return /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, '') : id;
}

export function sameBrokerOrderId(left, right) {
  const key = brokerOrderIdKey(left);
  return Boolean(key) && key === brokerOrderIdKey(right);
}

const symbolKey = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\.(KS|KQ)$/, '');

export function brokerObservationMatchesOrder(observed, order) {
  if (!sameBrokerOrderId(observed.brokerOrderId, order.brokerOrderId))
    return false;
  if (observed.symbol && symbolKey(observed.symbol) !== symbolKey(order.symbol))
    return false;
  if (observed.side && observed.side !== order.side) return false;
  // Daily order numbers can recur. The broker's explicit order timestamp must
  // identify this submission, rather than an older order with the same number.
  const reported = Date.parse(observed.orderAt ?? '');
  const created = Date.parse(order.createdAt ?? '');
  return (
    !Number.isFinite(reported) ||
    !Number.isFinite(created) ||
    Math.abs(reported - created) <= 5 * 60_000
  );
}
