import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBrokerPaperBook,
  engageKillSwitch,
} from '../src/trading/broker-paper.mjs';
import { recoverBrokerPaperExperiment } from '../src/trading/broker-paper-recovery.mjs';
import { brokerAccountCadenceMs } from '../src/trading/broker-account-runner.mjs';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const start = Date.parse('2026-11-09T01:44:44Z');
const iso = (at) => new Date(at).toISOString();
function fixture(accountId = 'paper-krw') {
  const b = createBrokerPaperBook();
  b.intraday = { enabled: true };
  Object.assign(b.readiness, {
    configurationValid: true,
    credentialsConfigured: true,
    brokerConnected: true,
    approvedMarketData: true,
    accountReadReady: true,
    paperSubmissionEnabled: true,
    accounts: { [accountId]: { readReady: true, marketDataReady: true } },
  });
  b.accountBaselines[accountId] = { cash: 100000 };
  b.observations[accountId] = {
    observedAt: iso(start),
    positions: [],
    openOrders: [],
    executions: [],
  };
  b.reconciliation[accountId] = {
    at: iso(start),
    status: 'matched',
    differences: [],
  };
  const order = {
    clientOrderId: 'recovered-exit',
    accountId,
    state: 'filled',
    quantity: 1,
    filledQuantity: 1,
    remainingQuantity: 0,
    brokerOrderId: '000019953',
    updatedAt: iso(start + 9000),
    history: [
      { to: 'unknown', at: iso(start) },
      { from: 'unknown', to: 'filled', at: iso(start + 9000) },
    ],
  };
  b.orders.push(order);
  b.executions.push({
    clientOrderId: order.clientOrderId,
    executionId: 'fill-1',
    sourceExecutionId: 'official-fill-1',
    brokerOrderId: '19953',
    quantity: 1,
    at: iso(start + 7000),
    observationTimePolicy: 'kis-execution-receipt-v2',
  });
  engageKillSwitch(
    b,
    {
      scope: 'account',
      id: accountId,
      actor: 'system',
      reason: `원인 불명 주문 ${order.clientOrderId}`,
    },
    start,
  );
  return b;
}
function sample(b, offset, accountId = 'paper-krw') {
  const at = start + offset;
  b.readiness.checkedAt = iso(at);
  b.readiness.accounts[accountId].checkedAt = iso(at);
  b.observations[accountId].observedAt = iso(at);
  b.reconciliation[accountId].at = iso(at);
  return recoverBrokerPaperExperiment(b, at);
}
void test('a cancel/fill race releases only after the identified official full fill and three fresh reconciled snapshots', () => {
  const b = fixture(),
    orders = JSON.stringify(b.orders),
    fills = JSON.stringify(b.executions);
  assert.deepEqual(sample(b, 30000), []);
  assert.deepEqual(sample(b, 60000), []);
  const restored = JSON.parse(JSON.stringify(b));
  assert.deepEqual(sample(restored, 90000), ['paper-krw']);
  assert.equal(restored.killSwitches.accounts['paper-krw'].active, false);
  assert.equal(JSON.stringify(restored.orders), orders);
  assert.equal(JSON.stringify(restored.executions), fills);
});
void test('unresolved, unmatched, partial, stale and operator evidence never clears an order stop', () => {
  for (const mutate of [
    (b) => {
      b.orders[0].state = 'unknown';
    },
    (b) => {
      b.orders[0].state = 'rejected';
    },
    (b) => {
      b.orders[0].accountId = 'paper-usd';
    },
    (b) => {
      b.orders[0].filledQuantity = 0.5;
    },
    (b) => {
      b.executions[0].quantity = 0.5;
    },
    (b) => {
      b.executions.push(structuredClone(b.executions[0]));
    },
    (b) => {
      delete b.executions[0].sourceExecutionId;
    },
    (b) => {
      b.executions[0].brokerOrderId = 'other';
    },
    (b) => {
      b.orders[0].history[1].at = iso(start - 1000);
    },
    (b) => {
      b.reconciliation['paper-krw'].status = 'blocked';
    },
    (b) => {
      b.killSwitches.accounts['paper-krw'].actor = 'operator';
    },
    (b) => {
      b.liveExecution = true;
    },
  ]) {
    const b = fixture();
    mutate(b);
    for (const offset of [30000, 60000, 90000]) sample(b, offset);
    assert.equal(
      b.killSwitches.accounts['paper-krw'].active,
      true,
      mutate.toString(),
    );
  }
});
void test('the documented OPSQ1002 read-session failure can recover, while authorization and unknown errors remain stopped', () => {
  for (const code of ['OPSQ1002', 'EGW00103', 'OPSQ0002', '90020000']) {
    const b = fixture('paper-usd');
    Object.assign(b.killSwitches.accounts['paper-usd'], {
      reason: 'broker paper 계좌 읽기가 2회 연속 중단됐습니다.',
      diagnostics: { accountReadReady: false, accountErrorCode: code },
    });
    for (const offset of [30000, 60000, 90000]) sample(b, offset, 'paper-usd');
    assert.equal(
      b.killSwitches.accounts['paper-usd'].active,
      code !== 'OPSQ1002',
    );
    if (code === 'OPSQ1002')
      assert.equal(
        brokerAccountCadenceMs(
          { market: 'US', accountId: 'paper-usd' },
          start + 30000,
          fixture('paper-usd'),
        ),
        60000,
      );
  }
});

function routingStop(b, account, stage, requestPath) {
  const stop = b.killSwitches.accounts[account];
  Object.assign(stop, {
    reason: 'broker paper 계좌 읽기가 2회 연속 중단됐습니다.',
    diagnostics: {
      accountReadReady: false,
      accountErrorCode: 'EGW00300',
      stage,
      accounts: {
        [account]: {
          stage,
          readReady: false,
          errorCode: 'EGW00300',
          requestPath,
        },
      },
    },
  });
  return stop;
}

function balanceRoutingStop(b) {
  return routingStop(
    b,
    'paper-krw',
    'balance',
    '/uapi/domestic-stock/v1/trading/inquire-balance',
  );
}

const quotePaths = {
  'paper-krw': '/uapi/domestic-stock/v1/quotations/inquire-price',
  'paper-usd': '/uapi/overseas-price/v1/quotations/price',
};

for (const [accountId, quotePath] of Object.entries(quotePaths)) {
  void test(`${accountId} quote routing stop recovers after three fresh and reconciled account reads`, () => {
    const book = fixture(accountId);
    routingStop(book, accountId, 'quote', quotePath);
    assert.deepEqual(sample(book, 30_000, accountId), []);
    assert.deepEqual(sample(book, 40_000, accountId), []);
    assert.deepEqual(sample(book, 60_000, accountId), []);
    const restored = JSON.parse(JSON.stringify(book));
    assert.deepEqual(sample(restored, 90_000, accountId), [accountId]);
    assert.equal(restored.killSwitches.accounts[accountId].active, false);
    assert.deepEqual(restored.orders, book.orders);
    assert.deepEqual(restored.executions, book.executions);
  });
}

void test('quote routing recovery requires matching account, stage and read path as well as valid reconciliation', () => {
  const accountId = 'paper-usd';
  for (const mutate of [
    (b, stop, diagnostic) => {
      diagnostic.requestPath = quotePaths['paper-krw'];
    },
    (b, stop, diagnostic) => {
      diagnostic.requestPath = '/uapi/overseas-stock/v1/trading/order';
    },
    (b, stop, diagnostic) => {
      diagnostic.stage = 'balance_NASD';
    },
    (b, stop) => {
      stop.actor = 'operator';
    },
    (b) => {
      b.reconciliation[accountId].status = 'blocked';
    },
    (b) => {
      b.orders[0].state = 'cancel_pending';
    },
  ]) {
    const book = fixture(accountId);
    const stop = routingStop(book, accountId, 'quote', quotePaths[accountId]);
    mutate(book, stop, stop.diagnostics.accounts[accountId]);
    for (const offset of [30_000, 60_000, 90_000])
      assert.deepEqual(sample(book, offset, accountId), []);
    assert.equal(book.killSwitches.accounts[accountId].active, true);
  }
});

void test('a recorded domestic balance routing failure recovers only with three fresh matched reads, never a routing error on a mutation', () => {
  const book = fixture();
  balanceRoutingStop(book);
  assert.deepEqual(sample(book, 30000), []);
  assert.deepEqual(sample(book, 60000), []);
  assert.deepEqual(sample(book, 90000), ['paper-krw']);
  for (const mutate of [
    (b, s) => {
      s.diagnostics.accounts['paper-krw'].requestPath =
        '/uapi/domestic-stock/v1/trading/order-cash';
    },
    (b, s) => {
      delete s.diagnostics.accounts;
    },
    (b, s) => {
      s.actor = 'operator';
    },
    (b) => {
      b.orders[0].state = 'unknown';
    },
    (b) => {
      b.reconciliation['paper-krw'].status = 'blocked';
    },
    (b) => {
      b.liveExecution = true;
    },
  ]) {
    const b = fixture();
    const stop = balanceRoutingStop(b);
    mutate(b, stop);
    for (const t of [30000, 60000, 90000]) assert.deepEqual(sample(b, t), []);
    assert.equal(stop.active, true);
  }
});

void test(
  'PostgreSQL recovery survives reloading the ledger and never modifies the recovered order or its fills',
  { skip: process.env.PAPER_POSTGRES_TEST !== '1' },
  async () => {
    const { default: pg } = await import('pg');
    const { initializeMarketTrading, updateBrokerPaperReadiness } =
      await import('../src/trading/market-store.mjs');
    const { readBrokerState, persistBrokerState } =
      await import('../src/trading/broker-state-store.mjs');
    const { withTransaction } = await import('../src/db.mjs');
    const schema = `recovery_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      await pool.query(
        await readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
      );
      await initializeMarketTrading(pool);
      const b = fixture();
      balanceRoutingStop(b);
      await pool.query(
        "UPDATE paper_trading_sessions SET broker_payload=$1 WHERE id='market-v1'",
        [JSON.stringify(b)],
      );
      for (const offset of [30000, 60000, 90000]) {
        const at = start + offset;
        await withTransaction(pool, async (client) => {
          const s = await readBrokerState(client, { lock: true });
          s.brokerPaper.observations['paper-krw'].observedAt = iso(at);
          s.brokerPaper.reconciliation['paper-krw'].at = iso(at);
          await persistBrokerState(client, s);
        });
        await updateBrokerPaperReadiness(
          pool,
          {
            checkedAt: iso(at),
            accounts: {
              'paper-krw': {
                readReady: true,
                marketDataReady: true,
                checkedAt: iso(at),
              },
            },
          },
          at,
        );
        const restored = (await readBrokerState(pool)).brokerPaper;
        assert.equal(
          restored.killSwitches.accounts['paper-krw'].active,
          offset < 90000,
        );
        assert.deepEqual(restored.orders, b.orders);
        assert.deepEqual(restored.executions, b.executions);
      }
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
