import { createHash } from 'node:crypto';

// Experimental operating bounds, not a KIS commission schedule. The budget
// remains unverified for performance reporting and strategy promotion.
export const PAPER_BUDGET_POLICY = 'kis-us-small-budget-gap-v2';
const cents = (n) => Math.round(n * 100) / 100;

function eligible(book, accountId) {
  const experiment = book.usExperiment;
  const observation = book.observations?.[accountId];
  return (
    book.environment === 'paper' &&
    book.liveExecution === false &&
    book.readiness?.adapterId === 'kis-paper-v1' &&
    accountId === 'paper-usd' &&
    observation?.cashBasis === 'paper-buying-power' &&
    experiment?.enabled === true &&
    experiment.maximumSharesPerOrder === 1 &&
    experiment.config?.maxPositions > 0 &&
    experiment.config?.maxPositions <= 2 &&
    observation.positions.length <= 2 &&
    observation.positions.every((p) => p.quantity > 0 && p.quantity <= 1) &&
    !book.orders.some((o) => o.accountId === accountId && o.state === 'unknown')
  );
}

function ledger(book, accountId) {
  const orders = new Map(
    book.orders
      .filter((o) => o.accountId === accountId)
      .map((o) => [o.clientOrderId, o]),
  );
  const fills = book.executions.filter((f) => orders.has(f.clientOrderId));
  const acknowledged = [...orders.values()].filter(
    (o) => o.brokerOrderId && o.state !== 'rejected',
  );
  const filledNotional = fills.reduce(
    (sum, f) => sum + f.quantity * f.price,
    0,
  );
  const acknowledgedNotional = acknowledged.reduce(
    (sum, o) => sum + o.quantity * o.limitPrice,
    0,
  );
  const notional = Math.max(filledNotional, acknowledgedNotional);
  const openOrderIds = acknowledged
    .filter((o) =>
      ['accepted', 'partially_filled', 'cancel_pending'].includes(o.state),
    )
    .map((o) => o.clientOrderId);
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        book.accountBaselines?.[accountId]?.establishedAt,
        acknowledged
          .map((o) => [
            o.clientOrderId,
            o.brokerOrderId,
            o.quantity,
            o.limitPrice,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        fills
          .map((f) => [
            f.executionId,
            f.clientOrderId,
            f.quantity,
            f.price,
            f.fee,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ]),
    )
    .digest('hex');
  return {
    notional,
    filledNotional,
    acknowledgedNotional,
    fingerprint,
    openOrderIds,
  };
}

export function reviewPaperBuyingPower(book, input, differences, at) {
  if (eligible(book, input.accountId) && differences.length === 0) {
    book.paperBudgetReviews ??= {};
    book.paperBudgetReviews[input.accountId] = {
      accepted: {
        ...ledger(book, input.accountId),
        amount: 0,
        at: new Date(at).toISOString(),
      },
      candidate: null,
    };
    return null;
  }
  if (
    !eligible(book, input.accountId) ||
    differences.length !== 1 ||
    differences[0].kind !== 'cash'
  )
    return null;
  const observedAt = Date.parse(book.observations[input.accountId].observedAt);
  if (
    !Number.isFinite(observedAt) ||
    observedAt > at ||
    at - observedAt > 120_000
  )
    return null;
  const amount = cents(differences[0].internal - differences[0].broker);
  const baseline = book.accountBaselines[input.accountId];
  const limit = Math.min(100, Number(baseline?.cash) * 0.001);
  const current = ledger(book, input.accountId);
  if (
    !(
      amount > 0 &&
      amount <= limit &&
      current.notional > 0 &&
      amount <= cents(current.notional * 0.02)
    )
  )
    return null;
  book.paperBudgetReviews ??= {};
  const review = book.paperBudgetReviews[input.accountId] ?? {
    accepted: null,
    candidate: null,
  };
  const accepted = review.accepted;
  const sameLedger = accepted?.fingerprint === current.fingerprint;
  const unchanged = sameLedger && accepted.amount === amount;
  // A previously confirmed positive gap may shrink on an identical ledger.
  // This spends none of the already accepted bound and still needs three new
  // observations. It cannot authorize a new debit or classify the gap as fees.
  const reducedAcceptedGap = sameLedger && accepted.amount > amount;
  const deltaNotional = Math.max(
    current.filledNotional - (accepted?.filledNotional ?? 0),
    current.acknowledgedNotional - (accepted?.acknowledgedNotional ?? 0),
  );
  const deltaAmount = amount - (accepted?.amount ?? 0);
  const cancelledNotional = (accepted?.openOrderIds ?? []).reduce((sum, id) => {
    const order = book.orders.find((o) => o.clientOrderId === id);
    return (
      sum +
      (order?.state === 'cancelled' ? order.quantity * order.limitPrice : 0)
    );
  }, 0);
  // New debits need acknowledged orders or verified fills. A smaller gap
  // needs the identical accepted ledger or a confirmed cancellation.
  if (
    !unchanged &&
    !(
      reducedAcceptedGap ||
      (deltaNotional > 0 &&
        Math.abs(deltaAmount) <= cents(Math.min(25, deltaNotional * 0.02))) ||
      (deltaAmount < 0 &&
        cancelledNotional > 0 &&
        -deltaAmount <= cents(Math.min(25, cancelledNotional * 0.02)))
    )
  )
    return null;
  let confirmed = unchanged;
  if (!unchanged) {
    let candidate = review.candidate;
    if (
      candidate?.fingerprint !== current.fingerprint ||
      candidate.amount !== amount ||
      observedAt - candidate.lastAt > 120_000
    )
      candidate = {
        ...current,
        amount,
        count: 0,
        firstAt: observedAt,
        lastAt: null,
      };
    if (candidate.lastAt === null || observedAt - candidate.lastAt >= 10_000) {
      candidate.count += 1;
      candidate.lastAt = observedAt;
    }
    review.candidate = candidate;
    confirmed =
      candidate.count >= 3 && observedAt - candidate.firstAt >= 20_000;
    if (confirmed) {
      review.accepted = {
        ...current,
        amount,
        at: new Date(observedAt).toISOString(),
      };
      review.candidate = null;
    }
  }
  book.paperBudgetReviews[input.accountId] = review;
  return {
    policy: PAPER_BUDGET_POLICY,
    amount,
    limit,
    confirmed,
    confirmations: confirmed ? 3 : review.candidate.count,
    reason: `주문가능금액 차이 ${amount.toFixed(2)} USD · 비용·예약금 구분 확인 중`,
  };
}

export function brokerReconciliationAllowsTrading(book, accountId) {
  const result = book.reconciliation?.[accountId];
  if (result?.status === 'matched') return true;
  if (
    result?.status !== 'operational' ||
    result.cashReview?.policy !== PAPER_BUDGET_POLICY ||
    result.cashReview.confirmed !== true ||
    !eligible(book, accountId)
  )
    return false;
  const accepted = book.paperBudgetReviews?.[accountId]?.accepted;
  return (
    accepted?.amount > 0 &&
    accepted.amount <=
      Math.min(100, Number(book.accountBaselines?.[accountId]?.cash) * 0.001) &&
    accepted?.fingerprint === ledger(book, accountId).fingerprint &&
    accepted.amount === result.cashReview.amount
  );
}
