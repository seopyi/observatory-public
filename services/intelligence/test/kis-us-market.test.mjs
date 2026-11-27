import test from 'node:test';
import assert from 'node:assert/strict';
import {
  usSession,
  usLocalTime,
  usTradingMinuteIsValid,
} from '../src/trading/kis-us-session.mjs';
import { createKisMarketReaders } from '../src/trading/kis-market-readers.mjs';
import {
  createKisMarketProvider,
  parseKisUsMarketData,
} from '../src/trading/kis-market-data.mjs';
import {
  createMarketProvider,
  WATCHLIST,
} from '../src/trading/market-data.mjs';
import { createKisPaperAdapter } from '../src/trading/kis-paper-adapter.mjs';
import { brokerPaperLimitPrice } from '../src/trading/price-limits.mjs';
const iso = (at) => new Date(at).toISOString();
test('US experiment symbols remain on KIS when the screener selects only domestic stocks', async () => {
  const seen = [];
  const yahoo = [];
  const provider = createKisMarketProvider({ adapter: {} });
  const collect = createMarketProvider({
    kisProvider: {
      ...provider,
      collect: async (asset) => {
        seen.push(asset.symbol);
        return {
          ...asset,
          provider: 'KIS Open API paper REST',
          synthetic: false,
          state: 'closed',
        };
      },
    },
    fetchImpl: async (url) => {
      yahoo.push(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      throw new Error('public research feed unavailable');
    },
  });
  const frame = await collect([WATCHLIST[0]]);
  for (const symbol of ['AAPL', 'MSFT', 'NVDA']) {
    assert(seen.includes(symbol));
    assert.equal(
      frame.instruments.find((asset) => asset.symbol === symbol)?.provider,
      'KIS Open API paper REST',
    );
    assert(yahoo.every((url) => !url.includes(`/chart/${symbol}?`)));
  }
});
test('US calendars honor holidays, early closes, DST and fail closed beyond published years', () => {
  assert.equal(
    iso(usSession(Date.parse('2026-10-02T14:00Z')).start),
    '2026-10-02T13:30:00.000Z',
  );
  assert.equal(
    iso(usSession(Date.parse('2026-11-02T15:00Z')).start),
    '2026-11-02T14:30:00.000Z',
  );
  for (const date of [
    '2026-07-03',
    '2026-11-26',
    '2026-12-25',
    '2027-12-24',
    '2026-10-03',
  ])
    assert.equal(usSession(usLocalTime(date, '10:00')).orderAllowed, false);
  const early = usSession(usLocalTime('2026-11-27', '12:59'));
  assert.equal(early.earlyClose, true);
  assert.equal(early.orderAllowed, true);
  assert.equal(usSession(early.end).orderAllowed, false);
  assert.equal(usSession(usLocalTime('2029-01-02', '10:00')).verified, false);
});
test('US entry requires a completed recent same-session trade, not premarket or a forming bar', () => {
  const at = usLocalTime('2026-10-02', '09:33');
  assert.equal(usTradingMinuteIsValid(iso(at - 60000), at), true);
  for (const minute of [at, at + 60000, at - 240000, at - 86400000])
    assert.equal(usTradingMinuteIsValid(iso(minute), at), false);
});
test('US readers use adjusted confirmed days and actual New York minute timestamps', async () => {
  const now = usLocalTime('2026-10-02', '10:00');
  const calls = [];
  const readers = createKisMarketReaders(
    async (path, options) => {
      calls.push({ path, ...options });
      if (path.endsWith('/dailyprice'))
        return {
          body: {
            output2: Array.from({ length: 100 }, (_, i) => ({
              xymd: new Date(Date.parse('2026-10-02T12:00Z') - i * 86400000)
                .toISOString()
                .slice(0, 10)
                .replaceAll('-', ''),
              open: '200',
              high: '210',
              low: '190',
              clos: '205',
              tvol: '100000',
            })),
          },
        };
      return {
        body: {
          output2: [
            {
              xymd: '20261002',
              xhms: '095900',
              open: '205',
              high: '206',
              low: '204',
              last: '205',
              evol: '10000',
            },
          ],
        },
      };
    },
    () => now,
  );
  const bars = await readers.getUsDailyBars({
    symbol: 'AAPL',
    exchange: 'NASD',
  });
  assert.ok(bars.every((b) => b.date < '2026-10-02'));
  assert.equal(calls[0].params.MODP, '1');
  const minutes = await readers.getUsMinuteBars({
    symbol: 'AAPL',
    exchange: 'NASD',
  });
  assert.equal(minutes[0].at, '2026-10-02T13:59:00.000Z');
  const input = {
    asset: { symbol: 'AAPL', currency: 'USD' },
    bars,
    minutes,
    quote: { price: 205, at: iso(now) },
    marketStatus: { verified: true, open: true },
    receivedAt: now,
  };
  assert.equal(parseKisUsMarketData(input).brokerPaperEligible, true);
  assert.equal(
    parseKisUsMarketData({ ...input, minutes: [] }).brokerPaperEligible,
    false,
  );
  assert.equal(
    parseKisUsMarketData({
      ...input,
      quote: { price: 205, at: iso(now - 31000) },
    }).brokerPaperEligible,
    false,
  );
});
test('US buying power is required and reserved buys are included once in paper valuation cash', async () => {
  let power = {
    tr_crcy_cd: 'USD',
    ovrs_ord_psbl_amt: '99799.50',
    exrt: '1359.6',
  };
  let clock = 0;
  const adapter = createKisPaperAdapter({
    appKey: 'test',
    appSecret: 'test',
    account: '12345678',
    monotonicNow: () => (clock += 10000),
    fetchImpl: async (url) =>
      new Response(
        JSON.stringify(
          String(url).endsWith('/oauth2/tokenP')
            ? { access_token: 'test', expires_in: 86400 }
            : new URL(url).pathname.endsWith('/inquire-psamount')
              ? { rt_cd: '0', output: power }
              : { rt_cd: '0', output1: [], output2: [{}] },
        ),
      ),
  });
  const account = await adapter.getAccount({
    market: 'US',
    openOrders: [{ side: 'buy', remainingQuantity: 1, limitPrice: 200.5 }],
  });
  assert.equal(account.buyingPower, 99799.5);
  assert.equal(account.cash, 100000);
  assert.equal(account.cashBasis, 'paper-buying-power');
  power = {};
  await assert.rejects(
    adapter.getAccount({ market: 'US' }),
    (e) => e.code === 'KIS_CASH_UNKNOWN',
  );
  assert.equal(
    brokerPaperLimitPrice({ market: 'US', price: 330.9702 }),
    330.97,
  );
});
test('US orders cannot cross a session close while waiting for the shared slot', async () => {
  let now = usLocalTime('2026-11-27', '12:59:59'),
    slots = 0,
    posts = 0;
  const adapter = createKisPaperAdapter({
    appKey: 'test',
    appSecret: 'test',
    account: '12345678',
    submissionEnabled: true,
    now: () => now,
    scheduleRequest: async (send) => {
      if (++slots === 3) now += 1000;
      return send();
    },
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP'))
        return new Response(
          JSON.stringify({ access_token: 'test', expires_in: 86400 }),
        );
      if (init.method === 'POST') posts++;
      return new Response(
        JSON.stringify({ rt_cd: '0', output: { last: '205' } }),
      );
    },
  });
  const q = await adapter.getQuote({ symbol: 'AAPL', exchange: 'NASD' });
  await assert.rejects(
    adapter.submitOrder({
      clientOrderId: 'close-boundary',
      symbol: 'AAPL',
      exchange: 'NASD',
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: 205,
      quoteAt: q.at,
    }),
    (e) => e.code === 'KIS_MARKET_CLOSED' && e.lookupRequired !== true,
  );
  assert.equal(posts, 0);
});
