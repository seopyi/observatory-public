import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOCATION_POLICY,
  RULES,
  buildMarket,
  choose,
  measure,
  simulate,
} from '../src/trading/allocation.mjs';

// Weekdays from 2020-01-01, long enough for twelve month-ends of history.
const weekdays = (from, count) => {
  const dates = [];
  for (let at = Date.parse(from); dates.length < count; at += 86_400_000) {
    const day = new Date(at).getUTCDay();
    if (day !== 0 && day !== 6)
      dates.push(new Date(at).toISOString().slice(0, 10));
  }
  return dates;
};
const dates = weekdays('2020-01-01', 420);
const rows = (symbol, price) =>
  dates.map((date, index) => ({
    symbol,
    date,
    adjustedClose: price(index, date),
  }));
const flat = (symbol, value = 100) => rows(symbol, () => value);

void test('dollar assets are marked in won and the calendar joins both markets', () => {
  const market = buildMarket([
    { symbol: 'SPY', date: '2024-01-02', adjustedClose: 100 },
    { symbol: 'SPY', date: '2024-01-04', adjustedClose: 110 },
    { symbol: '^KS11', date: '2024-01-03', adjustedClose: 2500 },
    { symbol: 'KRW=X', date: '2024-01-02', adjustedClose: 1300 },
  ]);
  assert.deepEqual(market.calendar, ['2024-01-02', '2024-01-03', '2024-01-04']);
  // No FX print on the 4th: the last rate carries.
  assert.equal(market.won('SPY', '2024-01-04'), 110 * 1300);
  assert.equal(market.won('^KS11', '2024-01-04'), 2500);
  assert.equal(market.won('SPY', '2023-12-29'), null);
});

void test('Faber holds only the assets above their ten-month average', () => {
  const rising = (symbol) => rows(symbol, (index) => 100 + index);
  const falling = (symbol) => rows(symbol, (index) => 500 - index);
  const market = buildMarket([
    ...rising('SPY'),
    ...rising('EFA'),
    ...falling('IEF'),
    ...rising('DBC'),
    ...falling('VNQ'),
    ...flat('KRW=X', 1000),
  ]);
  const signal = market.monthEnds[12];
  assert.deepEqual(RULES.A1.weights(market, signal), {
    SPY: 0.2,
    EFA: 0.2,
    DBC: 0.2,
  });
  // Nine month-ends are not enough history.
  assert.equal(RULES.A1.weights(market, market.monthEnds[8]), null);
});

void test('dual momentum takes the stronger market, or bonds when it lags bills', () => {
  const base = [
    ...rows('SPY', (index) => 100 + index),
    ...rows('EFA', (index) => 100 + 2 * index),
    ...flat('AGG'),
    ...flat('KRW=X', 1000),
  ];
  const signal = buildMarket(base).monthEnds[13];
  const leading = buildMarket([
    ...base,
    ...rows('BIL', (index) => 100 + index * 0.01),
  ]);
  assert.deepEqual(RULES.A2.weights(leading, signal), { EFA: 1 });
  const lagging = buildMarket([
    ...base,
    ...rows('BIL', (index) => 100 * 1.01 ** index),
  ]);
  assert.deepEqual(RULES.A2.weights(lagging, signal), { AGG: 1 });
});

void test('volatility targeting scales down only when the won volatility is above 10%', () => {
  // Alternating ±2% a day is far above 10% a year.
  const wild = buildMarket([
    ...rows('SPY', (index) => 100 * (index % 2 ? 1.02 : 1)),
    ...flat('KRW=X', 1000),
  ]);
  const weight = RULES.A3.weights(wild, wild.monthEnds[3]).SPY;
  assert.ok(weight > 0 && weight < 0.5);
  const calm = buildMarket([
    ...rows('SPY', (index) => 100 * (1 + 0.0001 * (index % 2))),
    ...flat('KRW=X', 1000),
  ]);
  assert.equal(RULES.A3.weights(calm, calm.monthEnds[3]).SPY, 1);
});

void test('a signal fills at the next session close, pays its cost, and cash earns interest', () => {
  // SPY doubles on the first session after the first month-end.
  const market = buildMarket([
    ...rows('SPY', (index, date) => (date > '2020-01-31' ? 200 : 100)),
    ...flat('KRW=X', 1000),
  ]);
  const run = simulate(RULES.B1, market, {
    from: '2020-02-01',
    to: '2020-03-31',
  });
  // Signal on 01-31, filled at the 02-03 close: the doubling happened before
  // the fill, so none of it is earned.
  assert.equal(run.nav[0].date, '2020-02-03');
  // Three days of cash interest to the fill, then the cost of buying.
  const filled = 1.02 ** (3 / 365) * (1 - ALLOCATION_POLICY.costs.USD);
  assert.ok(Math.abs(run.nav[0].value - filled) < 1e-12);
  assert.equal(run.trades[0].date, '2020-02-03');
  // Fully invested and flat afterwards: no borrowed cost is left to accrue.
  assert.ok(Math.abs(run.nav[5].value - filled) < 1e-12);

  const cash = simulate({ name: 'cash', weights: () => ({}) }, market, {
    from: '2020-02-01',
    to: '2020-12-31',
  });
  const expected =
    1.02 **
    ((Date.parse('2020-12-31') - Date.parse('2020-01-31')) / 86_400_000 / 365);
  assert.ok(Math.abs(cash.nav.at(-1).value - expected) < 1e-9);
});

void test('measures read drawdown, recovery and halves off the daily NAV', () => {
  const nav = [
    { date: '2020-01-01', value: 1 },
    { date: '2020-06-30', value: 1.2 },
    { date: '2020-12-31', value: 0.9 },
    { date: '2021-06-30', value: 1.25 },
    { date: '2021-12-31', value: 1.21 },
  ];
  const result = measure(
    { nav, trades: [{ traded: 1, cost: 0.001, weights: { SPY: 1 } }] },
    { split: '2020-12-31' },
  );
  assert.ok(Math.abs(result.maxDrawdown + 0.25) < 1e-12);
  assert.equal(result.worstYear.year, '2020');
  assert.ok(Math.abs(result.worstYear.change + 0.1) < 1e-12);
  assert.ok(result.halves[0] < 0 && result.halves[1] > 0);
  assert.equal(result.cashShare, 0);
  assert.equal(result.longestRecoveryDays, 365);
});

void test('the choice needs every check, ranks by return per drawdown, and falls back to 60/40', () => {
  const result = (
    cagr,
    maxDrawdown,
    halves = [0.05, 0.05],
    turnoverPerYear = 1,
  ) => ({
    cagr,
    maxDrawdown,
    mar: cagr / -maxDrawdown,
    halves,
    turnoverPerYear,
  });
  const base = {
    B1: result(0.1, -0.5),
    B2: result(0.05, -0.5),
    B3: result(0.07, -0.3),
  };
  const picked = choose({
    ...base,
    A1: result(0.08, -0.2),
    A2: result(0.12, -0.6),
    A3: result(0.06, -0.2, [0.01, 0.1]),
    A4: result(0.06, -0.12),
  });
  assert.equal(picked.chosen, 'A4');
  const byId = Object.fromEntries(
    picked.candidates.map((item) => [item.id, item]),
  );
  assert.equal(byId.A2.checks.drawdown, false);
  assert.equal(byId.A3.checks.halves, false);

  // Within 0.05 of the best, the one that trades less wins.
  const tie = choose({
    ...base,
    A1: result(0.1, -0.2, undefined, 3),
    A2: result(0.098, -0.2, undefined, 0.5),
    A3: result(0.01, -0.1),
    A4: result(0.01, -0.1),
  });
  assert.equal(tie.chosen, 'A2');

  const none = choose({
    ...base,
    A1: result(0.03, -0.2),
    A2: result(0.03, -0.2),
    A3: result(0.03, -0.2),
    A4: result(0.03, -0.2),
  });
  assert.deepEqual([none.chosen, none.fallback], ['B3', true]);
});
