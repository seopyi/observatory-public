import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reconstructKrxUniverse,
  compareCandidates,
  KRX_EXCLUDED_KINDS,
} from '../src/trading/krx-universe.mjs';

const fakePool = (rows) => ({
  query: async () => ({ rows }),
});

const row = (symbol, changes = {}) => ({
  symbol,
  name: symbol,
  kind: 'common',
  close: 10_000,
  volume: 100_000,
  trading_value: 5_000_000_000,
  change_pct: 1.5,
  ...changes,
});

test('the exchange trading value and reported change are used as given', async () => {
  const universe = await reconstructKrxUniverse(
    fakePool([row('005930.KS', { trading_value: 9e11, change_pct: 2.5 })]),
    '2022-01-03',
  );
  const [candidate] = universe.rows;
  assert.equal(candidate.tradingValue, 9e11);
  assert.equal(candidate.changePct, 2.5);
  assert.equal(candidate.currency, 'KRW');
  assert.equal(candidate.market, '한국');
});

test('lines that are not common shares are excluded by type, not by name guessing', async () => {
  const pool = fakePool([
    row('005930.KS'),
    row('005935.KS', { kind: 'preferred' }),
    row('123456.KQ', { kind: 'spac' }),
    row('330590.KS', { kind: 'reit' }),
    row('069500.KS', { kind: 'etp' }),
  ]);
  const universe = await reconstructKrxUniverse(pool, '2022-01-03');
  assert.equal(universe.listedCount, 5);
  assert.equal(universe.excludedCount, 4);
  assert.deepEqual(
    universe.candidates.map((c) => c.symbol),
    ['005930.KS'],
  );
  for (const kind of KRX_EXCLUDED_KINDS)
    assert.ok(
      universe.rows.some((r) => r.excludedReason),
      kind,
    );
});

test('the same price and liquidity floors as the live engine still apply', async () => {
  const pool = fakePool([
    row('000001.KS', { close: 800 }), // below the 1,000 won floor
    row('000002.KS', { trading_value: 5e8 }), // below the 1bn won floor
    row('000003.KS', { change_pct: null }), // no usable move
    row('000004.KS'),
  ]);
  const universe = await reconstructKrxUniverse(pool, '2022-01-03');
  assert.deepEqual(
    universe.candidates.map((c) => c.symbol),
    ['000004.KS'],
  );
});

test('the survivorship limitation is reversed and said so, not repeated', async () => {
  const universe = await reconstructKrxUniverse(
    fakePool([row('A')]),
    '2022-01-03',
  );
  assert.ok(
    universe.limitations.some((line) => line.includes('생존편향이 없습니다')),
  );
  assert.ok(universe.limitations.some((line) => line.includes('관리종목')));
  assert.ok(universe.limitations.some((line) => line.includes('미국')));
});

test('the comparison counts the candidates the other source has no bars for', () => {
  const candidates = [
    { symbol: 'A.KS' },
    { symbol: 'B.KS' },
    { symbol: 'C.KQ' },
    { symbol: 'D.KQ' },
  ];
  const result = compareCandidates(candidates, new Set(['A.KS', 'C.KQ']));
  assert.equal(result.total, 4);
  assert.deepEqual(
    result.missing.map((r) => r.symbol),
    ['B.KS', 'D.KQ'],
  );
  assert.equal(result.slots, 0.5);

  // Nothing missing, and an empty session, both answer without dividing by zero.
  assert.equal(
    compareCandidates(candidates, new Set(['A.KS', 'B.KS', 'C.KQ', 'D.KQ']))
      .slots,
    0,
  );
  assert.equal(compareCandidates([], new Set()).slots, 0);
});
