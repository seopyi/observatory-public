import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  createWebHealthCheck,
  runWebServer,
  readContainerMemory,
  createWebMemoryCheck,
} from '../scripts/start-web.mjs';

void test('container memory covers all web children, excludes inactive cache and supports cgroup v1 and v2', async () => {
  const mib = 1048576;
  for (const version of [1, 2]) {
    const readText = async (path) => {
      if (version === 1 && !path.includes('/memory/'))
        throw new Error('not v2');
      if (path.endsWith('.stat'))
        return `${version === 1 ? 'total_inactive_file' : 'inactive_file'} ${100 * mib}\n`;
      if (path.endsWith('memory.max') || path.endsWith('limit_in_bytes'))
        return String(1024 * mib);
      return String(850 * mib);
    };
    assert.deepEqual(await readContainerMemory({ readText }), {
      usageBytes: 750 * mib,
      limitBytes: 1024 * mib,
    });
  }
  assert.equal(
    await readContainerMemory({ readText: async () => 'max' }),
    null,
  );
  assert.equal(
    await readContainerMemory({
      readText: async () => {
        throw new Error('unsupported');
      },
    }),
    null,
  );
});

void test('transient memory peaks, unknown telemetry and low samples reset pressure; sustained pressure trips once', async () => {
  const samples = [80, 80, 50, 80, null, 80, 80, 80];
  let trips = 0;
  const check = createWebMemoryCheck({
    readMemory: async () => {
      const usage = samples.shift();
      return usage === null ? null : { usageBytes: usage, limitBytes: 100 };
    },
    onPressure: () => {
      trips++;
    },
  });
  for (let i = 0; i < 7; i++) await check();
  assert.equal(trips, 0);
  await check();
  await check();
  assert.equal(trips, 1);
});

void test('a healthy but growing web child exits for Docker recovery without waiting for an HTTP failure', async () => {
  const messages = [];
  const exit = await runWebServer({
    args: ['-e', 'setInterval(()=>{},1000)'],
    startupMs: 10,
    intervalMs: 10,
    stopGraceMs: 100,
    readMemory: async () => ({ usageBytes: 90, limitBytes: 100 }),
    fetchImpl: async () => new Response('{}'),
    handleSignals: false,
    log: (m) => messages.push(m),
  });
  assert.equal(exit, 1);
  assert.equal(messages.length, 1);
  assert(messages[0].includes('[web-memory]'));
});

void test('a healthy local response resets the consecutive failure count; sustained failure trips once', async () => {
  const responses = [false, false, true, false, false, false];
  let trips = 0;
  const check = createWebHealthCheck({
    failureLimit: 3,
    fetchImpl: async () =>
      new Response('{}', { status: responses.shift() ? 200 : 503 }),
    onUnhealthy: () => {
      trips++;
    },
  });
  for (let i = 0; i < 5; i++) await check();
  assert.equal(trips, 0);
  await check();
  await check();
  assert.equal(trips, 1);
});

void test('headers followed by a stalled body fail within the probe deadline', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.write('{');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  let trips = 0;
  const check = createWebHealthCheck({
    timeoutMs: 50,
    failureLimit: 1,
    fetchImpl: (_url, init) => fetch(`http://127.0.0.1:${address.port}`, init),
    onUnhealthy: () => {
      trips++;
    },
  });
  try {
    assert.equal(await check(), false);
    assert.equal(trips, 1);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

void test('a stalled web child is terminated and its supervisor exits nonzero for Docker recovery', async () => {
  const messages = [];
  const exitCode = await runWebServer({
    args: ['-e', 'setInterval(() => {}, 1000)'],
    startupMs: 20,
    intervalMs: 10,
    stopGraceMs: 100,
    failureLimit: 2,
    fetchImpl: async () => {
      throw new Error('unreachable');
    },
    handleSignals: false,
    log: (message) => messages.push(message),
  });
  assert.equal(exitCode, 1);
  assert.equal(messages.length, 1);
});
