import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMarketProvider,
  WATCHLIST,
} from '../src/trading/market-data.mjs';
import { withDeadline } from '../src/lib/deadline.mjs';

void test('independent public collection cannot delay the KIS batch until the whole round expires', async () => {
  let startKis;
  const kisStarted = new Promise((resolve) => {
    startKis = resolve;
  });
  let publicActive = 0;
  let publicMaximum = 0;
  let kisActive = 0;
  let kisMaximum = 0;
  const progress = [];
  const kis = {
    symbols: ['005930.KS', '000660.KS', 'AAPL', 'MSFT', 'NVDA'],
    supports(asset) {
      return (
        this.symbols.includes(asset.symbol) ||
        ['SPY', '^KS11', '^KQ11'].includes(asset.symbol)
      );
    },
    async collect(asset, { signal }) {
      signal.throwIfAborted();
      kisActive++;
      kisMaximum = Math.max(kisMaximum, kisActive);
      startKis();
      await new Promise((resolve) => setImmediate(resolve));
      kisActive--;
      return { ...asset, synthetic: false, state: 'closed', tradable: false };
    },
  };
  const collect = createMarketProvider({
    kisProvider: kis,
    fetchImpl: async () => {
      publicActive++;
      publicMaximum = Math.max(publicMaximum, publicActive);
      await kisStarted;
      publicActive--;
      return new Response('{}', { status: 503 });
    },
  });
  const frame = await withDeadline(
    (signal) =>
      collect([], { signal, onProgress: (value) => progress.push(value) }),
    {
      timeoutMs: 1000,
      message: 'independent collection was serialized',
    },
  );
  assert.ok(publicMaximum <= 2 && publicMaximum > 0);
  assert.ok(kisMaximum <= 2 && kisMaximum > 0);
  assert.equal(progress[0].public.completed, 0);
  assert.equal(progress[0].kis.completed, 0);
  assert.equal(progress.at(-1).public.completed, progress.at(-1).public.total);
  assert.equal(progress.at(-1).kis.completed, progress.at(-1).kis.total);
  assert.equal(
    frame.instruments.filter((asset) => asset.state === 'closed').length,
    5,
  );
  assert.equal(
    frame.benchmarks.filter((asset) => asset.state === 'closed').length,
    3,
  );
  assert.ok(
    frame.benchmarks.some(
      (asset) => asset.state === 'error' && asset.tradable === false,
    ),
  );
});

void test('whole-round cancellation stops both providers and late KIS results cannot start another batch', async () => {
  const controller = new AbortController();
  const late = [];
  let publicCalls = 0;
  let kisCalls = 0;
  const collect = createMarketProvider({
    kisProvider: {
      symbols: ['005930.KS', '000660.KS', 'AAPL', 'MSFT', 'NVDA'],
      supports(asset) {
        return this.symbols.includes(asset.symbol);
      },
      collect(asset) {
        kisCalls++;
        return new Promise((resolve) =>
          late.push(() =>
            resolve({ ...asset, synthetic: false, state: 'closed' }),
          ),
        );
      },
    },
    fetchImpl: async () => {
      publicCalls++;
      return new Promise((resolve) =>
        late.push(() => resolve(new Response('{}', { status: 503 }))),
      );
    },
  });
  const pending = collect([], { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(kisCalls, 2);
  assert.equal(publicCalls, 2);
  controller.abort(new Error('round abandoned'));
  await assert.rejects(pending, /round abandoned/);
  for (const finish of late) finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(kisCalls, 2);
  assert.equal(publicCalls, 2);
});

void test('KIS deadline keeps completed US and public quotes, labels missing symbols nontradable and discards late prices', async () => {
  const now = Date.parse('2026-11-13T15:00:05Z');
  const started = [],
    late = [];
  const collect = createMarketProvider({
    now: () => now,
    providerTimeoutMs: 35,
    requestTimeoutMs: 100,
    kisProvider: {
      symbols: ['AAPL', 'MSFT', 'NVDA'],
      supports: (asset) =>
        ['AAPL', 'MSFT', 'NVDA', 'SPY', '^KS11'].includes(asset.symbol),
      collect(asset, { signal }) {
        started.push(asset.symbol);
        const result = {
          ...asset,
          synthetic: false,
          state: 'ready',
          tradable: true,
          price: 105,
          at: new Date(now).toISOString(),
        };
        if (asset.symbol === 'SPY' || asset.symbol === 'AAPL') return result;
        return new Promise((resolve) =>
          late.push(() => {
            assert.equal(signal.aborted, true);
            resolve(result);
          }),
        );
      },
    },
    fetchImpl: async (url) => {
      const symbol = decodeURIComponent(
        new URL(url).pathname.split('/').at(-1),
      );
      const currency = symbol === 'AMZN' || symbol === '^GSPC' ? 'USD' : 'KRW';
      const timestamp = Array.from(
        { length: 100 },
        (_, i) => (now - (101 - i) * 86400000) / 1000,
      );
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp,
                meta: {
                  symbol,
                  currency,
                exchangeName: [...WATCHLIST, {symbol:'^GSPC',exchange:'SNP'},{symbol:'^KQ11',exchange:'KOE'}].find((asset) => asset.symbol === symbol)?.exchange,
                  exchangeTimezoneName:
                    currency === 'USD' ? 'America/New_York' : 'Asia/Seoul',
                  regularMarketTime: Math.floor(now / 1000),
                  regularMarketPrice: 101,
                  currentTradingPeriod: {
                    regular: {
                      start: Math.floor(now / 1000) - 1200,
                      end: Math.floor(now / 1000) + 1800,
                    },
                  },
                },
                indicators: {
                  quote: [
                    {
                      open: Array(100).fill(100),
                      high: Array(100).fill(105),
                      low: Array(100).fill(98),
                      close: Array(100).fill(101),
                      volume: Array(100).fill(1000),
                    },
                  ],
                  adjclose: [{ adjclose: Array(100).fill(101) }],
                },
              },
            ],
          },
        }),
      );
    },
  });
  const frame = await collect(WATCHLIST);
  assert.deepEqual(started.slice(0, 2), ['SPY', 'AAPL']);
  const missing = frame.instruments.find((q) => q.symbol === 'MSFT');
  assert.equal(
    frame.instruments.find((q) => q.symbol === 'AMZN').state,
    'ready',
  );
  assert.equal(frame.instruments.find((q) => q.symbol === 'AAPL').price, 105);
  assert.equal(frame.collectionCoverage.kis.timedOut, true);
  assert.equal(frame.collectionCoverage.kis.usable, 2);
  assert.equal(missing.brokerPaperEligible, false);
  assert.equal(missing.price, undefined);
  const before = structuredClone(frame);
  for (const finish of late) finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(frame, before);
});
