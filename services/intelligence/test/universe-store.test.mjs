import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUniverseRunner,
  listingSessionDate,
  readUniverse,
  searchUniverse,
} from '../src/trading/universe-store.mjs';
import { UNIVERSE_REFRESH_MS } from '../src/trading/universe.mjs';

const start = Date.parse('2026-09-18T00:00:00Z');
const universe = (at = start, rows = []) => ({
  checkedAt: new Date(at).toISOString(),
  status: 'ready',
  rows,
  candidates: [],
  markets: [],
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

test('listing snapshots use each exchange calendar date, not one UTC date', () => {
  const checkedAt = '2026-09-19T15:30:00.000Z';
  assert.equal(listingSessionDate(checkedAt, 'KRW'), '2026-09-20');
  assert.equal(listingSessionDate(checkedAt, 'USD'), '2026-09-19');
  assert.equal(listingSessionDate('invalid', 'KRW'), null);
});

function fakePool(payload = universe()) {
  const pool = {
    row: payload
      ? { payload, updated_at: '2026-09-18 00:00:00.000001+00', revision: '1' }
      : null,
    locked: true,
    failNext: null,
    beforeQuery: null,
    counts: {
      connect: 0,
      release: 0,
      lock: 0,
      unlock: 0,
      payload: 0,
      version: 0,
      due: 0,
      write: 0,
    },
    async query(sql, values) {
      const kind = sql.includes('pg_try_advisory_lock')
        ? 'lock'
        : sql.includes('pg_advisory_unlock')
          ? 'unlock'
          : sql.startsWith('INSERT ')
            ? 'write'
            : sql.includes("payload->>'checkedAt'")
              ? 'due'
              : sql.startsWith('SELECT payload,')
                ? 'payload'
                : sql.startsWith('SELECT updated_at::text')
                  ? 'version'
                  : null;
      assert.ok(kind, `Unexpected query: ${sql}`);
      pool.counts[kind]++;
      if (pool.failNext === kind) {
        pool.failNext = null;
        throw new Error(`${kind} unavailable`);
      }
      await pool.beforeQuery?.(kind);
      if (kind === 'lock') return { rows: [{ locked: pool.locked }] };
      if (kind === 'unlock') return { rows: [{}] };
      if (kind === 'write') {
        pool.row = {
          payload: JSON.parse(values[0]),
          updated_at: '2026-09-18 00:00:00.000002+00',
          revision: String(Number(pool.row?.revision ?? 0) + 1),
        };
        return { rows: [] };
      }
      if (!pool.row) return { rows: [] };
      if (kind === 'due')
        return { rows: [{ checked_at: pool.row.payload.checkedAt }] };
      const { updated_at, revision } = pool.row;
      return {
        rows: [
          kind === 'payload'
            ? structuredClone(pool.row)
            : { updated_at, revision },
        ],
      };
    },
    async connect() {
      pool.counts.connect++;
      if (pool.failNext === 'connect') {
        pool.failNext = null;
        throw new Error('connect unavailable');
      }
      return {
        query: pool.query,
        release: () => pool.counts.release++,
      };
    },
  };
  return pool;
}

test('unchanged universe reads share one parsed payload and probe only row metadata', async () => {
  const pool = fakePool();
  const first = await readUniverse(pool);
  for (let i = 0; i < 120; i++) assert.equal(await readUniverse(pool), first);
  assert.equal(pool.counts.payload, 1);
  assert.equal(pool.counts.version, 120);
  assert.equal(pool.counts.connect, 0);
});

test('concurrent cold and warm universe readers each coalesce into one database read', async () => {
  const pool = fakePool();
  for (const kind of ['payload', 'version']) {
    const hold = deferred();
    pool.beforeQuery = async (queryKind) => {
      assert.equal(queryKind, kind);
      await hold.promise;
    };
    const reads = Array.from({ length: 20 }, () => readUniverse(pool));
    assert.equal(pool.counts[kind], 1);
    hold.resolve();
    const values = await Promise.all(reads);
    assert.ok(values.every((value) => value === values[0]));
  }
  assert.equal(pool.counts.payload, 1);
  assert.equal(pool.counts.version, 1);
});

test('external writes, equal timestamps, deletions and reinserts invalidate cached payloads', async () => {
  const pool = fakePool();
  const first = await readUniverse(pool);
  pool.row = {
    ...pool.row,
    revision: '2',
    payload: { ...universe(), status: 'updated' },
  };
  assert.equal((await readUniverse(pool)).status, 'updated');
  assert.equal(first.status, 'ready');
  assert.equal(pool.counts.payload, 2);
  pool.row = null;
  assert.equal(await readUniverse(pool), null);
  assert.equal(await readUniverse(pool), null);
  assert.equal(pool.counts.payload, 2);
  pool.row = {
    updated_at: '2026-09-18 00:00:00.000003+00',
    revision: '3',
    payload: universe(),
  };
  assert.equal((await readUniverse(pool)).status, 'ready');
  assert.equal(pool.counts.payload, 3);
});

test('a commit between version and payload reads uses the version bundled with the payload', async () => {
  const pool = fakePool();
  await readUniverse(pool);
  pool.row.revision = '2';
  pool.beforeQuery = (kind) => {
    if (kind === 'payload') {
      pool.row = {
        ...pool.row,
        revision: '3',
        payload: { ...universe(), status: 'latest' },
      };
    }
  };
  const latest = await readUniverse(pool);
  assert.equal(latest.status, 'latest');
  assert.equal(await readUniverse(pool), latest);
  assert.equal(pool.counts.payload, 2);
});

test('read failures surface and leave the last successful cache available for a later retry', async () => {
  const pool = fakePool();
  pool.failNext = 'payload';
  await assert.rejects(readUniverse(pool), /payload unavailable/);
  const first = await readUniverse(pool);
  pool.failNext = 'version';
  await assert.rejects(readUniverse(pool), /version unavailable/);
  assert.equal(await readUniverse(pool), first);
  pool.row = {
    ...pool.row,
    revision: '2',
    payload: { ...universe(), status: 'recovered' },
  };
  pool.failNext = 'payload';
  await assert.rejects(readUniverse(pool), /payload unavailable/);
  assert.equal((await readUniverse(pool)).status, 'recovered');
});

test('universe caches are isolated by pool and empty results still detect later inserts', async () => {
  const empty = fakePool(null);
  const populated = fakePool();
  assert.equal(await readUniverse(empty), null);
  const value = await readUniverse(populated);
  assert.equal(value.status, 'ready');
  empty.row = { ...populated.row, revision: '2' };
  assert.deepEqual(await readUniverse(empty), value);
  assert.equal(empty.counts.payload, 2);
  assert.equal(populated.counts.payload, 1);
});

test('runner skips all DB work between refreshes and preserves persisted 15-minute cadence after restart', async () => {
  const pool = fakePool();
  let at = start + 5 * 60_000,
    collections = 0;
  const options = {
    now: () => at,
    collect: async () => {
      collections++;
      return universe(at);
    },
  };
  const run = createUniverseRunner(pool, options);
  await run();
  for (at += 5000; at < start + UNIVERSE_REFRESH_MS; at += 5000) await run();
  assert.equal(pool.counts.connect, 1);
  assert.equal(pool.counts.due, 1);
  assert.equal(collections, 0);
  await run();
  assert.equal(collections, 1);
  assert.equal(pool.counts.write, 1);
  assert.equal(pool.counts.payload, 0);
  assert.equal(pool.counts.version, 0);
  at += 5000;
  const restarted = createUniverseRunner(pool, options);
  await restarted();
  assert.equal(pool.counts.connect, 3);
  assert.equal(collections, 1);
  for (; at < start + 2 * UNIVERSE_REFRESH_MS; at += 5000) {
    await run();
    await restarted();
  }
  assert.equal(pool.counts.connect, 3);
  await restarted();
  await run();
  assert.equal(collections, 2);
  assert.equal(pool.counts.write, 2);
  assert.equal(pool.counts.lock, pool.counts.unlock);
  assert.equal(pool.counts.release, pool.counts.connect);
});

test('runner defers advisory-lock contention for 30 seconds and never collects without the lock', async () => {
  const pool = fakePool(null);
  pool.locked = false;
  let at = start,
    collections = 0;
  const run = createUniverseRunner(pool, {
    now: () => at,
    collect: async () => {
      collections++;
      return universe(at);
    },
  });
  await run();
  pool.locked = true;
  for (at += 5000; at < start + 30_000; at += 5000) await run();
  assert.equal(pool.counts.connect, 1);
  assert.equal(pool.counts.due, 0);
  assert.equal(collections, 0);
  await run();
  assert.equal(collections, 1);
  assert.equal(pool.counts.unlock, 1);
  assert.equal(pool.counts.release, 2);
});

test('connection, due-read, collection and write failures retry after bounded delay', async (t) => {
  t.mock.method(process.stderr, 'write', () => true);
  for (const failure of ['connect', 'due', 'collect', 'write']) {
    const pool = fakePool(null);
    pool.failNext = failure;
    let at = start,
      failCollection = failure === 'collect';
    const run = createUniverseRunner(pool, {
      now: () => at,
      collect: async () => {
        if (failCollection) {
          failCollection = false;
          at += 10_000;
          throw new Error('collection unavailable');
        }
        return universe(at);
      },
    });
    await run();
    assert.equal(pool.row, null);
    const failedAt = at;
    for (at += 5000; at < failedAt + 30_000; at += 5000) await run();
    assert.equal(pool.counts.connect, 1, failure);
    await run();
    assert.equal(pool.row.payload.checkedAt, new Date(at).toISOString());
    assert.equal(pool.counts.connect, 2, failure);
    assert.equal(pool.counts.lock, pool.counts.unlock, failure);
    assert.equal(pool.counts.release, failure === 'connect' ? 1 : 2, failure);
  }
});

test('runner coalesces overlapping ticks through collection and write completion', async () => {
  const pool = fakePool(null),
    hold = deferred();
  let at = start;
  const run = createUniverseRunner(pool, {
    now: () => at,
    collect: async () => {
      await hold.promise;
      return universe(at);
    },
  });
  const first = run();
  at += 60_000;
  await run();
  assert.equal(pool.counts.connect, 1);
  hold.resolve();
  await first;
  assert.equal(pool.counts.write, 1);
  await run();
  assert.equal(pool.counts.connect, 1);
});

test('invalid timestamps refresh immediately and future timestamps recheck within 15 minutes', async () => {
  const invalid = fakePool({ ...universe(), checkedAt: 'invalid' });
  let at = start;
  await createUniverseRunner(invalid, {
    now: () => at,
    collect: async () => universe(at),
  })();
  assert.equal(invalid.counts.write, 1);
  const future = fakePool(universe(start + 24 * 60 * 60_000));
  const run = createUniverseRunner(future, {
    now: () => at,
    collect: () => assert.fail('Future persisted timestamp is not due yet'),
  });
  await run();
  at += UNIVERSE_REFRESH_MS - 1;
  await run();
  assert.equal(future.counts.connect, 1);
  at++;
  await run();
  assert.equal(future.counts.connect, 2);
});

test('search retains ranking, filters, pagination and selection without mutating the shared universe', async () => {
  const rows = Array.from({ length: 45 }, (_, i) => ({
    symbol: `SYM-${i}`,
    name: i % 2 ? `Alpha ${i}` : `Beta ${i}`,
    stockCode: String(100000 + i),
    currency: i % 2 ? 'USD' : 'KRW',
    tradingValue: i < 2 ? null : i * 100,
  }));
  const original = universe(start, rows);
  original.candidates = [{ ...rows[43], selectionReason: 'candidate' }];
  const pool = fakePool(original);
  const source = await readUniverse(pool);
  const page = await searchUniverse(pool, new URLSearchParams('page=2'));
  assert.equal(page.total, 45);
  assert.equal(page.pages, 3);
  assert.equal(page.page, 2);
  assert.equal(page.rows[0].symbol, 'SYM-24');
  const filtered = await searchUniverse(
    pool,
    new URLSearchParams('q= ALPHA &market=US&page=99'),
  );
  assert.equal(filtered.total, 22);
  assert.equal(filtered.page, 2);
  assert.deepEqual(
    filtered.rows.map((row) => row.symbol),
    ['SYM-3', 'SYM-1'],
  );
  const selected = await searchUniverse(pool, new URLSearchParams('q=100043'));
  assert.equal(selected.rows[0].selected, true);
  assert.equal(selected.rows[0].selectionReason, 'candidate');
  assert.equal(
    (await searchUniverse(pool, new URLSearchParams('q=absent'))).pages,
    0,
  );
  assert.deepEqual(source, original);
  assert.equal(pool.counts.payload, 1);
  pool.row = {
    ...pool.row,
    revision: '2',
    payload: universe(start, [{ ...rows[0], name: 'Replacement' }]),
  };
  const replacement = await searchUniverse(pool, new URLSearchParams());
  assert.equal(replacement.total, 1);
  assert.equal(replacement.rows[0].name, 'Replacement');
});
