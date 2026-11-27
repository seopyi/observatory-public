import test from 'node:test';
import assert from 'node:assert/strict';
import { createKisRequestScheduler } from '../src/trading/kis-request-scheduler.mjs';

void test('request timings separate queue, shared lock, pacing and response work without exposing request data', async () => {
  let time = 0;
  const scheduler = createKisRequestScheduler({
    account: 'timing-fixture',
    queueClock: () => time,
    pool: {
      async connect() {
        time += 250;
        return {
          async query(sql) {
            if (sql.includes('pg_advisory_lock')) time += 1000;
            if (sql.includes('pg_advisory_unlock')) time += 30;
          },
          release() {},
        };
      },
    },
    sleep: async (delay) => {
      time += delay;
    },
  });
  let finish;
  const first = scheduler.run(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    {
      path: '/uapi/test/quote',
      method: 'GET',
      priority: 10,
      headers: { authorization: 'secret' },
      body: { account: 'secret' },
    },
  );
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  const controller = new AbortController();
  const cancelled = scheduler.run(
    () => assert.fail('cancelled read must not send'),
    {
      signal: controller.signal,
      priority: 8,
      path: '/uapi/test/executions?account=secret',
      method: 'GET',
    },
  );
  const rejection = assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(scheduler.status().activeRequest.phase, 'operation');
  time += 80;
  controller.abort();
  finish('response');
  assert.equal(await first, 'response');
  await rejection;
  const status = scheduler.status();
  const [received, aborted] = status.recentRequests;
  assert.equal(received.queueWaitMs, 0);
  assert.equal(received.lockWaitMs, 1250);
  assert.equal(received.pacingWaitMs, 1200);
  assert.equal(received.operationMs, 80);
  assert.equal(received.releaseMs, 30);
  assert.equal(received.elapsedMs, 2560);
  assert.equal(received.outcome, 'resolved');
  assert.equal(aborted.queueWaitMs, 110);
  assert.equal(aborted.outcome, 'aborted');
  assert.equal(aborted.failurePhase, 'queue');
  assert.equal(aborted.dispatchedAt, null);
  assert.equal(aborted.operationMs, null);
  assert.equal(aborted.path, null);
  assert.equal(status.requests, 1);
  assert.equal(status.pending, 0);
  assert.equal(status.activeRequest, null);
  assert.equal(JSON.stringify(status).includes('secret'), false);
  received.path = 'mutated';
  assert.equal(scheduler.status().recentRequests[0].path, '/uapi/test/quote');
});

void test('failed response and interrupted pacing timings remain bounded and never retry an operation', async () => {
  let time = 0,
    interrupt = false,
    calls = 0;
  const controller = new AbortController();
  const scheduler = createKisRequestScheduler({
    spacingMs: 1200,
    queueClock: () => time,
    sleep: async () => {
      time += interrupt ? 300 : 1200;
      if (interrupt) {
        controller.abort();
        controller.signal.throwIfAborted();
      }
    },
  });
  await assert.rejects(
    scheduler.run(() => {
      calls++;
      time += 12000;
      throw new Error('private transport error');
    }),
    /private transport/,
  );
  interrupt = true;
  await assert.rejects(
    scheduler.run(() => assert.fail('pacing abort must not send'), {
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  );
  const [failed, cancelled] = scheduler.status().recentRequests;
  assert.equal(failed.failurePhase, 'operation');
  assert.equal(failed.operationMs, 12000);
  assert.equal(failed.outcome, 'rejected');
  assert.equal(cancelled.failurePhase, 'pacing');
  assert.equal(cancelled.pacingWaitMs, 300);
  assert.equal(cancelled.operationMs, null);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(scheduler.status()).includes('private'), false);
  interrupt = false;
  for (let i = 0; i < 130; i++)
    await scheduler.run(() => {
      time += 1;
    });
  assert.equal(scheduler.status().recentRequests.length, 128);
  assert.equal(scheduler.status().pending, 0);
});

void test('high-priority account reads retain priority across response parsing and dependent requests', async () => {
  const scheduler = createKisRequestScheduler({
    account: 'continuation',
    spacingMs: 0,
  });
  const events = [];
  let finish;
  const first = scheduler.run(
    () => {
      events.push('account-quote');
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    { priority: 8 },
  );
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  const pipeline = (async () => {
    const response = await first;
    await response.json();
    for (const step of ['account-executions', 'account-balance']) {
      const next = await scheduler.run(
        () => {
          events.push(step);
          return new Response('{"ok":true}');
        },
        { priority: 8 },
      );
      await next.json();
    }
  })();
  const background = scheduler.run(
    () => {
      events.push('background');
    },
    { priority: 0 },
  );
  finish(new Response('{"ok":true}'));
  await Promise.all([pipeline, background]);
  assert.deepEqual(events, [
    'account-quote',
    'account-executions',
    'account-balance',
    'background',
  ]);
  assert.equal(scheduler.status().pending, 0);
});

void test('account lock serializes independent queues, holds through the response and releases after failures', async () => {
  const locks = new Map();
  const events = [];
  const pool = {
    async connect() {
      const owner = Symbol();
      return {
        async query(sql, [key] = []) {
          if (sql.startsWith('SET ') || sql.startsWith('RESET '))
            return { rows: [] };
          if (sql.includes('pg_advisory_lock')) {
            while (locks.has(key))
              await new Promise((resolve) => setTimeout(resolve, 1));
            locks.set(key, owner);
            return { rows: [{ locked: true }] };
          }
          assert.equal(locks.get(key), owner);
          locks.delete(key);
          return { rows: [{ unlocked: true }] };
        },
        release: () => events.push('release'),
      };
    },
  };
  const sleep = async (delay) => {
    events.push(delay);
    await new Promise((resolve) => setTimeout(resolve, 1));
  };
  const a = createKisRequestScheduler({ account: '12345678', pool, sleep });
  const b = createKisRequestScheduler({ account: '12345678', pool, sleep });
  let inFlight = 0;
  await Promise.all(
    [a, b].map((scheduler) =>
      scheduler.run(async () => {
        assert.equal(inFlight, 0);
        inFlight += 1;
        assert.equal(locks.size, 1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
      }),
    ),
  );
  assert.equal(events.filter((value) => value === 1200).length, 2);
  await assert.rejects(
    a.run(async () => {
      throw new Error('transport lost');
    }),
    /transport lost/,
  );
  assert.equal(locks.size, 0);
  await a.run(async () => undefined);
  assert.equal(a.status().requests, 3);
  assert.equal(a.status().pending, 0);
  assert.equal(a.status().coordination, 'postgres-account-lock');
});

void test('a cancelled queued request never starts a broker fetch and the queue recovers', async () => {
  const scheduler = createKisRequestScheduler({
    account: 'test',
    spacingMs: 0,
  });
  let unblock;
  const held = scheduler.run(
    () =>
      new Promise((resolve) => {
        unblock = resolve;
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  const controller = new AbortController();
  let calls = 0;
  const cancelled = scheduler.run(
    () => {
      calls += 1;
    },
    { signal: controller.signal },
  );
  controller.abort();
  unblock();
  await held;
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(calls, 0);
  await scheduler.run(() => {
    calls += 1;
  });
  assert.equal(calls, 1);
});

void test('account-scoped production pacing cannot be reduced and cooldown holds the shared lock', async () => {
  let locked = false;
  const delays = [];
  const scheduler = createKisRequestScheduler({
    account: 'test',
    spacingMs: 1,
    pool: {
      async connect() {
        return {
          async query(sql) {
            if (sql.includes('pg_advisory_lock')) locked = true;
            else if (sql.includes('pg_advisory_unlock')) locked = false;
            return { rows: [{ locked: true }] };
          },
          release() {},
        };
      },
    },
    sleep: async (delay) => {
      assert.equal(locked, true);
      delays.push(delay);
    },
  });
  await scheduler.run(async () => {
    await scheduler.cooldown(3000, 'EGW00201');
  });
  assert.deepEqual(delays, [1200, 3000]);
  assert.equal(locked, false);
  assert.equal(scheduler.status().rateLimitResponses, 1);
  assert.equal(scheduler.status().minimumSpacingMs, 1200);
});
void test('waiting order mutations run before queued market reads without interrupting a response', async () => {
  const scheduler = createKisRequestScheduler({
    account: 'priority',
    spacingMs: 0,
  });
  const events = [];
  let unblock;
  const first = scheduler.run(
    () =>
      new Promise((resolve) => {
        events.push('in-flight');
        unblock = resolve;
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  const a = scheduler.run(() => events.push('market-a'));
  const b = scheduler.run(() => events.push('market-b'));
  const order = scheduler.run(() => events.push('order'), { priority: 20 });
  unblock();
  await Promise.all([first, a, b, order]);
  assert.deepEqual(events, ['in-flight', 'order', 'market-a', 'market-b']);
  assert.equal(scheduler.status().pending, 0);
});
