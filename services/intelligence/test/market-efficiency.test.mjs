import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarketTradingReader } from '../src/trading/market-reader.mjs';
import { createMarketRunner } from '../src/trading/market-store.mjs';
import { ensureIntraday } from '../src/trading/intraday-engine.mjs';
import {
  createMarketState,
  upgradeEvidenceState,
} from '../src/trading/market-engine.mjs';

const at = Date.parse('2026-09-11T15:00:00Z');
const iso = (time) => new Date(time).toISOString();

function readerFixture() {
  let time = at,
    revision = '1',
    fail = false,
    runtimePayload,
    runtimeRevision,
    brokerRevision = '1',
    brokerPayload;
  const state = upgradeEvidenceState(createMarketState(at), at);
  const counts = { full: 0, small: 0, news: 0 };
  const pool = {
    async query(sql) {
      if (fail) throw new Error('database offline');
      if (sql.startsWith('SELECT broker_payload'))
        return {
          rows: [
            { broker_payload: brokerPayload, broker_revision: brokerRevision },
          ],
        };
      if (sql.includes('FROM intraday_runtime'))
        return {
          rows: runtimePayload
            ? [
                {
                  id: 'global',
                  revision: runtimeRevision,
                  updated_at: iso(at),
                  ...(sql.includes('payload')
                    ? { payload: structuredClone(runtimePayload) }
                    : {}),
                },
              ]
            : [],
        };
      const full = /SELECT id, payload/.test(sql);
      counts[full ? 'full' : 'small']++;
      await Promise.resolve();
      return {
        rows: [
          {
            id: 'market-v1',
            revision,
            broker_revision: brokerRevision,
            ...(full && brokerPayload
              ? { broker_payload: structuredClone(brokerPayload) }
              : {}),
            updated_at: iso(at),
            ...(full ? { payload: structuredClone(state) } : {}),
          },
        ],
      };
    },
  };
  const read = createMarketTradingReader(pool, {
    now: () => time,
    loadNews: async () => {
      counts.news++;
      return [{ id: `news-${counts.news}` }];
    },
  });
  return {
    read,
    counts,
    state,
    setTime(value) {
      time = value;
    },
    setRevision(value) {
      revision = value;
    },
    setFail(value) {
      fail = value;
    },
    setBroker(value, revision) {
      brokerPayload = value;
      brokerRevision = revision;
    },
    setRuntime(value, revision) {
      runtimePayload = value;
      runtimeRevision = revision;
    },
  };
}

void test('concurrent viewers share one load; unchanged polls only read small row versions', async () => {
  const fixture = readerFixture();
  const views = await Promise.all(Array.from({ length: 20 }, fixture.read));
  assert.ok(views.every((view) => view === views[0]));
  for (let i = 0; i < 20; i++) assert.equal(await fixture.read(), views[0]);
  assert.deepEqual(fixture.counts, { full: 1, small: 20, news: 1 });
});

void test('external commands invalidate views even if updated_at is unchanged', async () => {
  const fixture = readerFixture();
  const before = await fixture.read();
  fixture.state.status = 'running';
  fixture.setRevision('2');
  const after = await fixture.read();
  assert.notEqual(after, before);
  assert.equal(after.status, 'running');
  assert.equal(fixture.counts.full, 2);
  assert.equal(await fixture.read(), after);
});

void test('fast intraday observations refresh the view without deserializing the large account ledger', async () => {
  const f = readerFixture();
  const runtime = ensureIntraday(f.state, at);
  f.setRuntime(runtime, '1');
  const before = await f.read();
  runtime.counts.signals = 2;
  f.setRuntime(runtime, '2');
  const after = await f.read();
  assert.equal(before.intradayExperiment.counts.signals, 0);
  assert.equal(after.intradayExperiment.counts.signals, 2);
  assert.equal(f.counts.full, 1);
  assert.equal(await f.read(), after);
});

void test('news refreshes without reloading the ledger, database failures never masquerade as a fresh view', async () => {
  const fixture = readerFixture();
  const before = await fixture.read();
  fixture.setTime(at + 30_000);
  const after = await fixture.read();
  assert.notEqual(after, before);
  assert.equal(after.collector.items[0].id, 'news-2');
  assert.equal(fixture.counts.full, 1);
  fixture.setFail(true);
  await assert.rejects(fixture.read(), /database offline/);
  fixture.setFail(false);
  assert.equal(await fixture.read(), after);
});

function runnerFixture({
  checkedAt = at,
  failCollection = false,
  locked = true,
  collect,
  collectionTimeoutMs,
  onQuery,
} = {}) {
  let time = at;
  let state = upgradeEvidenceState(createMarketState(at), at);
  state.marketData.checkedAt = iso(checkedAt);
  const counts = {
    connections: 0,
    full: 0,
    collected: 0,
    releases: 0,
    unlocks: 0,
    commits: 0,
  };
  const query = async (sql, params) => {
    const override = onQuery?.(sql, params);
    if (override) return override;
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] };
    if (sql.includes('pg_advisory_unlock')) counts.unlocks++;
    if (/SELECT payload(?:,.*?)? FROM paper_trading_sessions/.test(sql)) {
      counts.full++;
      return { rows: [{ payload: structuredClone(state) }] };
    }
    if (sql.startsWith('UPDATE paper_trading_sessions')) {
      counts.commits++;
      state = JSON.parse(params[0]);
    }
    return { rows: [] };
  };
  const pool = {
    query,
    async connect() {
      counts.connections++;
      return {
        query,
        release() {
          counts.releases++;
        },
      };
    },
  };
  const run = createMarketRunner(pool, {
    now: () => time,
    collectionTimeoutMs,
    collect: async (...args) => {
      counts.collected++;
      if (collect) return collect(...args);
      if (failCollection) throw new Error('provider unavailable');
      return { instruments: [], benchmarks: [] };
    },
  });
  return {
    run,
    counts,
    state: () => state,
    setTime(value) {
      time = value;
    },
  };
}

void test('one-minute collection keeps working while intervening one-second ticks do no database work', async () => {
  const fixture = runnerFixture();
  await fixture.run();
  for (let second = 1; second < 60; second++) {
    fixture.setTime(at + second * 1000);
    await fixture.run();
  }
  assert.equal(fixture.counts.full, 1);
  assert.equal(fixture.counts.connections, 1);
  assert.equal(fixture.counts.collected, 0);
  fixture.setTime(at + 60_000);
  await fixture.run();
  assert.equal(fixture.counts.collected, 1);
  assert.equal(fixture.state().marketData.checkedAt, iso(at + 60_000));
  const connections = fixture.counts.connections;
  fixture.setTime(at + 119_000);
  await fixture.run();
  assert.equal(fixture.counts.connections, connections);
  fixture.setTime(at + 120_000);
  await fixture.run();
  assert.equal(fixture.counts.collected, 2);
  assert.equal(fixture.counts.releases, fixture.counts.connections);
});

void test('failed collections back off without losing retry or acquiring a connection every second', async () => {
  const fixture = runnerFixture({
    checkedAt: at - 60_000,
    failCollection: true,
  });
  await fixture.run();
  for (let second = 1; second < 5; second++) {
    fixture.setTime(at + second * 1000);
    await fixture.run();
  }
  assert.equal(fixture.counts.collected, 1);
  fixture.setTime(at + 5_000);
  await fixture.run();
  assert.equal(fixture.counts.collected, 2);
  fixture.setTime(at + 14_000);
  await fixture.run();
  assert.equal(fixture.counts.collected, 2);
  fixture.setTime(at + 15_000);
  await fixture.run();
  assert.equal(fixture.counts.collected, 3);
});

void test('restart respects persisted receipt; advisory contention and concurrent ticks cannot duplicate collection', async () => {
  const fixture = runnerFixture({ checkedAt: at - 60_000 });
  await Promise.all(Array.from({ length: 20 }, fixture.run));
  assert.equal(fixture.counts.collected, 1);
  const contention = runnerFixture({ locked: false });
  await contention.run();
  contention.setTime(at + 1000);
  await contention.run();
  assert.equal(contention.counts.connections, 1);
  assert.equal(contention.counts.full, 0);
  assert.equal(contention.counts.collected, 0);
  assert.equal(contention.counts.releases, 1);
});

void test('a provider ignoring cancellation cannot pin the runner or commit its late frame', async () => {
  let resolveOld;
  let oldSignal;
  let calls = 0;
  const fixture = runnerFixture({
    checkedAt: at - 60_000,
    collectionTimeoutMs: 100,
    collect: (_assets, { signal }) => {
      if (++calls > 1) return { instruments: [], benchmarks: [] };
      oldSignal = signal;
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    },
  });
  await fixture.run();
  assert.equal(oldSignal.aborted, true);
  assert.equal(fixture.counts.unlocks, 1);
  assert.equal(fixture.counts.releases, 1);
  assert.equal(fixture.counts.commits, 0);
  assert.equal(fixture.state().marketData.checkedAt, iso(at - 60_000));
  fixture.setTime(at + 4999);
  await fixture.run();
  assert.equal(calls, 1);
  fixture.setTime(at + 5000);
  await Promise.all(Array.from({ length: 5 }, fixture.run));
  assert.equal(calls, 2);
  assert.equal(fixture.counts.commits, 1);
  resolveOld({ instruments: [], benchmarks: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.counts.commits, 1);
  assert.equal(fixture.state().marketData.checkedAt, iso(at + 5000));
  assert.equal(fixture.counts.unlocks, 2);
});

void test('a stuck evidence read times out after collection without saving a partial frame', async () => {
  let resolveNews;
  const fixture = runnerFixture({
    checkedAt: at - 60_000,
    collectionTimeoutMs: 100,
    onQuery: (sql) =>
      sql.includes('FROM intelligence_items') &&
      new Promise((resolve) => {
        resolveNews = resolve;
      }),
  });
  await fixture.run();
  assert.equal(fixture.counts.collected, 1);
  assert.equal(fixture.counts.commits, 0);
  assert.equal(fixture.counts.unlocks, 1);
  resolveNews({ rows: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.counts.commits, 0);
});

void test('hot broker changes refresh safety without loading research history again', async () => {
  const f = readerFixture();
  await f.read();
  const { createBrokerPaperBook } =
    await import('../src/trading/broker-paper.mjs');
  const b = createBrokerPaperBook({ now: at });
  b.readiness.accountReadReady = true;
  f.setBroker(b, '2');
  const after = await f.read();
  assert.equal(after.brokerPaperSafety.readiness.accountReadReady, true);
  assert.equal(f.counts.full, 1);
});
