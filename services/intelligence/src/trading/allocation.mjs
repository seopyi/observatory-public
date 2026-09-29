/**
 * Asset-allocation rules a person can leave running, measured in won.
 *
 * Every rule and constant here is copied from
 * docs/allocation-preregistration-2026-09-29.md, written before any return was
 * computed. The rules are the published ones (Faber 2007, Antonacci 2014,
 * Harvey et al. 2018, Browne's permanent portfolio) with their published
 * parameters; nothing is searched.
 *
 * Signals are read at a month's last session close and filled at the next
 * session's close. Dollar assets are marked in won every day through USD/KRW.
 */

export const ALLOCATION_POLICY = Object.freeze({
  cashRate: 0.02,
  costs: Object.freeze({ USD: 0.0035, KRW: 0.0002 }),
  evaluation: Object.freeze({
    from: '2008-07-01',
    to: '2025-12-31',
    split: '2016-12-31',
  }),
  holdout: Object.freeze({ from: '2026-01-01', to: '2026-09-30' }),
  minCagr: 0.05,
  halfMinCagr: 0.02,
  tieMar: 0.05,
});

export const ASSETS = Object.freeze({
  SPY: 'USD',
  EFA: 'USD',
  IEF: 'USD',
  TLT: 'USD',
  AGG: 'USD',
  BIL: 'USD',
  DBC: 'USD',
  VNQ: 'USD',
  GLD: 'USD',
  // KOSPI price index: Yahoo's KODEX 200 history is missing 2007-02 to 2009-04.
  '^KS11': 'KRW',
});
export const FX_SYMBOL = 'KRW=X';

/** Last position whose date is at or before `date` in a date-sorted list. */
function lastAtOrBefore(rows, date) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].date <= date) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * Price history for the rules. `rows` are { symbol, date, adjustedClose }.
 * The calendar is every date either market traded, so a Korean holiday does not
 * stop the dollar sleeve being marked and a US holiday does not stop the won one.
 */
export function buildMarket(rows) {
  const series = new Map();
  for (const row of rows) {
    if (!(row.adjustedClose > 0)) continue;
    if (!series.has(row.symbol)) series.set(row.symbol, []);
    series.get(row.symbol).push({ date: row.date, price: row.adjustedClose });
  }
  for (const list of series.values())
    list.sort((a, b) => a.date.localeCompare(b.date));
  const calendar = [
    ...new Set(
      ['SPY', '^KS11'].flatMap((symbol) =>
        (series.get(symbol) ?? []).map((row) => row.date),
      ),
    ),
  ].sort((a, b) => a.localeCompare(b));
  const monthEnds = calendar.filter(
    (date, index) =>
      index === calendar.length - 1 ||
      calendar[index + 1].slice(0, 7) !== date.slice(0, 7),
  );
  const price = (symbol, date) => {
    const list = series.get(symbol);
    const at = list ? lastAtOrBefore(list, date) : -1;
    return at >= 0 ? list[at].price : null;
  };
  const won = (symbol, date) => {
    const local = price(symbol, date);
    if (local == null) return null;
    if (ASSETS[symbol] === 'KRW') return local;
    const rate = price(FX_SYMBOL, date);
    return rate == null ? null : local * rate;
  };
  return { series, calendar, monthEnds, price, won };
}

const monthEndsUpTo = (market, date, count) => {
  const at = lastAtOrBefore(
    market.monthEnds.map((value) => ({ date: value })),
    date,
  );
  return at + 1 >= count
    ? market.monthEnds.slice(at + 1 - count, at + 1)
    : null;
};

/** Return over `months` month-ends, in the asset's own currency. */
function trailingReturn(market, symbol, months, date) {
  const ends = monthEndsUpTo(market, date, months + 1);
  if (!ends) return null;
  const start = market.price(symbol, ends[0]);
  const end = market.price(symbol, ends.at(-1));
  return start > 0 && end > 0 ? end / start - 1 : null;
}

/** Annualised volatility of the asset's won value over its own last `days` sessions. */
function realizedVolWon(market, symbol, days, date) {
  const list = market.series.get(symbol) ?? [];
  const at = lastAtOrBefore(list, date);
  if (at < days) return null;
  const values = list
    .slice(at - days, at + 1)
    .map((row) => market.won(symbol, row.date));
  if (values.some((value) => !(value > 0))) return null;
  const returns = values
    .slice(1)
    .map((value, index) => Math.log(value / values[index]));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return Math.sqrt(variance * 252);
}

/**
 * Each rule returns target weights for one signal date, or null when its data
 * is not yet long enough. Whatever the weights leave unallocated is won cash.
 */
export const RULES = Object.freeze({
  B1: {
    name: 'SPY 100% 보유',
    benchmark: true,
    weights: () => ({ SPY: 1 }),
  },
  B2: {
    name: '코스피 지수 100% 보유 (배당 제외)',
    benchmark: true,
    weights: () => ({ '^KS11': 1 }),
  },
  B3: {
    name: '60/40 (SPY 60 · IEF 40)',
    benchmark: true,
    weights: () => ({ SPY: 0.6, IEF: 0.4 }),
  },
  A1: {
    name: 'Faber 5자산 10개월 추세',
    weights: (market, date) => {
      const weights = {};
      for (const symbol of ['SPY', 'EFA', 'IEF', 'DBC', 'VNQ']) {
        const ends = monthEndsUpTo(market, date, 10);
        if (!ends) return null;
        const closes = ends.map((end) => market.price(symbol, end));
        if (closes.some((value) => !(value > 0))) return null;
        const average = closes.reduce((sum, value) => sum + value, 0) / 10;
        if (closes.at(-1) > average) weights[symbol] = 0.2;
      }
      return weights;
    },
  },
  A2: {
    name: 'Antonacci GEM 듀얼 모멘텀',
    weights: (market, date) => {
      const us = trailingReturn(market, 'SPY', 12, date);
      const world = trailingReturn(market, 'EFA', 12, date);
      const bills = trailingReturn(market, 'BIL', 12, date);
      if ([us, world, bills].some((value) => value == null)) return null;
      const [leader, best] = us >= world ? ['SPY', us] : ['EFA', world];
      return best > bills ? { [leader]: 1 } : { AGG: 1 };
    },
  },
  A3: {
    name: 'SPY 변동성 목표 10%',
    weights: (market, date) => {
      const vol = realizedVolWon(market, 'SPY', 21, date);
      if (!(vol > 0)) return null;
      return { SPY: Math.min(1, 0.1 / vol) };
    },
  },
  A4: {
    name: '영구 포트폴리오 (SPY·TLT·GLD·현금)',
    weights: () => ({ SPY: 0.25, TLT: 0.25, GLD: 0.25 }),
  },
});

const DAY = 86_400_000;
const days = (from, to) => (Date.parse(to) - Date.parse(from)) / DAY;

/**
 * Run one rule from the first month-end signal before `from` to `to`.
 * Returns the daily won NAV and the trade log; the first fill buys from cash
 * and pays its cost like any other.
 */
export function simulate(
  rule,
  market,
  {
    from,
    to,
    cashRate = ALLOCATION_POLICY.cashRate,
    costs = ALLOCATION_POLICY.costs,
  },
) {
  const signals = market.monthEnds.filter((date) => date <= to);
  const firstSignal = [...signals].reverse().find((date) => date < from);
  if (!firstSignal) throw new Error(`${from} 이전 월말 신호가 없습니다.`);
  const dates = market.calendar.filter(
    (date) => date > firstSignal && date <= to,
  );
  const signalSet = new Set(signals.filter((date) => date >= firstSignal));
  let holdings = {};
  let cash = 1;
  let previous = firstSignal;
  let pending = rule.weights(market, firstSignal);
  if (!pending)
    throw new Error(`${rule.name}: ${firstSignal}에 자료가 부족합니다.`);
  const nav = [];
  const trades = [];
  for (const date of dates) {
    for (const symbol of Object.keys(holdings)) {
      const before = market.won(symbol, previous);
      const after = market.won(symbol, date);
      holdings[symbol] *= after / before;
    }
    cash *= (1 + cashRate) ** (days(previous, date) / 365);
    if (pending) {
      const total =
        cash + Object.values(holdings).reduce((sum, value) => sum + value, 0);
      const symbols = new Set([
        ...Object.keys(holdings),
        ...Object.keys(pending),
      ]);
      let cost = 0;
      let traded = 0;
      for (const symbol of symbols) {
        const change = Math.abs(
          (pending[symbol] ?? 0) * total - (holdings[symbol] ?? 0),
        );
        traded += change;
        cost += change * costs[ASSETS[symbol]];
      }
      // Weights apply to what is left after paying for the trades, so a fully
      // invested book never borrows its own costs. Charging the cost on the
      // pre-cost trade sizes overstates it slightly, never understates it.
      const after = total - cost;
      const next = {};
      for (const symbol of symbols)
        if ((pending[symbol] ?? 0) > 0) next[symbol] = pending[symbol] * after;
      const invested = Object.values(next).reduce(
        (sum, value) => sum + value,
        0,
      );
      holdings = next;
      cash = after - invested;
      trades.push({
        date,
        traded: traded / total,
        cost: cost / total,
        weights: pending,
      });
      pending = null;
    }
    const value =
      cash + Object.values(holdings).reduce((sum, item) => sum + item, 0);
    nav.push({ date, value });
    if (signalSet.has(date) && date < to) {
      pending = rule.weights(market, date);
      if (!pending)
        throw new Error(`${rule.name}: ${date}에 자료가 부족합니다.`);
    }
    previous = date;
  }
  return { nav, trades, final: { holdings, cash } };
}

const cagr = (start, end, span) => (end / start) ** (365.25 / span) - 1;

/** Everything the pre-registration asks to report, from a daily NAV. */
export function measure({ nav, trades }, { split } = {}) {
  const first = nav[0];
  const last = nav.at(-1);
  const span = days(first.date, last.date);
  let peak = first;
  let maxDrawdown = 0;
  let longestRecovery = 0;
  for (const point of nav) {
    if (point.value >= peak.value) {
      longestRecovery = Math.max(longestRecovery, days(peak.date, point.date));
      peak = point;
    }
    maxDrawdown = Math.min(maxDrawdown, point.value / peak.value - 1);
  }
  longestRecovery = Math.max(longestRecovery, days(peak.date, last.date));
  const returns = nav
    .slice(1)
    .map((point, index) => point.value / nav[index].value - 1);
  const perYear = returns.length / (span / 365.25);
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const vol =
    Math.sqrt(
      returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        (returns.length - 1),
    ) * Math.sqrt(perYear);
  const years = new Map();
  for (const point of nav) years.set(point.date.slice(0, 4), point);
  let worstYear = null;
  let base = first;
  for (const [year, end] of years) {
    const change = end.value / base.value - 1;
    if (!worstYear || change < worstYear.change) worstYear = { year, change };
    base = end;
  }
  const growth = cagr(first.value, last.value, span);
  const halves = split
    ? (() => {
        const at = nav.findLastIndex((point) => point.date <= split);
        return [
          cagr(first.value, nav[at].value, days(first.date, nav[at].date)),
          cagr(nav[at].value, last.value, days(nav[at].date, last.date)),
        ];
      })()
    : null;
  const cashShare =
    trades.reduce(
      (sum, trade) =>
        sum +
        1 -
        Object.values(trade.weights).reduce((total, w) => total + w, 0),
      0,
    ) / trades.length;
  return {
    from: first.date,
    to: last.date,
    cagr: growth,
    vol,
    sharpe: vol > 0 ? (growth - ALLOCATION_POLICY.cashRate) / vol : null,
    maxDrawdown,
    mar: maxDrawdown < 0 ? growth / -maxDrawdown : null,
    worstYear,
    longestRecoveryDays: Math.round(longestRecovery),
    halves,
    cashShare,
    turnoverPerYear:
      trades.reduce((sum, trade) => sum + trade.traded, 0) / (span / 365.25),
    costPerYear:
      trades.reduce((sum, trade) => sum + trade.cost, 0) / (span / 365.25),
    rebalances: trades.filter((trade) => trade.traded > 1e-9).length,
  };
}

/** The pre-registered choice among the candidates, given their measures and B1's. */
export function choose(results) {
  const benchmark = results.B1;
  const candidates = Object.entries(results)
    .filter(([id]) => !RULES[id].benchmark)
    .map(([id, result]) => {
      const checks = {
        cagr: result.cagr >= ALLOCATION_POLICY.minCagr,
        drawdown: result.maxDrawdown > benchmark.maxDrawdown,
        halves: result.halves.every(
          (value) => value > ALLOCATION_POLICY.halfMinCagr,
        ),
      };
      return {
        id,
        ...result,
        checks,
        eligible: Object.values(checks).every(Boolean),
      };
    });
  const eligible = candidates
    .filter((candidate) => candidate.eligible)
    .sort((a, b) => b.mar - a.mar);
  if (!eligible.length) return { chosen: 'B3', fallback: true, candidates };
  const best = eligible[0];
  const close = eligible.filter(
    (candidate) => best.mar - candidate.mar <= ALLOCATION_POLICY.tieMar,
  );
  const chosen = close.sort((a, b) => a.turnoverPerYear - b.turnoverPerYear)[0];
  return { chosen: chosen.id, fallback: false, candidates };
}
