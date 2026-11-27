import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoordinatedKisPaperAdapter } from '../src/trading/kis-coordinated-adapter.mjs';

const credentials = {
  appKey: 'test-app',
  appSecret: 'test-secret',
  account: '12345678',
  accountProductCode: '01',
  now: () => Date.parse('2026-10-02T05:00:00Z'),
};
const response = (body) => new Response(JSON.stringify(body));
const token = () => response({ access_token: 'test-token', expires_in: 86400 });
const pool = (onLock = () => undefined) => ({
  async connect() {
    return {
      async query(sql) {
        if (sql.includes('pg_advisory_lock')) onLock();
        return { rows: [{ locked: true }] };
      },
      release() {},
    };
  },
});

void test('a quota-cooled account read requeues before lower-priority work without a second adapter backoff', async () => {
  let notify;
  const limited = new Promise((resolve) => {
    notify = resolve;
  });
  const events = [],
    waits = [];
  let attempts = 0;
  const adapter = createCoordinatedKisPaperAdapter({
    ...credentials,
    pool: pool(),
    sleepImpl: async (ms) => {
      waits.push(ms);
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      const urgent =
        new URL(url).searchParams.get('FID_INPUT_ISCD') === '005930';
      if (urgent && ++attempts === 1) {
        events.push('limited');
        notify();
        return new Response(
          JSON.stringify({ rt_cd: '1', msg_cd: 'EGW00215' }),
          { status: 500 },
        );
      }
      events.push(urgent ? 'account-retry' : 'background');
      return response({ rt_cd: '0', output: { stck_prpr: '80000' } });
    },
  });
  await adapter.health();
  const account = adapter.getQuote({ symbol: '005930.KS', priority: 8 });
  await limited;
  const background = adapter.getQuote({ symbol: '000660.KS', priority: 2 });
  const [quote] = await Promise.all([account, background]);
  assert.equal(quote.price, 80000);
  assert.deepEqual(events, ['limited', 'account-retry', 'background']);
  assert.deepEqual(
    waits,
    [],
    'the coordinated cooldown already applied the quota wait',
  );
  assert.equal(attempts, 2);
  assert.equal(adapter.requestBudget().rateLimitResponses, 1);
  const first = adapter
    .requestBudget()
    .recentRequests.find((q) => q.method === 'GET');
  assert.ok(
    first.operationMs >= 2900,
    'shared cooldown remains inside the account slot',
  );
  assert.equal(adapter.requestBudget().minimumSpacingMs, 1200);
});

void test('a paper order whose response body stalls remains ambiguous and is never resent', async () => {
  let posts = 0;
  const adapter = createCoordinatedKisPaperAdapter({
    ...credentials,
    pool: pool(),
    submissionEnabled: true,
    timeoutMs: 80,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return response({
          rt_cd: '0',
          output: { stck_prpr: '80000', stck_sdpr: '80000' },
        });
      posts += 1;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{'));
          },
        }),
      );
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  await assert.rejects(
    adapter.submitOrder({
      symbol: '005930.KS',
      clientOrderId: 'test',
      orderType: 'limit',
      side: 'buy',
      quantity: 1,
      limitPrice: 80000,
      quoteAt: quote.at,
    }),
    (error) => error.lookupRequired === true,
  );
  assert.equal(posts, 1);
  assert.equal(adapter.requestBudget().requests, 3);
  assert.equal(adapter.requestBudget().pending, 0);
  const timings = adapter.requestBudget().recentRequests;
  assert.deepEqual(
    timings.map((r) => r.method),
    ['POST', 'GET', 'POST'],
  );
  assert.equal(timings[0].path, '/oauth2/tokenP');
  assert.equal(timings[2].path, '/uapi/domestic-stock/v1/trading/order-cash');
  assert.equal(timings[2].failurePhase, 'operation');
  assert.equal(timings[2].outcome, 'rejected');
  assert.ok(timings[2].operationMs >= 70);
  for (const secret of ['test-app', 'test-secret', 'test-token', '12345678'])
    assert.equal(
      JSON.stringify(adapter.requestBudget()).includes(secret),
      false,
    );
});

void test('quote expiry is checked after acquiring the cross-process account slot', async () => {
  let time = Date.parse('2026-10-01T01:00:00Z');
  let posts = 0;
  const adapter = createCoordinatedKisPaperAdapter({
    ...credentials,
    pool: pool(() => {
      time += 11000;
    }),
    submissionEnabled: true,
    now: () => time,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return response({ rt_cd: '0', output: { stck_prpr: '80000' } });
      posts += 1;
      throw new Error('expired order must never reach fetch');
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  await assert.rejects(
    adapter.submitOrder({
      symbol: '005930.KS',
      clientOrderId: 'test-expiry',
      orderType: 'limit',
      side: 'buy',
      quantity: 1,
      limitPrice: 80000,
      quoteAt: quote.at,
    }),
    (error) => error.code === 'KIS_QUOTE_EXPIRED',
  );
  assert.equal(posts, 0);
});

void test('a quota-rejected order triggers account cooldown without repeating its POST', async () => {
  let posts = 0;
  const adapter = createCoordinatedKisPaperAdapter({
    ...credentials,
    pool: pool(),
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return response({
          rt_cd: '0',
          output: { stck_prpr: '80000', stck_sdpr: '80000' },
        });
      posts += 1;
      return response({
        rt_cd: '1',
        msg_cd: 'EGW00201',
        msg1: 'paper quota exceeded',
      });
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  await assert.rejects(
    adapter.submitOrder({
      symbol: '005930.KS',
      clientOrderId: 'quota-test',
      orderType: 'limit',
      side: 'buy',
      quantity: 1,
      limitPrice: 80000,
      quoteAt: quote.at,
    }),
    (error) => error.code === 'EGW00201' && error.lookupRequired !== true,
  );
  assert.equal(posts, 1);
  assert.equal(adapter.requestBudget().rateLimitResponses, 1);
  assert.equal(adapter.requestBudget().pending, 0);
});
