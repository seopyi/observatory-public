import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMarketProvider,
  WATCHLIST,
} from '../src/trading/market-data.mjs';
import { marketCollectionHealth } from '../src/trading/market-health.mjs';

const at = Date.parse('2026-10-01T09:00:00Z');
const asset = WATCHLIST.find((item) => item.symbol === 'AAPL');
const flush = () => new Promise((resolve) => setImmediate(resolve));

void test('a fetch ignoring abort times out, keeps error quotes nontradable, and cannot apply a late rate limit', async () => {
  let finish;
  let requestSignal;
  let calls = 0;
  const collect = createMarketProvider({
    now: () => at,
    requestTimeoutMs: 15,
    fetchImpl: (_url, { signal }) => {
      if (++calls > 1) return { ok: false, status: 503 };
      requestSignal = signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const frame = await collect([asset]);
  assert.equal(frame.instruments[0].state, 'error');
  assert.equal(frame.instruments[0].tradable, false);
  assert.equal(frame.instruments[0].price, undefined);
  assert.match(frame.instruments[0].detail, /시간 초과/);
  assert.equal(requestSignal.aborted, true);
  finish({ ok: false, status: 429 });
  await flush();
  const beforeRetry = calls;
  await collect([asset]);
  assert.ok(calls > beforeRetry, 'late 429 must not suppress the retry');
});

void test('JSON body deadline releases the batch and late history cannot populate its cache', async () => {
  let finish;
  let requestSignal;
  let dailyCalls = 0;
  const collect = createMarketProvider({
    now: () => at,
    requestTimeoutMs: 15,
    fetchImpl: (url, { signal }) => {
      if (url.includes('/AAPL?interval=1d')) {
        dailyCalls++;
        if (dailyCalls === 1) {
          requestSignal = signal;
          return {
            ok: true,
            json: () =>
              new Promise((resolve) => {
                finish = resolve;
              }),
          };
        }
      }
      return { ok: false, status: 503 };
    },
  });
  assert.match((await collect([asset])).instruments[0].detail, /시간 초과/);
  assert.equal(requestSignal.aborted, true);
  finish({ chart: { result: [] } });
  await flush();
  await collect([asset]);
  assert.equal(dailyCalls, 2, 'abandoned history must be fetched again');
});

void test('cycle cancellation stops the provider batch even when an in-flight fetch ignores abort', async () => {
  let calls = 0;
  const controller = new AbortController();
  const collect = createMarketProvider({
    fetchImpl: () => {
      calls++;
      if (calls === 2)
        queueMicrotask(() => controller.abort(new Error('cycle expired')));
      return new Promise(() => {});
    },
  });
  await assert.rejects(
    collect([asset], { signal: controller.signal }),
    /cycle expired/,
  );
  assert.equal(calls, 2, 'must not start the next group');
  await assert.rejects(
    collect([asset], { signal: controller.signal }),
    /cycle expired/,
  );
  assert.equal(calls, 2);
});

void test('health exposes stale persisted collection after startup grace, including closed markets and future receipts', () => {
  const health = (time, startedAt = at - 600_000) =>
    marketCollectionHealth(time, { now: at, startedAt });
  assert.equal(health(new Date(at - 60_000).toISOString()).status, 'current');
  assert.equal(health(new Date(at - 300_000).toISOString()).status, 'current');
  assert.equal(health(new Date(at - 300_001).toISOString()).status, 'stale');
  assert.equal(health(null).status, 'stale');
  assert.equal(marketCollectionHealth(null, { now: at }).status, 'stale');
  assert.equal(health('invalid').status, 'stale');
  assert.equal(health(new Date(at + 60_000).toISOString()).status, 'stale');
  assert.equal(health(null, at - 179_999).status, 'starting');
  assert.equal(health(null, at - 180_000).status, 'stale');
  assert.equal(health(new Date(at - 1).toISOString(), at).status, 'current');
});
