import test from 'node:test';
import assert from 'node:assert/strict';
import { createKisRequestScheduler } from '../src/trading/kis-request-scheduler.mjs';

void test(
  'PostgreSQL quota-cooled read meets its remaining deadline with account priority and 1.2s pacing intact',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { createCoordinatedKisPaperAdapter } =
      await import('../src/trading/kis-coordinated-adapter.mjs');
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const starts = [],
      events = [];
    let notify,
      attempts = 0;
    const limited = new Promise((resolve) => {
      notify = resolve;
    });
    const adapter = createCoordinatedKisPaperAdapter({
      pool,
      appKey: 'fixture-app',
      appSecret: 'fixture-secret',
      account: '12345678',
      accountProductCode: '01',
      now: () => Date.parse('2026-10-15T02:00:00Z'),
      fetchImpl: async (url) => {
        if (String(url).endsWith('/oauth2/tokenP'))
          return new Response(
            JSON.stringify({
              access_token: 'fixture-token',
              expires_in: 86400,
            }),
          );
        starts.push(performance.now());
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
        return new Response(
          JSON.stringify({ rt_cd: '0', output: { stck_prpr: '80000' } }),
        );
      },
    });
    let account, background;
    try {
      await adapter.health();
      account = adapter.getQuote({
        symbol: '005930.KS',
        priority: 8,
        signal: AbortSignal.timeout(6500),
      });
      // Attach before another request so a deadline failure is never unhandled.
      const result = account.then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await limited;
      background = adapter.getQuote({ symbol: '000660.KS', priority: 2 });
      const settled = await result;
      await background;
      assert.equal(
        settled.error,
        undefined,
        'redundant backoff must not consume the remaining read deadline',
      );
      assert.equal(settled.value.price, 80000);
      assert.deepEqual(events, ['limited', 'account-retry', 'background']);
      for (let i = 1; i < starts.length; i++)
        assert.ok(starts[i] - starts[i - 1] >= 1200, String(starts));
      assert.ok(
        starts[1] - starts[0] >= 4200,
        'quota cooldown and normal spacing both remain',
      );
      assert.equal(attempts, 2);
      assert.equal(adapter.requestBudget().pending, 0);
      assert.equal(adapter.requestBudget().rateLimitResponses, 1);
    } finally {
      await Promise.allSettled([account, background]);
      await pool.end();
    }
  },
);

void test(
  'PostgreSQL timings identify an aborted cross-process lock wait without dispatching or retaining credentials',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const a = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const b = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const first = createKisRequestScheduler({
      account: 'timing-lock-fixture',
      pool: a,
    });
    const second = createKisRequestScheduler({
      account: 'timing-lock-fixture',
      pool: b,
    });
    let finish;
    const held = first.run(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      {
        priority: 20,
        path: '/uapi/test/order',
        method: 'POST',
      },
    );
    try {
      while (!finish) await new Promise((resolve) => setTimeout(resolve, 10));
      const controller = new AbortController();
      const waiting = second.run(
        () => assert.fail('aborted lock waiter must not send'),
        {
          signal: controller.signal,
          path: '/uapi/test/balance',
          method: 'GET',
        },
      );
      const rejection = assert.rejects(waiting, { name: 'AbortError' });
      while (second.status().activeRequest?.phase !== 'lock')
        await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 100));
      controller.abort();
      await rejection;
      const cancelled = second.status().recentRequests[0];
      assert.equal(cancelled.failurePhase, 'lock');
      assert.equal(cancelled.outcome, 'aborted');
      assert.ok(cancelled.lockWaitMs >= 450, JSON.stringify(cancelled));
      assert.equal(cancelled.operationMs, null);
      assert.equal(cancelled.dispatchedAt, null);
      assert.equal(second.status().requests, 0);
      finish();
      await held;
      await second.run(() => undefined, {
        path: '/uapi/test/balance',
        method: 'GET',
      });
      assert.equal(second.status().pending, 0);
      assert.equal(second.status().recentRequests[1].outcome, 'resolved');
      assert.equal(second.status().minimumSpacingMs, 1200);
      assert.equal(
        JSON.stringify(second.status()).includes('timing-lock-fixture'),
        false,
      );
    } finally {
      finish?.();
      await held;
      await Promise.all([a.end(), b.end()]);
    }
  },
);

void test(
  'PostgreSQL old queries receive a slot under continuous account work while orders, quotes and 1.2s pacing remain protected',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const scheduler = createKisRequestScheduler({
      account: 'query-aging-fixture',
      pool,
    });
    const events = [],
      starts = [],
      work = [];
    let reads = 0,
      collected = false;
    const record = (kind) => {
      events.push(kind);
      starts.push(performance.now());
    };
    const read = async () => {
      record('account');
      if (++reads === 7) {
        work.push(scheduler.run(async () => record('quote'), { priority: 10 }));
        work.push(scheduler.run(async () => record('order'), { priority: 20 }));
      }
      if (reads < 12 && !collected)
        work.push(scheduler.run(read, { priority: 8 }));
    };
    work.push(scheduler.run(read, { priority: 8 }));
    const collector = scheduler.run(
      async () => {
        record('collector');
        collected = true;
      },
      { priority: 0 },
    );
    try {
      await collector;
      while (scheduler.status().pending)
        await new Promise((resolve) => setTimeout(resolve, 10));
      await Promise.all(work);
      assert.deepEqual(events.slice(7, 10), ['order', 'quote', 'collector']);
      assert.equal(events.indexOf('collector'), 9);
      assert.ok(scheduler.status().agedQueueSelections >= 1);
      assert.ok(scheduler.status().maximumQueueWaitMs >= 10000);
      assert.equal(scheduler.status().minimumSpacingMs, 1200);
      for (let i = 1; i < starts.length; i++)
        assert.ok(starts[i] - starts[i - 1] >= 1200);
      assert.equal(scheduler.status().pending, 0);
    } finally {
      await pool.end();
    }
  },
);

void test(
  'PostgreSQL dependent account reads precede background work while order priority and pacing remain intact',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const scheduler = createKisRequestScheduler({
      account: 'continuation-fixture',
      pool,
    });
    const events = [],
      starts = [];
    const record = (step) => {
      events.push(step);
      starts.push(performance.now());
      return new Response('{"ok":true}');
    };
    let finish;
    const first = scheduler.run(
      () => {
        record('quote');
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      { priority: 8 },
    );
    try {
      while (!finish) await new Promise((resolve) => setTimeout(resolve, 10));
      const pipeline = (async () => {
        await (await first).json();
        for (const step of ['executions', 'balance'])
          await (
            await scheduler.run(() => record(step), { priority: 8 })
          ).json();
      })();
      const background = scheduler.run(() => record('background'), {
        priority: 0,
      });
      const order = scheduler.run(() => record('order'), { priority: 20 });
      finish(new Response('{"ok":true}'));
      await Promise.all([pipeline, background, order]);
      assert.deepEqual(events, [
        'quote',
        'order',
        'executions',
        'balance',
        'background',
      ]);
      for (let i = 1; i < starts.length; i++)
        assert.ok(starts[i] - starts[i - 1] >= 1200);
      assert.equal(scheduler.status().pending, 0);
      assert.equal(scheduler.status().minimumSpacingMs, 1200);
    } finally {
      finish?.(new Response('{"ok":true}'));
      await pool.end();
    }
  },
);

void test(
  'PostgreSQL KIS quota coordinates separate pools and does not leak an aborted lock',
  {
    skip: process.env.PAPER_POSTGRES_TEST !== '1',
  },
  async () => {
    const { default: pg } = await import('pg');
    const a = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const b = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    const first = createKisRequestScheduler({ account: '12345678', pool: a });
    const second = createKisRequestScheduler({ account: '12345678', pool: b });
    const starts = [];
    try {
      await Promise.all(
        [first, second].map((scheduler) =>
          scheduler.run(async () => {
            starts.push(performance.now());
            await new Promise((resolve) => setTimeout(resolve, 25));
          }),
        ),
      );
      assert.equal(starts.length, 2);
      assert.ok(starts[1] - starts[0] >= 1_200, String(starts));
      let finish;
      const held = first.run(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      while (!finish) await new Promise((resolve) => setTimeout(resolve, 10));
      const controller = new AbortController();
      const cancelled = second.run(
        () => assert.fail('aborted fetch must not start'),
        { signal: controller.signal },
      );
      const rejection = assert.rejects(cancelled, { name: 'AbortError' });
      controller.abort();
      await rejection;
      finish();
      await held;
      await second.run(() => undefined);
      assert.equal(second.status().pending, 0);
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
  },
);
