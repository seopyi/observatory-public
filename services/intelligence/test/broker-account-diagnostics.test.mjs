import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrokerAccountRunner } from '../src/trading/broker-account-runner.mjs';

const at = Date.parse('2026-10-15T01:00:00Z');

void test('OAuth server status survives diagnostics while untrusted paths and codes are discarded', async () => {
  const { brokerAccountFailureDiagnostic } =
    await import('../src/trading/broker-account-diagnostics.mjs');
  const make = (error) =>
    brokerAccountFailureDiagnostic({
      adapter: {},
      accountId: 'paper-krw',
      stage: 'quote',
      error,
      start: at,
      at,
      timeoutMs: 30000,
    });
  const d = make({
    code: 'KIS_HTTP_ERROR',
    status: 403,
    upstreamCode: 'EGW00002',
    requestPath: '/oauth2/tokenP',
  });
  assert.equal(d.errorCode, 'KIS_HTTP_ERROR');
  assert.equal(d.upstreamCode, 'EGW00002');
  assert.equal(d.httpStatus, 403);
  assert.equal(d.requestPath, '/oauth2/tokenP');
  const bad = make({
    upstreamCode: 'private-key',
    status: 999,
    requestPath: '/oauth2/tokenP?secret=private-key',
  });
  assert.equal(bad.upstreamCode, null);
  assert.equal(bad.httpStatus, null);
  assert.equal(bad.requestPath, null);
  assert(!JSON.stringify(bad).includes('private-key'));
});
const request = (index) => ({
  path: '/uapi/domestic-stock/v1/trading/inquire-balance',
  method: 'GET',
  priority: 8,
  queuedAt: new Date(at + index).toISOString(),
  dispatchedAt: new Date(at + index + 1200).toISOString(),
  completedAt: new Date(at + index + 1300).toISOString(),
  queueWaitMs: index,
  lockWaitMs: 1,
  pacingWaitMs: 1200,
  operationMs: 100,
  releaseMs: 1,
  elapsedMs: 1302,
  phase: 'complete',
  failurePhase: null,
  outcome: 'resolved',
});

void test('failure snapshot is captured before persistence and survives live timing eviction', async () => {
  const records = [],
    patches = [];
  const budget = {
    requests: 130,
    pending: 1,
    minimumSpacingMs: 1200,
    recentRequests: Array.from({ length: 130 }, (_, i) => request(i)),
    activeRequest: { ...request(131), phase: 'operation', completedAt: null },
  };
  let notifyPersistence, releasePersistence;
  const persistenceStarted = new Promise((resolve) => {
    notifyPersistence = resolve;
  });
  const persistenceRelease = new Promise((resolve) => {
    releasePersistence = resolve;
  });
  const runner = createBrokerAccountRunner(
    {},
    {
      id: 'fixture',
      health: async () => ({}),
      getQuote: async () => ({}),
      requestBudget: () => budget,
    },
    {
      now: () => at,
      readState: async () => null,
      cadenceFor: () => 100000,
      timeoutFor: () => 1000,
      reportFailure: (record) => records.push(record),
      refresh: async (_pool, _adapter, _at, options) => {
        if (options.accounts[0].market === 'KR') {
          options.onStep('balance');
          const error = new Error('fixture deadline');
          error.name = 'TimeoutError';
          throw error;
        }
      },
      update: async (_pool, patch) => {
        patches.push(patch);
        if (patch.accounts?.['paper-krw']) {
          notifyPersistence();
          await persistenceRelease;
        }
      },
    },
  );
  runner();
  try {
    await persistenceStarted;
    assert.equal(
      records.length,
      1,
      'capture must precede the potentially slow DB update',
    );
    const snapshot = JSON.stringify(records[0]);
    assert.equal(records[0].event, 'kis-account-read-failure-v1');
    assert.equal(records[0].stage, 'balance');
    assert.equal(records[0].errorCode, 'BROKER_ACCOUNT_DEADLINE');
    assert.equal(records[0].activeRequest.phase, 'operation');
    assert.equal(records[0].recentRequests.length, 24);
    assert.equal(records[0].recentRequests[0].queueWaitMs, 106);
    budget.recentRequests.splice(0, 130, request(999));
    budget.activeRequest.phase = 'complete';
    assert.equal(
      JSON.stringify(records[0]),
      snapshot,
      'failure evidence must be an independent copy',
    );
  } finally {
    releasePersistence();
    await runner.settled();
    runner.stop();
  }
  assert.equal(
    patches.find((p) => p.accounts?.['paper-krw']).accounts['paper-krw']
      .readReady,
    false,
  );
  assert.equal(
    patches.find((p) => p.accounts?.['paper-usd']).accounts['paper-usd']
      .readReady,
    true,
  );
});

void test('failure evidence is bounded and excludes credentials, query strings and response bodies', async () => {
  const { brokerAccountFailureDiagnostic } =
    await import('../src/trading/broker-account-diagnostics.mjs');
  const secret = 'fixture-sensitive-value';
  const budget = {
    requests: 140,
    pending: 1,
    token: secret,
    account: secret,
    recentRequests: Array.from({ length: 140 }, (_, i) => ({
      ...request(i),
      headers: { authorization: secret },
      body: secret,
      url: `https://example.invalid?token=${secret}`,
    })),
    activeRequest: {
      ...request(141),
      phase: 'lock',
      path: `/uapi/test?account=${secret}`,
      responseBody: secret,
    },
  };
  const record = brokerAccountFailureDiagnostic({
    adapter: { requestBudget: () => budget },
    accountId: 'paper-krw',
    stage: 'executions',
    error: new Error(secret),
    start: at - 30000,
    at,
    timeoutMs: 30000,
  });
  const text = JSON.stringify(record);
  assert.equal(record.recentRequests.length, 24);
  assert.equal(record.activeRequest.path, null);
  assert.equal(text.includes(secret), false);
  assert.ok(Buffer.byteLength(text) <= 16384);
  assert.equal(budget.recentRequests.length, 140);
  const wide = brokerAccountFailureDiagnostic({
    adapter: {
      requestBudget: () => ({
        recentRequests: Array.from({ length: 140 }, (_, i) => ({
          ...request(i),
          path: '/uapi/' + 'x'.repeat(154),
          ...Object.fromEntries(
            [
              'queueWaitMs',
              'lockWaitMs',
              'pacingWaitMs',
              'operationMs',
              'releaseMs',
              'elapsedMs',
            ].map((key) => [key, Number.MAX_SAFE_INTEGER]),
          ),
        })),
      }),
    },
    accountId: 'paper-krw',
    stage: 'balance',
    error: new Error(),
    start: at - 30000,
    at,
    timeoutMs: 30000,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(wide)) <= 16384);
  assert.ok(wide.recentRequests.length <= 24);
});

void test('diagnostic getter or logger failure cannot prevent deadline protection or US success', async () => {
  for (const reportFailure of [
    () => {
      throw new Error('fixture-sensitive-value');
    },
    async () => {
      throw new Error('fixture-sensitive-value');
    },
  ]) {
    const patches = [];
    const runner = createBrokerAccountRunner(
      {},
      {
        id: 'fixture',
        health: async () => ({}),
        getQuote: async () => ({}),
        requestBudget: () => {
          throw new Error('fixture-sensitive-value');
        },
      },
      {
        readState: async () => null,
        cadenceFor: () => 100000,
        timeoutFor: (target) => (target.market === 'KR' ? 25 : 1000),
        reportFailure,
        refresh: async (_pool, _adapter, _at, options) => {
          if (options.accounts[0].market === 'KR') {
            options.onStep('executions');
            await new Promise((_resolve, reject) =>
              options.signal.addEventListener(
                'abort',
                () => reject(options.signal.reason),
                { once: true },
              ),
            );
          }
        },
        update: async (_pool, patch) => patches.push(patch),
      },
    );
    runner();
    await runner.settled();
    runner.stop();
    const kr = patches.find((p) => p.accounts?.['paper-krw']).accounts[
      'paper-krw'
    ];
    assert.equal(kr.readReady, false);
    assert.equal(kr.errorCode, 'BROKER_ACCOUNT_DEADLINE');
    assert.equal(kr.stage, 'executions');
    assert.equal(
      patches.find((p) => p.accounts?.['paper-usd']).accounts['paper-usd']
        .readReady,
      true,
    );
    assert.equal(runner.busy(), false);
  }
});
