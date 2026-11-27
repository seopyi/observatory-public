import test from 'node:test';
import assert from 'node:assert/strict';
import { createKisMarketProvider } from '../src/trading/kis-market-data.mjs';

const asset = { symbol: 'AAPL', currency: 'USD', exchange: 'NASD' };
const bars = Array.from({ length: 252 }, (_, i) => ({
  date: new Date(Date.parse('2026-10-13T20:00:00Z') - (251 - i) * 86400000)
    .toISOString()
    .slice(0, 10),
  at: new Date(
    Date.parse('2026-10-13T20:00:00Z') - (251 - i) * 86400000,
  ).toISOString(),
  open: 100,
  high: 102,
  low: 99,
  close: 101,
  adjustedClose: 101,
  volume: 1000,
}));

void test('verified closed US market does not spend another REST slot on minutes or label empty bars as newly received', async () => {
  const time = Date.parse('2026-10-14T05:05:00Z');
  let minutes = 0;
  const provider = createKisMarketProvider({
    now: () => time,
    adapter: {
      getUsDailyBars: async () => bars,
      getQuote: async () => ({ price: 105, at: new Date(time).toISOString() }),
      getMarketStatus: async () => ({
        verified: true,
        open: false,
        regularSession: false,
      }),
      getUsMinuteBars: async () => {
        minutes++;
        return [];
      },
    },
  });
  const result = await provider.collect(asset);
  assert.equal(result.state, 'closed');
  assert.equal(result.brokerPaperEligible, false);
  assert.equal(minutes, 0);
  assert.equal(result.intraday.receivedAt, null);
});

void test('US open-session minutes are still queried; after close their original receipt and bars remain historical', async () => {
  let time = Date.parse('2026-10-14T14:00:00Z');
  const openAt = time;
  let minutes = 0;
  const provider = createKisMarketProvider({
    now: () => time,
    adapter: {
      getUsDailyBars: async () => bars,
      getQuote: async () => ({ price: 105, at: new Date(time).toISOString() }),
      getMarketStatus: async () => ({
        verified: true,
        open: time === openAt,
        regularSession: time === openAt,
      }),
      getUsMinuteBars: async () => {
        minutes++;
        return [
          {
            at: '2026-10-14T13:59:00Z',
            open: 100,
            high: 106,
            low: 99,
            close: 105,
            volume: 1000,
          },
        ];
      },
    },
  });
  const open = await provider.collect(asset);
  assert.equal(open.state, 'ready');
  time = Date.parse('2026-10-14T21:00:00Z');
  const closed = await provider.collect(asset);
  assert.equal(minutes, 1);
  assert.equal(closed.state, 'closed');
  assert.equal(closed.brokerPaperEligible, false);
  assert.equal(closed.intraday.receivedAt, new Date(openAt).toISOString());
  assert.deepEqual(closed.intraday.oneMinute, open.intraday.oneMinute);
});

void test('US open frame reuses the completed bars from verification and fetches the current quote after them', async () => {
  const time = Date.parse('2026-10-14T14:00:00Z');
  const calls = [];
  const provider = createKisMarketProvider({
    now: () => time,
    adapter: {
      getUsDailyBars: async () => {
        calls.push('daily');
        return bars;
      },
      getMarketStatus: async (input) => {
        assert.equal(input.includeMinuteBars, true);
        calls.push('verified-minute');
        return {
          verified: true,
          open: true,
          regularSession: true,
          minuteBars: [
            {
              at: '2026-10-14T13:59:00Z',
              open: 100,
              high: 106,
              low: 99,
              close: 105,
              volume: 1000,
            },
          ],
        };
      },
      getUsMinuteBars: async () => assert.fail('duplicate US minute request'),
      getQuote: async () => {
        calls.push('quote');
        return { price: 105, at: new Date(time).toISOString() };
      },
    },
  });
  const result = await provider.collect(asset);
  assert.equal(result.brokerPaperEligible, true);
  assert.deepEqual(calls, ['daily', 'verified-minute', 'quote']);
});

void test('domestic closed snapshots skip minute requests and reuse the same receipt without becoming tradable', async () => {
  let time = Date.parse('2026-10-14T08:00:00Z');
  const first = time;
  let quotes = 0,
    sessions = 0;
  const provider = createKisMarketProvider({
    now: () => time,
    adapter: {
      getDomesticDailyBars: async () => bars,
      getMarketStatus: async () => {
        sessions++;
        return { verified: false, open: false, regularSession: false };
      },
      getDomesticMinuteBars: async () =>
        assert.fail('closed KR minute request'),
      getQuote: async () => {
        quotes++;
        return { price: 105, at: new Date(time).toISOString() };
      },
    },
  });
  const equity = { symbol: '005930.KS', currency: 'KRW' };
  const round = {};
  await provider.collect(equity, { round });
  await provider.collect({ symbol: '000660.KS', currency: 'KRW' }, { round });
  time += 60_000;
  const cached = await provider.collect(equity);
  assert.equal(sessions, 1);
  assert.equal(quotes, 2);
  assert.equal(cached.state, 'closed');
  assert.equal(cached.tradable, false);
  assert.equal(cached.intraday.receivedAt, null);
  assert.equal(cached.at, new Date(first).toISOString());
});
