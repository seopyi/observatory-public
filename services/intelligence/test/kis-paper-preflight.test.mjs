import test from 'node:test';
import assert from 'node:assert/strict';
import { runKisPaperPreflight } from '../src/trading/kis-paper-preflight.mjs';

const credentials = {
  appKey: 'preflight-app-key',
  appSecret: 'preflight-app-secret',
  account: '12345678',
  accountProductCode: '01',
};
const now = Date.parse('2026-09-28T01:00:00Z');

function fakeAdapter({ dirtyMarket = null, failingMarket = null } = {}) {
  const calls = {
    health: 0,
    quotes: [],
    accounts: [],
    openOrders: [],
    executions: [],
    submissions: 0,
    cancellations: 0,
  };
  const adapter = {
    health: async () => {
      calls.health += 1;
      return { ok: true };
    },
    getQuote: async (input) => {
      calls.quotes.push(input.market);
      return { price: 1, at: new Date(now).toISOString() };
    },
    getAccount: async (input) => {
      calls.accounts.push(input.market);
      if (input.market === failingMarket)
        throw Object.assign(new Error(credentials.appSecret), {
          code: 'KIS_TRANSPORT',
        });
      return {
        cash: 1_000_000,
        positions:
          input.market === dirtyMarket
            ? [{ symbol: 'EXTERNAL', quantity: 1 }]
            : [],
      };
    },
    listOpenOrders: async (input) => {
      calls.openOrders.push(input.market);
      return [];
    },
    listExecutions: async (input) => {
      calls.executions.push(input.market);
      return [];
    },
    submitOrder: async () => {
      calls.submissions += 1;
    },
    cancelOrder: async () => {
      calls.cancellations += 1;
    },
  };
  return { adapter, calls };
}

void test('preflight without credentials makes no external call and reports only a safe blocker', async () => {
  const { adapter, calls } = fakeAdapter();
  const report = await runKisPaperPreflight({
    accountProductCode: '01',
    adapter,
    now: () => now,
  });
  assert.equal(report.readOnlyReady, false);
  assert.equal(report.stages.configuration.code, 'KIS_CREDENTIALS_MISSING');
  assert.equal(calls.health, 0);
  assert.equal(calls.submissions, 0);
  assert.equal(calls.cancellations, 0);
});

void test('preflight reads both markets without ever exposing or calling mutation methods', async () => {
  const { adapter, calls } = fakeAdapter();
  const report = await runKisPaperPreflight({
    ...credentials,
    adapter,
    now: () => now,
  });
  assert.equal(report.readOnlyReady, true);
  assert.equal(report.readyForBaselineApproval, true);
  assert.deepEqual(calls.quotes, ['KR', 'US']);
  assert.deepEqual(calls.accounts, ['KR', 'US']);
  assert.deepEqual(calls.openOrders, ['KR', 'US']);
  assert.deepEqual(calls.executions, ['KR', 'US']);
  assert.equal(calls.submissions, 0);
  assert.equal(calls.cancellations, 0);
  assert.doesNotMatch(
    JSON.stringify(report),
    /preflight-app-key|preflight-app-secret|12345678/,
  );
});

void test('preflight separates a readable but dirty account from a failed account read', async () => {
  const dirty = fakeAdapter({ dirtyMarket: 'US' });
  const dirtyReport = await runKisPaperPreflight({
    ...credentials,
    adapter: dirty.adapter,
    now: () => now,
  });
  assert.equal(dirtyReport.readOnlyReady, true);
  assert.equal(dirtyReport.readyForBaselineApproval, false);
  assert.equal(
    dirtyReport.stages.accounts.items.find((item) => item.market === 'US')
      .positions,
    1,
  );

  const failed = fakeAdapter({ failingMarket: 'US' });
  const failedReport = await runKisPaperPreflight({
    ...credentials,
    adapter: failed.adapter,
    now: () => now,
  });
  assert.equal(failedReport.readOnlyReady, false);
  assert.equal(failedReport.stages.accounts.code, 'KIS_TRANSPORT');
  assert.doesNotMatch(JSON.stringify(failedReport), /preflight-app-secret/);
  assert.equal(failed.calls.submissions, 0);
  assert.equal(failed.calls.cancellations, 0);
});
