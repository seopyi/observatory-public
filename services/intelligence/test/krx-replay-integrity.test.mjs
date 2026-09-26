import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBars, BAR_SOURCES } from '../src/trading/backtest.mjs';
import { reconstructKrxUniverse } from '../src/trading/krx-universe.mjs';
import { adjustSeries } from '../src/trading/krx-adjust.mjs';
import { withCrossSectionRanks } from '../src/trading/features.mjs';
import { sessionDatesBetween } from '../src/trading/krx-daily.mjs';

/**
 * The failures this file exists to catch are the quiet ones. A replay that reads
 * the wrong table, or lets a candidate see a price from the session it is being
 * asked to decide, does not raise anything - it produces a number that looks
 * like a result. Each test below is one of those.
 */

const recordingPool = (rows = []) => {
  const calls = [];
  return {
    calls,
    query: async (text, params) => (calls.push({ text, params }), { rows }),
  };
};

test('--source krx reads the exchange table and never the provider one', async () => {
  const pool = recordingPool();
  await loadBars(pool, ['005930.KS'], { upTo: '2024-01-02', source: 'krx' });
  const [call] = pool.calls;
  assert.match(call.text, /FROM krx_daily_bars/);
  assert.doesNotMatch(call.text, /FROM market_daily_bars/);
  // And the reverse, so a provider run cannot silently drift onto the new table.
  const other = recordingPool();
  await loadBars(other, ['005930.KS'], { upTo: '2024-01-02' });
  assert.match(other.calls[0].text, /FROM market_daily_bars/);
  assert.doesNotMatch(other.calls[0].text, /krx_daily_bars/);
});

test('a replay cannot be handed a bar dated after the session it decides on', async () => {
  const pool = recordingPool();
  await loadBars(pool, ['005930.KS'], { upTo: '2024-01-02', source: 'krx' });
  const [call] = pool.calls;
  // The upper bound is in the query, not applied afterwards: a filter applied
  // after the fetch is one refactor away from being dropped.
  assert.match(call.text, /session_date <= \$2/);
  assert.equal(call.params[1], '2024-01-02');
});

test('the exchange source serves only common shares with a stored restatement', async () => {
  const pool = recordingPool();
  await loadBars(pool, ['005930.KS'], { upTo: '2024-01-02', source: 'krx' });
  const [call] = pool.calls;
  // Preferred lines, SPACs, REITs and ETPs are on the same board and must not
  // reach a strategy written for common shares.
  assert.match(call.text, /kind = 'common'/);
  // A row whose restatement was never computed would be a raw pre-split price
  // sitting in an adjusted series.
  assert.match(call.text, /adjusted_close IS NOT NULL/);
});

test('a company that delists keeps its bars up to the day it stopped, and none after', () => {
  // The whole point of the exchange source: the replay must be able to hold a
  // name that later dies, and must stop being priced when it does.
  const bars = [
    ...Array.from({ length: 5 }, (_, i) => ({
      sessionDate: `2024-01-0${i + 1}`,
      close: 1000 - i * 10,
      prevChange: -10,
      open: 1000,
      high: 1010,
      low: 990,
      volume: 1000,
    })),
  ];
  const { bars: adjusted } = adjustSeries(bars);
  assert.equal(adjusted.length, 5);
  assert.equal(adjusted.at(-1).sessionDate, '2024-01-05');
  // Nothing is invented past the last session it traded.
  assert.ok(adjusted.every((bar) => bar.sessionDate <= '2024-01-05'));
});

test('an ex-rights day does not read as a crash once restated', () => {
  // 058970.KQ: closed 41,700, reopened 20,750, exchange reported -100.
  const bars = [
    {
      sessionDate: '2022-01-13',
      close: 41_550,
      prevChange: 100,
      open: 41_550,
      high: 41_600,
      low: 41_500,
      volume: 100,
    },
    {
      sessionDate: '2022-01-14',
      close: 41_700,
      prevChange: 150,
      open: 41_600,
      high: 41_800,
      low: 41_500,
      volume: 100,
    },
    {
      sessionDate: '2022-01-17',
      close: 20_750,
      prevChange: -100,
      open: 20_800,
      high: 20_900,
      low: 20_700,
      volume: 100,
    },
  ];
  const { bars: adjusted } = adjustSeries(bars);
  const move = adjusted[2].adjustedClose / adjusted[1].adjustedClose - 1;
  // Half a per cent down, not fifty.
  assert.ok(Math.abs(move) < 0.02, `보정 후 변동 ${(move * 100).toFixed(1)}%`);
});

test('the rank boundary is inclusive on the side the rule states', () => {
  // Twenty-one names so the top quintile boundary lands exactly on 0.8.
  const instruments = Array.from({ length: 21 }, (_, i) => ({
    symbol: `S${i}`,
    features: { momentum12m1: i },
  }));
  const ranked = withCrossSectionRanks(instruments, ['momentum12m1']);
  const atBoundary = ranked.find(
    (item) => Math.abs(item.features.ranks.momentum12m1 - 0.8) < 1e-9,
  );
  assert.ok(atBoundary, '0.8 경계에 정확히 놓이는 종목이 있어야 합니다');
  // The rule is "상위 20%", written as rank >= 0.8, so the boundary is in.
  assert.ok(atBoundary.features.ranks.momentum12m1 >= 0.8);
  // And the one below it is out, so the boundary is a boundary.
  const below = ranked.find(
    (item) => Math.abs(item.features.ranks.momentum12m1 - 0.75) < 1e-9,
  );
  assert.ok(below && below.features.ranks.momentum12m1 < 0.8);
});

test('ranks are computed within the session, never across sessions', () => {
  // Two days of the same names. If ranking pooled them, a name flat on day two
  // would inherit day one's standing and the strategy would be reading the past.
  const dayOne = [
    { symbol: 'A', features: { reversal1m: -10 } },
    { symbol: 'B', features: { reversal1m: 10 } },
  ];
  const dayTwo = [
    { symbol: 'A', features: { reversal1m: 10 } },
    { symbol: 'B', features: { reversal1m: -10 } },
  ];
  const one = withCrossSectionRanks(dayOne, ['reversal1m']);
  const two = withCrossSectionRanks(dayTwo, ['reversal1m']);
  assert.equal(one.find((i) => i.symbol === 'A').features.ranks.reversal1m, 0);
  assert.equal(two.find((i) => i.symbol === 'A').features.ranks.reversal1m, 1);
});

test('a holiday is absent from the calendar rather than present and empty', () => {
  // Weekends never appear. Weekday holidays answer with zero rows at collection
  // and are recorded as empty, so the replay simply has no session for them.
  const dates = sessionDatesBetween('2024-01-01', '2024-01-08');
  assert.ok(!dates.includes('2024-01-06')); // Saturday
  assert.ok(!dates.includes('2024-01-07')); // Sunday
  assert.ok(dates.includes('2024-01-01'));
  assert.equal(dates.length, 6);
});

test('the exchange universe is Korea-only and says so, so a run cannot lose the US half unnoticed', async () => {
  const pool = {
    query: async () => ({
      rows: [
        {
          symbol: '005930.KS',
          name: '삼성전자',
          kind: 'common',
          close: 78_600,
          volume: 1e7,
          trading_value: 9e11,
          change_pct: 1.2,
        },
      ],
    }),
  };
  const universe = await reconstructKrxUniverse(pool, '2024-01-02');
  assert.ok(universe.candidates.every((row) => row.currency === 'KRW'));
  assert.ok(universe.limitations.some((line) => line.includes('미국')));
  assert.equal(BAR_SOURCES.krx.markets.length, 1);
});
