import { sameBrokerOrderId } from './broker-order-identity.mjs';
import { KIS_PAPER_API_CONTRACT } from './kis-paper-adapter.mjs';

const routingReadPaths = {
  'paper-krw': {
    balance: KIS_PAPER_API_CONTRACT.balance.KR.path,
    quote: KIS_PAPER_API_CONTRACT.quote.KR.path,
  },
  'paper-usd': { quote: KIS_PAPER_API_CONTRACT.quote.US.path },
};

// System transport failures may recover only after fresh independent evidence.
// Business/account discrepancies, operator stops and loss stops stay durable.
export function recoverablePaperTransportStop(stop) {
  if (!['system', 'account'].includes(stop?.scope) || stop.actor !== 'system')
    return false;
  const d = stop.diagnostics;
  if (stop.reason === 'broker paper 연결이 끊겼습니다.')
    return d?.brokerConnected === false;
  const transient = (code) =>
    [
      'KIS_TRANSPORT',
      'KIS_HTTP_ERROR',
      'KIS_INVALID_RESPONSE',
      'BROKER_ACCOUNT_DEADLINE',
      'KIS_ACCOUNT_SNAPSHOT_INCOMPLETE',
      // KIS official error catalogue: read-session connection failure.
      // This never authorizes retrying an order/cancel POST.
      'OPSQ1002',
    ].includes(code);
  if (
    /^broker paper 계좌 읽기가 \d+회 연속 중단됐습니다\.$/.test(stop.reason)
  ) {
    const account = d?.accounts?.[stop.id];
    const readPath = routingReadPaths[stop.id]?.[d?.stage];
    // A gateway routing failure qualifies only on the expected read endpoint.
    const routingReadFailure =
      stop.scope === 'account' &&
      d?.accountErrorCode === 'EGW00300' &&
      account?.readReady === false &&
      account.stage === d.stage &&
      account.errorCode === 'EGW00300' &&
      typeof readPath === 'string' &&
      account.requestPath === readPath;
    return (
      d?.accountReadReady === false &&
      (transient(d.accountErrorCode) || routingReadFailure)
    );
  }
  return (
    stop.reason === '승인된 거래용 시세가 중단됐습니다.' &&
    d?.approvedMarketData === false &&
    transient(d.marketDataErrorCode)
  );
}

// A cancellation can race a fill. Recover the stop only when the exact order
// named by it was subsequently resolved by official full-fill evidence.
// Rejected/cancelled orders and inferred absence are deliberately insufficient.
export function resolvedPaperOrderStop(book, stop, now = Date.now()) {
  if (stop?.scope !== 'account' || stop.actor !== 'system') return false;
  const id = /^원인 불명 주문 (\S+)$/.exec(stop.reason ?? '')?.[1];
  const order = book.orders?.find((o) => o.clientOrderId === id);
  const engaged = Date.parse(stop.engagedAt ?? '');
  if (
    !id ||
    !Number.isFinite(engaged) ||
    !order ||
    order.accountId !== stop.id ||
    order.state !== 'filled' ||
    !(order.quantity > 0) ||
    order.filledQuantity !== order.quantity ||
    order.remainingQuantity !== 0 ||
    !order.brokerOrderId
  )
    return false;
  if (
    !order.history?.some(
      (h) => h.to === 'unknown' && Date.parse(h.at) === engaged,
    ) ||
    !order.history.some(
      (h) =>
        h.from === 'unknown' &&
        h.to === 'filled' &&
        Date.parse(h.at) > engaged &&
        Date.parse(h.at) <= now,
    )
  )
    return false;
  const fills = book.executions.filter((f) => f.clientOrderId === id);
  const ids = new Set(fills.map((f) => f.executionId));
  return (
    fills.length > 0 &&
    ids.size === fills.length &&
    fills.every(
      (f) =>
        f.executionId &&
        f.sourceExecutionId &&
        sameBrokerOrderId(f.brokerOrderId, order.brokerOrderId) &&
        f.observationTimePolicy === 'kis-execution-receipt-v2' &&
        f.quantity > 0 &&
        Number.isFinite(f.quantity) &&
        Date.parse(f.at) <= now,
    ) &&
    fills.some((f) => Date.parse(f.at) > engaged) &&
    Math.abs(fills.reduce((n, f) => n + f.quantity, 0) - order.quantity) < 1e-9
  );
}
