import { krxTickSize } from './price-limits.mjs';

/**
 * The permanent portfolio (docs/allocation-study-2026-09-29.md, rule A4) run on
 * the KIS paper account with real order flow. The study held US ETFs in won;
 * here each quarter is a Korean-listed, currency-unhedged ETF so a small book
 * can be held in whole shares without exchanging currency.
 *
 * The allocation shares the paper account with the stock-strategy boundary, so
 * its orders go through the same broker book (same idempotency keys, state
 * machine and reconciliation). What belongs to the allocation is only what its
 * own orders filled; nothing is inferred from the account balance.
 */
export const ALLOCATION_BROKER = Object.freeze({
  policy: 'allocation-broker-v1',
  rule: 'A4',
  strategyId: 'allocation-a4',
  accountId: 'paper-krw',
  // The money the allocation may ever put in. Sale proceeds can be reinvested;
  // nothing beyond this is drawn from the rest of the account.
  budgetKrw: 1_000_000,
  // Drift smaller than this share of the book is left alone.
  rebalanceBand: 0.02,
  sleeves: Object.freeze([
    Object.freeze({
      model: 'SPY',
      symbol: '360750.KS',
      name: 'TIGER 미국S&P500',
      weight: 0.25,
    }),
    Object.freeze({
      model: 'TLT',
      symbol: '476760.KS',
      name: 'ACE 미국30년국채액티브',
      weight: 0.25,
    }),
    Object.freeze({
      model: 'GLD',
      symbol: '411060.KS',
      name: 'ACE KRX금현물',
      weight: 0.25,
    }),
    Object.freeze({
      model: 'CASH',
      symbol: '357870.KS',
      name: 'TIGER CD금리투자KIS(합성)',
      weight: 0.25,
    }),
  ]),
});

const OPEN_STATES = new Set([
  'planned',
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const code = (symbol) => String(symbol ?? '').slice(0, 6);
const finitePositive = (value) => Number.isFinite(value) && value > 0;

/**
 * What the allocation owns, rebuilt from its own fills in the broker book.
 * Account-level settlement costs are not attributed here; Korean ETF sales
 * carry no transaction tax, so what is left out is the broker commission.
 */
export function allocationHoldings(
  book,
  {
    strategyId = ALLOCATION_BROKER.strategyId,
    budget = ALLOCATION_BROKER.budgetKrw,
  } = {},
) {
  const orders = (book?.orders ?? []).filter(
    (order) => order.strategyId === strategyId,
  );
  const byId = new Map(orders.map((order) => [order.clientOrderId, order]));
  const quantities = new Map();
  let cash = budget;
  let bought = 0;
  let sold = 0;
  let fees = 0;
  for (const fill of book?.executions ?? []) {
    const order = byId.get(fill.clientOrderId);
    if (!order) continue;
    const notional = Number(fill.quantity) * Number(fill.price);
    const fee = Number(fill.fee ?? 0);
    const key = code(order.symbol);
    const direction = order.side === 'buy' ? 1 : -1;
    quantities.set(
      key,
      (quantities.get(key) ?? 0) + direction * Number(fill.quantity),
    );
    if (order.side === 'buy') {
      cash -= notional + fee;
      bought += notional;
    } else {
      cash += notional - fee;
      sold += notional;
    }
    fees += fee;
  }
  return {
    strategyId,
    budget,
    cash,
    bought,
    sold,
    fees,
    positions: Object.fromEntries(
      [...quantities].filter(([, quantity]) => Math.abs(quantity) > 1e-9),
    ),
    openOrders: orders
      .filter((order) => OPEN_STATES.has(order.state))
      .map((order) => ({
        clientOrderId: order.clientOrderId,
        symbol: order.symbol,
        side: order.side,
        state: order.state,
        remainingQuantity: order.remainingQuantity,
      })),
    orderCount: orders.length,
  };
}

/** A limit that is a valid KRX price and never worse than the quote allows. */
export function allocationLimitPrice(side, price) {
  if (!finitePositive(price)) return null;
  // Stock ticks are multiples of the 5-won ETF tick, so they are valid ETF
  // prices; rounding toward the quote's far side keeps the order marketable.
  const tick = krxTickSize(price);
  return side === 'buy'
    ? Math.ceil(price / tick - 1e-9) * tick
    : Math.floor(price / tick + 1e-9) * tick;
}

/**
 * Orders that bring the allocation back to its target weights at the given
 * quotes. Sells come first; buys spend only the allocation's own cash, which
 * started at the budget. Whole shares, then the leftover cash goes a share at a
 * time to the sleeve furthest under target while that narrows the gap.
 */
export function planAllocationRebalance({
  sleeves = ALLOCATION_BROKER.sleeves,
  holdings,
  quotes,
  band = ALLOCATION_BROKER.rebalanceBand,
  phase = 'all',
}) {
  const blockers = [];
  if (holdings.openOrders?.length)
    blockers.push('배분 계좌에 끝나지 않은 주문이 있어 새 주문을 만들지 않습니다.');
  const weightSum = sleeves.reduce((sum, sleeve) => sum + sleeve.weight, 0);
  if (Math.abs(weightSum - 1) > 1e-9)
    blockers.push('목표 비중의 합이 100%가 아닙니다.');
  const lines = sleeves.map((sleeve) => {
    const price = quotes[code(sleeve.symbol)]?.price;
    const quantity = holdings.positions[code(sleeve.symbol)] ?? 0;
    return {
      ...sleeve,
      price,
      quantity,
      value: finitePositive(price) ? quantity * price : null,
    };
  });
  for (const line of lines)
    if (!finitePositive(line.price))
      blockers.push(`${line.name} 거래용 시세가 없습니다.`);
  for (const [symbol, quantity] of Object.entries(holdings.positions))
    if (!lines.some((line) => code(line.symbol) === symbol) && quantity !== 0)
      blockers.push(`배분 대상이 아닌 보유 ${symbol}가 배분 원장에 있습니다.`);
  if (!Number.isFinite(holdings.cash) || holdings.cash < -1)
    blockers.push('배분 현금이 음수입니다. 원장을 먼저 확인해야 합니다.');
  if (blockers.length) return { blockers, orders: [], lines };

  const invested = lines.reduce((sum, line) => sum + line.value, 0);
  const total = holdings.cash + invested;
  for (const line of lines) {
    line.targetValue = line.weight * total;
    line.drift = total > 0 ? (line.value - line.targetValue) / total : 0;
  }
  const orders = [];
  let cash = holdings.cash;

  if (phase !== 'buy')
    for (const line of lines) {
      if (!(line.drift > band)) continue;
      const limitPrice = allocationLimitPrice('sell', line.price);
      const quantity = Math.min(
        line.quantity,
        Math.floor((line.value - line.targetValue) / line.price),
      );
      if (!(quantity >= 1)) continue;
      orders.push({
        side: 'sell',
        symbol: line.symbol,
        name: line.name,
        quantity,
        limitPrice,
        reason: `목표보다 ${(line.drift * 100).toFixed(1)}%p 많음`,
      });
      cash += quantity * limitPrice;
      line.quantity -= quantity;
      line.value = line.quantity * line.price;
    }

  if (phase !== 'sell') {
    const buys = new Map();
    const buyPrice = (line) => allocationLimitPrice('buy', line.price);
    for (const line of lines) {
      if (!(line.drift < -band)) continue;
      const price = buyPrice(line);
      const quantity = Math.floor(
        Math.min(line.targetValue - line.value, cash) / price,
      );
      if (!(quantity >= 1)) continue;
      buys.set(line.symbol, quantity);
      cash -= quantity * price;
      line.value += quantity * line.price;
    }
    // Leftover cash: one more share where it most narrows the gap to target,
    // only on sleeves that were already out of band.
    for (;;) {
      const candidate = lines
        .filter(
          (line) =>
            line.drift < -band &&
            buyPrice(line) <= cash &&
            line.targetValue - line.value > line.price / 2,
        )
        .sort(
          (a, b) => b.targetValue - b.value - (a.targetValue - a.value),
        )[0];
      if (!candidate) break;
      buys.set(candidate.symbol, (buys.get(candidate.symbol) ?? 0) + 1);
      cash -= buyPrice(candidate);
      candidate.value += candidate.price;
    }
    for (const line of lines) {
      const quantity = buys.get(line.symbol);
      if (!quantity) continue;
      orders.push({
        side: 'buy',
        symbol: line.symbol,
        name: line.name,
        quantity,
        limitPrice: buyPrice(line),
        reason:
          line.quantity === 0 && holdings.orderCount === 0
            ? '첫 매수'
            : `목표보다 ${(-line.drift * 100).toFixed(1)}%p 적음`,
      });
    }
  }

  const spend = orders
    .filter((order) => order.side === 'buy')
    .reduce((sum, order) => sum + order.quantity * order.limitPrice, 0);
  const proceeds = orders
    .filter((order) => order.side === 'sell')
    .reduce((sum, order) => sum + order.quantity * order.limitPrice, 0);
  if (spend > holdings.cash + proceeds + 1e-6)
    return {
      blockers: ['계획한 매수 금액이 배분 현금을 넘습니다.'],
      orders: [],
      lines,
    };
  return {
    blockers: [],
    orders,
    lines: lines.map((line) => ({
      model: line.model,
      symbol: line.symbol,
      name: line.name,
      weight: line.weight,
      price: line.price,
      quantity: holdings.positions[code(line.symbol)] ?? 0,
      targetValue: line.targetValue,
      drift: line.drift,
    })),
    total,
    cash: holdings.cash,
    cashAfter: holdings.cash + proceeds - spend,
    spend,
    proceeds,
  };
}
