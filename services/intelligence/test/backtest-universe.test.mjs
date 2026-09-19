import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstructUniverse } from '../src/trading/backtest-universe.mjs';
import { selectCandidates } from '../src/trading/universe.mjs';

function poolWith(bars, excluded = []) {
  const calls = [];
  return {
    calls,
    query: async (text, values) => {
      calls.push({ text, values });
      if (/market_listing_status/.test(text))
        return { rows: excluded, rowCount: excluded.length };
      return { rows: bars, rowCount: bars.length };
    },
  };
}

const bar = (symbol, currency, close, volume, prev) => ({
  symbol,
  currency,
  close,
  volume,
  trading_value: close * volume,
  prev_close: prev,
});

test('a past session is ranked by the same rules the live engine uses', async () => {
  const bars = [
    bar('BIG.KS', 'KRW', 50_000, 1_000_000, 49_000),
    bar('MID.KS', 'KRW', 20_000, 200_000, 19_000),
    bar('RUN.KS', 'KRW', 8_000, 150_000, 6_500),
    bar('THIN.KS', 'KRW', 1_500, 100, 1_500),
    bar('CHEAP.KS', 'KRW', 500, 9_000_000, 480),
  ];
  const view = await reconstructUniverse(poolWith(bars), '2026-06-15');
  assert.equal(view.sessionDate, '2026-06-15');
  assert.equal(view.listedCount, 5);
  // Identical to feeding the same rows to the live selector.
  assert.deepEqual(
    view.candidates.map((row) => row.symbol),
    selectCandidates(view.rows).map((row) => row.symbol),
  );
  // Below the price floor or the trading-value floor, so never a candidate.
  const chosen = view.candidates.map((row) => row.symbol);
  assert.ok(!chosen.includes('THIN.KS'));
  assert.ok(!chosen.includes('CHEAP.KS'));
  assert.ok(chosen.includes('BIG.KS'));
  // The day's move comes from the prior close, not from a live quote.
  const runner = view.rows.find((row) => row.symbol === 'RUN.KS');
  assert.ok(Math.abs(runner.changePct - (8000 / 6500 - 1) * 100) < 1e-9);
});

test('a recorded exclusion removes a name, and a missing record is declared', async () => {
  const bars = [
    bar('HALT.KS', 'KRW', 30_000, 1_000_000, 29_000),
    bar('OK.KS', 'KRW', 30_000, 900_000, 29_000),
  ];
  const known = await reconstructUniverse(
    poolWith(bars, [
      { symbol: 'HALT.KS', excluded_reason: '거래정지·거래 제한' },
    ]),
    '2026-06-15',
  );
  assert.equal(known.listingStatusKnown, true);
  assert.equal(known.excludedCount, 1);
  assert.deepEqual(
    known.candidates.map((row) => row.symbol),
    ['OK.KS'],
  );
  // Survivorship is always declared, even on a day with full status records.
  assert.equal(known.limitations.length, 1);
  assert.match(known.limitations[0], /상장폐지/);

  const unknown = await reconstructUniverse(poolWith(bars), '2021-06-15');
  assert.equal(unknown.listingStatusKnown, false);
  assert.equal(unknown.limitations.length, 2);
  assert.match(unknown.limitations[0], /거래정지/);
  // Without records the halted name is not silently dropped; it is a candidate
  // and the caller is told the day's status is unknown.
  assert.equal(unknown.candidates.length, 2);
});

test('a complete listing with zero exclusions is still known', async () => {
  const bars = [bar('OK.KS', 'KRW', 30_000, 1_000_000, 29_000)];
  const view = await reconstructUniverse(
    poolWith(bars, [{ symbol: 'OK.KS', excluded_reason: null }]),
    '2026-06-15',
  );
  assert.equal(view.listingStatusKnown, true);
  assert.equal(view.excludedCount, 0);
  assert.equal(view.limitations.length, 1);
  assert.match(view.limitations[0], /상장폐지/);
});

test('the replay never reads a bar later than the session it is replaying', async () => {
  const pool = poolWith([bar('A.KS', 'KRW', 1000, 1e6, 990)]);
  await reconstructUniverse(pool, '2026-06-15');
  const query = pool.calls.find((call) => /window_bars/.test(call.text));
  assert.match(query.text, /session_date <= \$1/);
  assert.equal(query.values[0], '2026-06-15');
  assert.doesNotMatch(query.text, /session_date >= \$1/);
});
