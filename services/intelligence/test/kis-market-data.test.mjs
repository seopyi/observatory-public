import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createKisMarketReaders,
  KIS_MARKET_API_CONTRACT,
} from '../src/trading/kis-market-readers.mjs';
import {
  createKisMarketProvider,
  parseKisMarketData,
  KIS_MARKET_PROVIDER,
} from '../src/trading/kis-market-data.mjs';
import {
  createMarketProvider,
  WATCHLIST,
} from '../src/trading/market-data.mjs';
import { createKisPaperAdapter } from '../src/trading/kis-paper-adapter.mjs';

const now = Date.parse('2026-10-01T01:10:30Z');
const day = (at) => new Date(at).toISOString().slice(0, 10);
const daily = Array.from({ length: 300 }, (_, i) => {
  const date = day(now - (300 - i) * 86_400_000);
  return {
    date,
    at: `${date}T00:00:00+09:00`,
    open: 80_000,
    high: 81_000,
    low: 79_000,
    close: 80_000,
    adjustedClose: 80_000,
    volume: 10_000,
  };
});
const minutes = Array.from({ length: 11 }, (_, i) => ({
  at: `2026-10-01T01:${String(i).padStart(2, '0')}:00.000Z`,
  open: 80_000,
  high: 80_100,
  low: 79_900,
  close: 80_000,
  volume: 1_000,
}));
const input = (patch = {}) => ({
  asset: WATCHLIST[0],
  bars: daily,
  minutes,
  quote: {
    price: 80_000,
    referencePrice: 80_000,
    at: new Date(now).toISOString(),
  },
  marketStatus: { verified: true, open: true },
  receivedAt: now,
  ...patch,
});

test('KIS snapshots use only completed minutes and adjusted daily history with the broker reference price', () => {
  const result = parseKisMarketData(input());
  assert.equal(result.provider, KIS_MARKET_PROVIDER);
  assert.equal(result.state, 'ready');
  assert.equal(result.brokerPaperEligible, true);
  assert.equal(result.availableQuantity, 10);
  assert.equal(result.priceLimits.referencePrice, 80_000);
  assert.equal(result.indicators.historyCount, 300);
  assert.equal(result.intraday.oneMinute.length, 10);
  assert.equal(result.intraday.fiveMinute.length, 2);
  assert.ok(
    result.intraday.oneMinute.every(
      (bar) => Date.parse(bar.at) + 60_000 <= now,
    ),
  );
});

test('missing, old, future minutes, unverified sessions and absent broker reference prices cannot authorize entry', () => {
  for (const patch of [
    { minutes: [] },
    { minutes: minutes.slice(0, 2) },
    {
      minutes: minutes.map((bar) => ({
        ...bar,
        at: '2026-10-01T01:11:00.000Z',
      })),
    },
    { marketStatus: { verified: false, open: true } },
    { marketStatus: { verified: true, open: false } },
    { quote: { price: 80_000, at: new Date(now).toISOString() } },
    {
      quote: {
        price: 80_000,
        referencePrice: 80_000,
        at: new Date(now + 1000).toISOString(),
      },
    },
  ]) {
    const result = parseKisMarketData(input(patch));
    assert.equal(result.tradable, false, JSON.stringify(patch));
    assert.equal(result.brokerPaperEligible, false);
  }
});

test('closing auction keeps today’s final continuous minute valid but still requires a fresh quote', () => {
  const receivedAt = Date.parse('2026-10-01T06:28:00Z');
  const finalMinutes = [{ ...minutes[0], at: '2026-10-01T06:19:00Z' }];
  const quote = {
    price: 80_000,
    referencePrice: 80_000,
    at: new Date(receivedAt).toISOString(),
  };
  const result = parseKisMarketData(
    input({
      receivedAt,
      quote,
      minutes: finalMinutes,
      marketStatus: {
        verified: true,
        open: true,
        regularSession: true,
        phase: 'closing-auction',
      },
    }),
  );
  assert.equal(result.brokerPaperEligible, true);
  assert.equal(result.executionPhase, 'closing-auction');
  assert.equal(
    parseKisMarketData(
      input({
        receivedAt,
        quote: { ...quote, at: new Date(receivedAt - 31_000).toISOString() },
        minutes: finalMinutes,
      }),
    ).brokerPaperEligible,
    false,
  );
  assert.equal(
    parseKisMarketData(
      input({
        receivedAt,
        quote,
        minutes: [{ ...finalMinutes[0], at: '2026-09-30T06:19:00Z' }],
      }),
    ).brokerPaperEligible,
    false,
  );
});

test('paper calendar fallback verifies the closing auction only with today’s positive-volume end-of-session evidence', async () => {
  for (const [date, minute, volume, expected] of [
    ['20261002', '151900', '100', true],
    ['20261001', '151900', '100', false],
    ['20261002', '151600', '100', false],
    ['20261002', '151900', '0', false],
  ]) {
    let time = Date.parse('2026-10-02T06:28:00Z');
    let clock = 0;
    const adapter = createKisPaperAdapter({
      appKey: 'test-key',
      appSecret: 'test-secret',
      account: '12345678',
      now: () => time,
      monotonicNow: () => (clock += 10000),
      sleepImpl: async () => undefined,
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/oauth2/tokenP')
          return new Response(
            JSON.stringify({ access_token: 'test-token', expires_in: 86400 }),
          );
        if (path.endsWith('/chk-holiday'))
          return new Response(JSON.stringify({ msg_cd: 'EGW02006' }), {
            status: 500,
          });
        return new Response(
          JSON.stringify({
            rt_cd: '0',
            output2: [
              {
                stck_bsop_date: date,
                stck_cntg_hour: minute,
                stck_oprc: '80000',
                stck_hgpr: '80100',
                stck_lwpr: '79900',
                stck_prpr: '80000',
                cntg_vol: volume,
              },
            ],
          }),
        );
      },
    });
    const status = await adapter.getMarketStatus({ symbol: '005930.KS' });
    assert.equal(status.open, expected);
    assert.equal(status.phase, 'closing-auction');
    time = Date.parse('2026-10-02T06:30:00Z');
    assert.equal(
      (await adapter.getMarketStatus({ symbol: '005930.KS' })).open,
      false,
    );
  }
});

test('KIS daily pagination uses actual stock close fields, excludes today and requests adjusted prices', async () => {
  const calls = [];
  const reader = createKisMarketReaders(
    async (path, options) => {
      calls.push({ path, ...options });
      const end = options.params.FID_INPUT_DATE_2;
      const eligible = daily
        .filter((bar) => bar.date.replaceAll('-', '') <= end)
        .slice(-100)
        .reverse();
      return {
        body: {
          output2: eligible.map((bar) => ({
            stck_bsop_date: bar.date.replaceAll('-', ''),
            stck_clpr: '80000',
            stck_oprc: '80000',
            stck_hgpr: '81000',
            stck_lwpr: '79000',
            acml_vol: '10000',
          })),
        },
      };
    },
    () => now,
  );
  const bars = await reader.getDomesticDailyBars({ symbol: '005930.KS' });
  assert.equal(bars.length, 252);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].path, KIS_MARKET_API_CONTRACT.daily.path);
  assert.equal(calls[0].params.FID_INPUT_DATE_2, '20260930');
  assert.equal(calls[0].params.FID_ORG_ADJ_PRC, '0');
  assert.ok(
    calls[1].params.FID_INPUT_DATE_2 < calls[0].params.FID_INPUT_DATE_2,
  );
  assert.ok(
    bars.every((bar) => bar.date < '2026-10-01' && bar.close === 80_000),
  );
  assert.equal(new Set(bars.map((bar) => bar.date)).size, 252);
});

test('KIS invalid OHLC and insufficient history fail closed', async () => {
  const reader = createKisMarketReaders(
    async () => ({
      body: {
        output2: [
          {
            stck_bsop_date: '20260930',
            stck_clpr: '80000',
            stck_oprc: '90000',
            stck_hgpr: '81000',
            stck_lwpr: '79000',
            acml_vol: '10000',
          },
        ],
      },
    }),
    () => now,
  );
  await assert.rejects(
    reader.getDomesticDailyBars({ symbol: '005930.KS' }),
    /65개/,
  );
  await assert.rejects(
    reader.getDomesticDailyBars({ symbol: 'AAPL' }),
    /종목코드/,
  );
});

test('KIS session caches daily history and accumulates minutes without retaining the forming minute', async () => {
  let dailyCalls = 0;
  const adapter = {
    getDomesticDailyBars: async () => {
      dailyCalls += 1;
      return daily;
    },
    getMarketStatus: async () => ({ verified: true, open: true }),
    getQuote: async () => input().quote,
    getDomesticMinuteBars: async () => minutes,
  };
  const provider = createKisMarketProvider({ adapter, now: () => now });
  await provider.collect(WATCHLIST[0]);
  const result = await provider.collect(WATCHLIST[0]);
  assert.equal(dailyCalls, 1);
  assert.equal(result.intraday.oneMinute.length, 10);
  assert.equal(provider.supports(WATCHLIST[4]), true);
});

test('a failed KIS target cannot fall back to Yahoo or be mislabeled as KIS', async () => {
  const yahooCalls = [];
  const collect = createMarketProvider({
    now: () => now,
    fetchImpl: async (url) => {
      yahooCalls.push(
        typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      );
      throw new Error('test-public-feed-unavailable');
    },
    kisProvider: {
      symbols: ['005930.KS'],
      supports: (asset) => asset.symbol === '005930.KS',
      collect: async () => {
        throw new Error('KIS failed');
      },
    },
  });
  const frame = await collect([WATCHLIST[0]]);
  const stock = frame.instruments.find((asset) => asset.symbol === '005930.KS');
  assert.equal(stock.state, 'error');
  assert.equal(stock.provider, KIS_MARKET_PROVIDER);
  assert.equal(stock.tradable, false);
  assert.ok(yahooCalls.every((url) => !url.includes('005930')));
});

test('unsupported paper calendars require actual completed trading today, never a weekday assumption', async () => {
  let time = now;
  let clock = 0;
  let holidayCalls = 0;
  let volume = '100';
  let date = '20261001';
  const adapter = createKisPaperAdapter({
    appKey: 'test-key',
    appSecret: 'test-secret',
    account: '12345678',
    now: () => time,
    monotonicNow: () => (clock += 10000),
    sleepImpl: async () => undefined,
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path === '/oauth2/tokenP')
        return new Response(
          JSON.stringify({ access_token: 'test-token', expires_in: 86400 }),
        );
      if (path.endsWith('/chk-holiday')) {
        holidayCalls += 1;
        return new Response(JSON.stringify({ msg_cd: 'EGW02006' }), {
          status: 500,
        });
      }
      assert.ok(path.endsWith('/inquire-time-itemchartprice'));
      return new Response(
        JSON.stringify({
          rt_cd: '0',
          output2: [
            {
              stck_bsop_date: date,
              stck_cntg_hour: '100900',
              stck_oprc: '80000',
              stck_hgpr: '80100',
              stck_lwpr: '79900',
              stck_prpr: '80000',
              cntg_vol: volume,
            },
            {
              stck_bsop_date: date,
              stck_cntg_hour: '101100',
              stck_oprc: '80000',
              stck_hgpr: '80100',
              stck_lwpr: '79900',
              stck_prpr: '80000',
              cntg_vol: '100',
            },
          ],
        }),
      );
    },
  });
  const current = await adapter.getMarketStatus({
    market: 'KR',
    symbol: '005930.KS',
  });
  assert.equal(current.verified, true);
  assert.equal(current.open, true);
  assert.equal(current.officialOpenDay, null);
  assert.equal(current.verificationMethod, 'completed-kis-minute');
  time += 31000;
  volume = '0';
  assert.equal(
    (await adapter.getMarketStatus({ symbol: '005930.KS' })).open,
    false,
  );
  time += 31000;
  volume = '100';
  date = '20260930';
  assert.equal(
    (await adapter.getMarketStatus({ symbol: '005930.KS' })).open,
    false,
  );
  time = Date.parse('2026-10-01T09:00:00Z');
  const closed = await adapter.getMarketStatus({ symbol: '005930.KS' });
  assert.equal(closed.open, false);
  assert.equal(closed.regularSession, false);
  assert.equal(holidayCalls, 1);
});
