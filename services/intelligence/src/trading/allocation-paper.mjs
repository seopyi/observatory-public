import { ASSETS, FX_SYMBOL, RULES, simulate } from './allocation.mjs';

/**
 * The allocation paper account: the rule chosen in
 * docs/allocation-study-2026-09-29.md, tracked on prices that arrive after the
 * study, beside the two plain comparisons it could not beat in the past.
 *
 * Nothing is stored. The account is the same simulation as the study, replayed
 * from a frozen start date over whatever prices exist, so the forward record and
 * the backtest can never drift apart in how they count.
 */
export const ALLOCATION_PAPER = Object.freeze({
  policy: 'allocation-paper-v1',
  start: '2026-10-01',
  chosen: 'A4',
  compare: Object.freeze(['B3', 'B1']),
  defaultAmount: 1_000_000,
  minAmount: 100_000,
  maxAmount: 1_000_000_000,
});

const monthOf = (date) => date.slice(0, 7);

/**
 * Month-ends that have really happened. The newest price date looks like a
 * month-end to the calendar only because nothing follows it yet; it counts
 * once `today` has moved into a later month.
 */
export function confirmedMonthEnds(market, today) {
  const last = market.calendar.at(-1);
  return market.monthEnds.filter(
    (date) => date !== last || monthOf(today) > monthOf(date),
  );
}

function account(id, market, latest) {
  const rule = RULES[id];
  // Before the start there is no session to fill on: the first signal is the
  // last month-end before the start, and it fills on the start's close.
  if (latest < ALLOCATION_PAPER.start)
    return {
      id,
      name: rule.name,
      status: 'waiting',
      detail: `${ALLOCATION_PAPER.start.slice(0, 7)} 전 마지막 거래일 종가 신호를 ${ALLOCATION_PAPER.start} 이후 첫 거래일 종가에 처음 체결합니다.`,
    };
  const run = simulate(rule, market, {
    from: ALLOCATION_PAPER.start,
    to: latest,
  });
  const value = run.nav.at(-1).value;
  let peak = 0;
  let maxDrawdown = 0;
  for (const point of run.nav) {
    peak = Math.max(peak, point.value);
    maxDrawdown = Math.min(maxDrawdown, point.value / peak - 1);
  }
  const weights = Object.fromEntries(
    Object.entries(run.final.holdings).map(([symbol, held]) => [
      symbol,
      held / value,
    ]),
  );
  return {
    id,
    name: rule.name,
    status: 'tracking',
    since: run.nav[0].date,
    asOf: latest,
    returnPct: (value - 1) * 100,
    maxDrawdownPct: maxDrawdown * 100,
    weights,
    cashWeight: run.final.cash / value,
    rebalances: run.trades.length,
    costPct: run.trades.reduce((sum, trade) => sum + trade.cost, 0) * 100,
    nav: run.nav.map((point) => ({ date: point.date, value: point.value })),
  };
}

/**
 * What to hold for `amount` won at the latest prices, in the units a Toss
 * order takes: dollar amount and fractional shares for US ETFs.
 */
export function orderSheet(market, weights, amount, latest) {
  const rate = market.price(FX_SYMBOL, latest);
  const lines = Object.entries(weights)
    .filter(([, weight]) => weight > 0)
    .map(([symbol, weight]) => {
      const won = weight * amount;
      const price = market.price(symbol, latest);
      const usd = ASSETS[symbol] === 'USD' ? won / rate : null;
      return {
        symbol,
        weight,
        won,
        currency: ASSETS[symbol],
        price,
        usd,
        shares: usd != null ? usd / price : won / price,
      };
    });
  const invested = lines.reduce((sum, line) => sum + line.won, 0);
  return {
    amount,
    usdKrw: rate,
    asOf: latest,
    lines,
    cash: amount - invested,
  };
}

export function allocationPaperView(
  market,
  { amount = ALLOCATION_PAPER.defaultAmount, today, study = null } = {},
) {
  const latest = market.calendar.at(-1);
  if (!latest)
    return {
      policy: ALLOCATION_PAPER.policy,
      status: 'no_prices',
      accounts: [],
    };
  const confirmed = confirmedMonthEnds(market, today);
  const lastSignal = confirmed.at(-1);
  const chosen = RULES[ALLOCATION_PAPER.chosen];
  const target = chosen.weights(market, lastSignal);
  const safeAmount = Math.min(
    ALLOCATION_PAPER.maxAmount,
    Math.max(ALLOCATION_PAPER.minAmount, Math.round(amount) || 0),
  );
  return {
    policy: ALLOCATION_PAPER.policy,
    status: 'ok',
    start: ALLOCATION_PAPER.start,
    chosen: ALLOCATION_PAPER.chosen,
    latestPriceDate: latest,
    lastSignal,
    schedule:
      '매월 마지막 거래일 종가로 목표 비중을 정하고, 다음 거래일 종가에 맞춥니다.',
    accounts: [ALLOCATION_PAPER.chosen, ...ALLOCATION_PAPER.compare].map((id) =>
      account(id, market, latest),
    ),
    target,
    orders: orderSheet(market, target, safeAmount, latest),
    study,
    caveats: [
      '세전 기준입니다. 미국 배당 원천징수 15%와 연 250만 원 초과 양도차익 22%는 빠져 있습니다.',
      '환율은 공개 참고 환율이며 토스의 실제 환전 환율과 다릅니다.',
      '과거 18년 결과가 앞으로를 보장하지 않습니다. 이 계좌는 그걸 확인하려고 추적합니다.',
    ],
  };
}
