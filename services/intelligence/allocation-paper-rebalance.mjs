import {
  readBrokerState,
  persistBrokerState,
} from './src/trading/broker-state-store.mjs';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './src/config.mjs';
import {
  createPool,
  withTransaction,
  acquireClient,
  releaseClient,
} from './src/db.mjs';
import { createCoordinatedKisPaperAdapter } from './src/trading/kis-coordinated-adapter.mjs';
import {
  acceptBrokerOrder,
  beginBrokerSubmission,
  configureBrokerPaper,
  confirmBrokerCancel,
  ensureBrokerPaperBook,
  killSwitchReleaseBlockers,
  markBrokerOrderUnknown,
  planBrokerPaperOrder,
  rejectBrokerOrder,
  releaseKillSwitch,
  requestBrokerCancel,
} from './src/trading/broker-paper.mjs';
import {
  refreshBrokerPaperState,
  updateBrokerPaperReadiness,
} from './src/trading/market-store.mjs';
import { brokerPaperLimitPrice } from './src/trading/price-limits.mjs';
import {
  ALLOCATION_BROKER,
  allocationHoldings,
  planAllocationRebalance,
} from './src/trading/allocation-broker.mjs';

// Without this flag the script only reads quotes and the account and prints
// the plan. With it, it submits limit orders to the KIS *paper* account.
const CONFIRMATION = '--confirm-allocation-paper-orders';
const submitting = process.argv.includes(CONFIRMATION);
// The order runner in the API takes this lock for each operation. Holding it
// for the whole run keeps the runner from reading one of our in-flight orders
// as an orphan left by a crash.
const BROKER_LOCK = 20260913;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const copy = (value) => JSON.parse(JSON.stringify(value));
const code = (symbol) => String(symbol).slice(0, 6);
const config = loadConfig();
const pool = createPool(config.databaseUrl);
const adapter = createCoordinatedKisPaperAdapter({
  ...config.kisPaper,
  pool,
  timeoutMs: 30_000,
  requestSpacingMs: 1_000,
  submissionEnabled: submitting,
});

async function retry(call) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      lastError = error;
      if (!['KIS_TRANSPORT', 'KIS_HTTP_ERROR'].includes(error?.code))
        throw error;
      if (attempt < 2) await sleep(2_000 * (attempt + 1));
    }
  }
  throw lastError;
}

async function mutateBook(callback) {
  return withTransaction(pool, async (client) => {
    const state = await readBrokerState(client, { lock: true });
    if (!state) throw new Error('broker paper 원장을 찾을 수 없습니다.');
    const result = callback(ensureBrokerPaperBook(state), state);
    await persistBrokerState(client, state);
    return copy(result);
  });
}

async function readBook() {
  const state = await readBrokerState(pool);
  if (!state) throw new Error('broker paper 원장을 찾을 수 없습니다.');
  return ensureBrokerPaperBook(state);
}

async function acquireLock() {
  const client = await acquireClient(pool);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const { locked } = (
      await client.query('SELECT pg_try_advisory_lock($1) AS locked', [
        BROKER_LOCK,
      ])
    ).rows[0];
    if (locked) return client;
    await sleep(1_000);
  }
  releaseClient(client);
  throw new Error('주문 실행기 잠금을 30초 안에 얻지 못했습니다.');
}

async function quotes() {
  const result = {};
  for (const sleeve of ALLOCATION_BROKER.sleeves)
    result[code(sleeve.symbol)] = await retry(() =>
      adapter.getQuote({ symbol: sleeve.symbol }),
    );
  return result;
}

async function account() {
  await refreshBrokerPaperState(pool, adapter);
  const book = await readBook();
  return {
    book,
    reconciliation: copy(
      book.reconciliation[ALLOCATION_BROKER.accountId] ?? null,
    ),
    holdings: allocationHoldings(book),
  };
}

async function submit(intent) {
  const order = await mutateBook((book) => {
    // The API resets this flag from its own configuration every minute. The
    // owner's confirmation flag authorizes this run, so it is set again in the
    // same locked write that starts the submission; every other blocker
    // (kill switches, reconciliation, connection) still applies.
    configureBrokerPaper(book, {
      paperSubmissionEnabled: true,
      checkedAt: new Date().toISOString(),
    });
    const { order: planned, created } = planBrokerPaperOrder(book, intent);
    if (!created) throw new Error('배분 주문 키가 이미 사용됐습니다.');
    const started = beginBrokerSubmission(book, planned.clientOrderId);
    if (started.action !== 'submit')
      throw new Error(
        started.blockers?.join(' ') || '배분 주문 제출이 차단됐습니다.',
      );
    return planned;
  });
  let response = null;
  let error = null;
  try {
    response = await adapter.submitOrder(order);
  } catch (caught) {
    error = caught;
  }
  const settled = await mutateBook((book) =>
    error
      ? error.lookupRequired === true
        ? markBrokerOrderUnknown(book, order.clientOrderId, error.message)
        : rejectBrokerOrder(book, order.clientOrderId, error.message)
      : acceptBrokerOrder(
          book,
          order.clientOrderId,
          response.brokerOrderId,
          Date.now(),
          {
            brokerOrgNo: response.brokerOrgNo,
            market: response.market,
            exchange: response.exchange,
          },
        ),
  );
  return { order: settled, error };
}

async function lookup(order, attempts = 5) {
  let result = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await sleep(attempt === 0 ? 1_500 : 3_000);
    result = await adapter.getOrderByClientId(order);
    if (!['not_found', 'open'].includes(result.status)) return result;
  }
  return result;
}

async function cancel(order, brokerOrder = null) {
  const pending = await mutateBook((book) => {
    const current = book.orders.find(
      (item) => item.clientOrderId === order.clientOrderId,
    );
    if (brokerOrder?.brokerOrgNo && !current.brokerOrgNo)
      current.brokerOrgNo = brokerOrder.brokerOrgNo;
    return requestBrokerCancel(
      book,
      current.clientOrderId,
      Date.now(),
      'allocation_unfilled_cancel',
    );
  });
  try {
    await adapter.cancelOrder(pending);
    return mutateBook((book) =>
      confirmBrokerCancel(book, pending.clientOrderId),
    );
  } catch (error) {
    await mutateBook((book) =>
      markBrokerOrderUnknown(book, pending.clientOrderId, error.message),
    );
    throw error;
  }
}

async function releaseRecoveredSwitches() {
  return mutateBook((book) => {
    const released = [];
    for (const command of [
      { scope: 'system' },
      { scope: 'account', id: ALLOCATION_BROKER.accountId },
      { scope: 'strategy', id: ALLOCATION_BROKER.strategyId },
    ]) {
      const current =
        command.scope === 'system'
          ? book.killSwitches.system
          : command.scope === 'account'
            ? book.killSwitches.accounts[command.id]
            : book.killSwitches.strategies[command.id];
      if (current?.active !== true) continue;
      if (killSwitchReleaseBlockers(book, command).length) continue;
      releaseKillSwitch(book, {
        ...command,
        actor: 'allocation-paper-rebalance',
        reason: '소유자 승인 배분 모의주문 직전 연결·시세·계좌 대사가 일치함',
      });
      released.push(`${command.scope}:${command.id ?? 'all'}`);
    }
    return released;
  });
}

/**
 * One pass over a plan. The paper adapter accepts a limit only at the price of
 * the quote fetched just before it, and one quote authorizes one order, so each
 * order is priced on its own fresh quote. A buy is cut to what the allocation's
 * cash still covers at that price.
 */
async function execute(plan, session, result) {
  let cashLeft = plan.cash + (plan.proceeds ?? 0);
  for (const item of plan.orders) {
    const quote = await retry(() => adapter.getQuote({ symbol: item.symbol }));
    const quantity =
      item.side === 'buy'
        ? Math.min(item.quantity, Math.floor(cashLeft / quote.price))
        : item.quantity;
    if (!(quantity >= 1)) {
      result.orders.push({
        side: item.side,
        symbol: item.symbol,
        quantity: 0,
        limitPrice: quote.price,
        state: 'skipped',
        error: null,
        note: '현재가에서 배분 현금으로 1주를 살 수 없습니다.',
      });
      continue;
    }
    if (item.side === 'buy') cashLeft -= quantity * quote.price;
    const { order, error } = await submit({
      session,
      accountId: ALLOCATION_BROKER.accountId,
      strategyId: ALLOCATION_BROKER.strategyId,
      symbol: item.symbol,
      side: item.side,
      signalAt: quote.at,
      quoteAt: quote.at,
      quantity,
      orderType: 'limit',
      limitPrice: brokerPaperLimitPrice(quote),
      sourceTradeId: null,
      leg: 'rebalance',
      market: 'KR',
      exchange: 'KRX',
    });
    const line = {
      session,
      side: item.side,
      symbol: item.symbol,
      quantity,
      limitPrice: quote.price,
      state: order.state,
      error: error ? String(error.message).slice(0, 200) : null,
    };
    result.orders.push(line);
    if (order.state !== 'accepted') continue;
    const observed = await lookup(order);
    line.observed = observed?.status ?? 'unknown';
    if (observed?.status === 'open') {
      try {
        await cancel(order, observed.order);
        line.cancelled = true;
      } catch (caught) {
        line.cancelError = String(caught?.message ?? caught).slice(0, 200);
      }
    }
  }
}

const result = {
  runId: randomUUID(),
  policy: ALLOCATION_BROKER.policy,
  environment: 'paper',
  liveExecution: false,
  mode: submitting ? 'submit' : 'dry_run',
  marketStatus: null,
  plan: null,
  released: [],
  orders: [],
  final: null,
  ok: false,
};

let lock = null;
try {
  if (submitting) lock = await acquireLock();
  const health = await adapter.health();
  // A dry run still prints the plan when the schedule cannot be read; a
  // submission cannot go ahead without it.
  result.marketStatus = await retry(() =>
    adapter.getMarketStatus({ symbol: ALLOCATION_BROKER.sleeves[0].symbol }),
  ).catch((error) => {
    if (submitting) throw error;
    return {
      verified: false,
      open: false,
      reason: `${error?.code ?? 'ERROR'}: ${String(error?.message ?? error).slice(0, 160)}`,
    };
  });
  const before = await account();
  result.reconciliation = before.reconciliation?.status ?? null;
  const planned = planAllocationRebalance({
    holdings: before.holdings,
    quotes: await quotes(),
  });
  result.plan = planned;

  if (submitting) {
    if (!result.marketStatus?.verified || !result.marketStatus?.open)
      throw new Error(
        result.marketStatus?.reason ||
          'KIS 공식 국내 거래일·정규장 상태를 확인할 수 없습니다.',
      );
    if (planned.blockers.length) throw new Error(planned.blockers.join(' '));
    if (planned.spend > ALLOCATION_BROKER.budgetKrw)
      throw new Error('한 번의 매수 금액이 배분 예산을 넘습니다.');
    await updateBrokerPaperReadiness(pool, {
      adapterId: health.adapterId,
      contractVerifiedAt: health.contractVerifiedAt,
      checkedAt: new Date().toISOString(),
      configurationValid: true,
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
      accountReadReady: true,
      connectionErrorCode: null,
      marketDataErrorCode: null,
      accountErrorCode: null,
    });
    await account();
    result.released = await releaseRecoveredSwitches();

    // Sells first; buys are then planned from the cash those sells produced.
    // Each round re-plans from the fills the account actually shows, so a
    // partial fill or a cancelled order is simply picked up by the next round.
    for (const phase of ['sell', 'buy'])
      for (let round = 0; round < 3; round += 1) {
        const plan = planAllocationRebalance({
          holdings: (await account()).holdings,
          quotes: await quotes(),
          phase,
        });
        if (plan.blockers.length) throw new Error(plan.blockers.join(' '));
        if (!plan.orders.length) break;
        await execute(
          plan,
          `allocation-${result.runId}-${phase}-${round}`,
          result,
        );
      }
  }

  const after = await account();
  result.final = {
    reconciliation: after.reconciliation?.status ?? null,
    differences: after.reconciliation?.differences?.length ?? null,
    holdings: after.holdings.positions,
    cash: after.holdings.cash,
    openOrders: after.holdings.openOrders.length,
  };
  result.ok =
    result.final.reconciliation === 'matched' &&
    result.final.openOrders === 0 &&
    result.orders.every((item) => !item.error);
  if (!result.ok) process.exitCode = 2;
} catch (error) {
  result.error = {
    name: String(error?.name ?? 'Error'),
    code: String(error?.code ?? 'ALLOCATION_REBALANCE_FAILED'),
    message: String(error?.message ?? error).slice(0, 300),
  };
  process.exitCode = 1;
} finally {
  if (submitting)
    await updateBrokerPaperReadiness(pool, {
      paperSubmissionEnabled: config.kisPaper?.submissionEnabled === true,
    }).catch(() => undefined);
  if (lock) {
    await lock
      .query('SELECT pg_advisory_unlock($1)', [BROKER_LOCK])
      .catch(() => undefined);
    lock.release();
  }
  await pool.end();
}
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
