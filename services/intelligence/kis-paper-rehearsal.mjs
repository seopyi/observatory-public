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
import { BROKER_PAPER_ACCOUNTS } from './src/trading/broker-paper-runtime.mjs';
import { brokerPaperLimitPrice } from './src/trading/price-limits.mjs';
import {
  assertFreshDomesticTradingMinute,
  assertOneShareRehearsalWindow,
  planOneSharePaperRehearsal,
} from './src/trading/kis-paper-rehearsal-plan.mjs';

const CONFIRMATION = '--confirm-one-share-paper-order';
const SYMBOL = '005930.KS';
const STRATEGY = 'broker-paper-rehearsal';

if (!process.argv.includes(CONFIRMATION)) {
  process.stderr.write(
    `Refusing to submit. Re-run with ${CONFIRMATION} after explicit owner approval.\n`,
  );
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const copy = (value) => JSON.parse(JSON.stringify(value));
const config = loadConfig();
const pool = createPool(config.databaseUrl);
let operationClient;
const adapter = createCoordinatedKisPaperAdapter({
  ...config.kisPaper,
  pool,
  timeoutMs: 12_000,
  requestSpacingMs: 1_000,
  submissionEnabled: true,
});

async function quoteWithRetry(input) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await adapter.getQuote(input);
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
    const book = ensureBrokerPaperBook(state);
    const result = callback(book, state);
    await persistBrokerState(client, state);
    return copy(result);
  });
}

async function readBook() {
  const state = await readBrokerState(pool);
  if (!state) throw new Error('broker paper 원장을 찾을 수 없습니다.');
  return ensureBrokerPaperBook(state);
}

async function prepareSubmission(intent) {
  return mutateBook((book) => {
    const { order, created } = planBrokerPaperOrder(book, intent);
    if (!created) throw new Error('리허설 주문 키가 이미 사용됐습니다.');
    const result = beginBrokerSubmission(book, order.clientOrderId);
    if (result.action !== 'submit')
      throw new Error(
        result.blockers?.join(' ') || '리허설 주문 제출이 차단됐습니다.',
      );
    return order;
  });
}

async function finishSubmission(order, response, error) {
  return mutateBook((book) => {
    if (error)
      return error.lookupRequired === true
        ? markBrokerOrderUnknown(book, order.clientOrderId, error.message)
        : rejectBrokerOrder(book, order.clientOrderId, error.message);
    return acceptBrokerOrder(
      book,
      order.clientOrderId,
      response.brokerOrderId,
      Date.now(),
      {
        brokerOrgNo: response.brokerOrgNo,
        market: response.market,
        exchange: response.exchange,
      },
    );
  });
}

async function submit(intent) {
  const order = await prepareSubmission(intent);
  try {
    const response = await adapter.submitOrder(order);
    return await finishSubmission(order, response, null);
  } catch (error) {
    await finishSubmission(order, null, error);
    throw error;
  }
}

async function assertCurrentTradingMinute() {
  const minute = await adapter.getRecentDomesticMinute({ symbol: SYMBOL });
  assertFreshDomesticTradingMinute(minute.at);
}

async function cancel(order, lookupOrder = null) {
  const pending = await mutateBook((book) => {
    const current = book.orders.find(
      (item) => item.clientOrderId === order.clientOrderId,
    );
    if (!current) throw new Error('취소할 리허설 주문을 찾을 수 없습니다.');
    if (lookupOrder?.brokerOrgNo && !current.brokerOrgNo)
      current.brokerOrgNo = lookupOrder.brokerOrgNo;
    return requestBrokerCancel(
      book,
      current.clientOrderId,
      Date.now(),
      'owner_approved_rehearsal_cancel',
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

async function lookup(order, attempts = 4) {
  let result = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await sleep(attempt === 0 ? 900 : 1_500);
    result = await adapter.getOrderByClientId(order);
    if (result.status !== 'not_found') return result;
  }
  return result;
}

async function accountState() {
  await refreshBrokerPaperState(pool, adapter, Date.now(), {
    accounts: BROKER_PAPER_ACCOUNTS.filter((a) => a.market === 'KR'),
  });
  const book = await readBook();
  const observation = book.observations['paper-krw'];
  const reconciliation = book.reconciliation['paper-krw'];
  return {
    positions: copy(observation?.positions ?? []),
    openOrders: copy(observation?.openOrders ?? []),
    executions: copy(observation?.executions ?? []),
    reconciliation: copy(reconciliation ?? null),
  };
}

function makeIntent({ quote, side, sourceTradeId, sequence = 0 }) {
  return {
    session: `rehearsal-${sourceTradeId}`,
    accountId: 'paper-krw',
    strategyId: STRATEGY,
    symbol: SYMBOL,
    side,
    signalAt: quote.at,
    quoteAt: quote.at,
    quantity: 1,
    orderType: 'limit',
    limitPrice: brokerPaperLimitPrice(quote),
    sourceTradeId,
    leg: side === 'buy' ? 'entry' : 'exit',
    market: 'KR',
    exchange: 'KRX',
    repriceSequence: sequence,
  };
}

async function flatten(sourceTradeId, result) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const state = await accountState();
    if (state.openOrders.length)
      throw new Error(
        '기존 미체결 주문이 남아 있어 중복 청산 주문을 제출하지 않습니다.',
      );
    const held = state.positions.find((item) => item.symbol === '005930');
    if (!held || Number(held.quantity) === 0) return state;
    if (Number(held.quantity) !== 1)
      throw new Error(
        `리허설 범위를 벗어난 보유수량입니다: ${Number(held.quantity)}`,
      );
    assertOneShareRehearsalWindow();
    await assertCurrentTradingMinute();
    const book = await readBook();
    const sequence =
      Math.max(
        -1,
        ...book.orders
          .filter(
            (item) =>
              item.sourceTradeId === sourceTradeId &&
              item.side === 'sell' &&
              item.leg === 'exit',
          )
          .map((item) => Number(item.repriceSequence ?? 0)),
      ) + 1;
    const quote = await quoteWithRetry({ symbol: SYMBOL });
    const sell = await submit(
      makeIntent({
        quote,
        side: 'sell',
        sourceTradeId,
        sequence,
      }),
    );
    result.flattenOrderIds.push(sell.brokerOrderId);
    const status = await lookup(sell);
    result.flattenStatuses.push(status?.status ?? 'unknown');
    if (status?.status === 'open') {
      try {
        await cancel(sell, status.order);
      } catch {
        // The reconciliation below decides whether it filled during cancel.
      }
    }
  }
  return accountState();
}

async function releaseRecoveredSwitches() {
  return mutateBook((book) => {
    const released = [];
    const commands = [
      { scope: 'system' },
      { scope: 'account', id: 'paper-krw' },
      { scope: 'account', id: 'paper-usd' },
      { scope: 'strategy', id: STRATEGY },
    ];
    for (const command of commands) {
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
        actor: 'broker-paper-rehearsal',
        reason: '소유자 승인 리허설에서 최신 연결·시세·계좌 대사가 일치함',
      });
      released.push(`${command.scope}:${command.id ?? 'all'}`);
    }
    return released;
  });
}

const result = {
  rehearsalId: randomUUID(),
  environment: 'paper',
  liveExecution: false,
  symbol: SYMBOL,
  quantity: 1,
  buyOrderId: null,
  buyObservedStatus: null,
  cancelAttempted: false,
  cancelConfirmed: false,
  flattenOrderIds: [],
  flattenStatuses: [],
  marketStatus: null,
  final: null,
  ok: false,
};

try {
  // The background runner must not interpret a one-off in-flight order as a
  // crash recovery. Share its operation lock until the rehearsal is reconciled.
  operationClient = await acquireClient(pool);
  await operationClient.query('SELECT pg_advisory_lock(20260913)');
  process.stderr.write('[rehearsal] Checking connection and quotes\n');
  const health = await adapter.health();
  await quoteWithRetry({ symbol: SYMBOL });
  await quoteWithRetry({ symbol: 'AAPL', exchange: 'NASD' });
  const readiness = {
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
  };
  await updateBrokerPaperReadiness(pool, {
    ...readiness,
  });
  process.stderr.write(
    '[rehearsal] Reading and reconciling existing holdings\n',
  );
  const before = await accountState();
  const existingBook = await readBook();
  const plan = planOneSharePaperRehearsal({
    ...before,
    orders: existingBook.orders,
  });
  const existingBuy = plan.existingBuy;
  const recovering = plan.mode === 'recover_exit';
  const alreadyCompleted = plan.mode === 'completed';
  if (!alreadyCompleted) {
    result.marketStatus = await adapter.getMarketStatus({ symbol: SYMBOL });
    if (
      result.marketStatus?.verified !== true ||
      result.marketStatus?.open !== true
    )
      throw new Error(
        result.marketStatus?.reason ||
          'KIS 공식 국내 거래일·정규장 상태를 확인할 수 없습니다.',
      );
  }
  await releaseRecoveredSwitches();
  process.stderr.write('[rehearsal] Recovered safety switches checked\n');

  const sourceTradeId = plan.sourceTradeId ?? `rehearsal-${result.rehearsalId}`;
  if (recovering || alreadyCompleted) {
    result.buyOrderId = existingBuy.brokerOrderId;
    result.buyObservedStatus = 'filled_or_closed';
  } else {
    assertOneShareRehearsalWindow();
    await assertCurrentTradingMinute();
    const quote = await quoteWithRetry({ symbol: SYMBOL });
    const buy = await submit(makeIntent({ quote, side: 'buy', sourceTradeId }));
    result.buyOrderId = buy.brokerOrderId;
    const observed = await lookup(buy);
    result.buyObservedStatus = observed?.status ?? 'unknown';
    if (observed?.status === 'open') {
      result.cancelAttempted = true;
      try {
        await cancel(buy, observed.order);
        result.cancelConfirmed = true;
      } catch {
        // A fill racing the cancellation is resolved by the account refresh.
      }
    }
  }

  if (!alreadyCompleted) {
    process.stderr.write(
      '[rehearsal] Closing the identified rehearsal position\n',
    );
    await accountState();
    await flatten(sourceTradeId, result);
  }
  await releaseRecoveredSwitches();
  const verified = await accountState();
  process.stderr.write('[rehearsal] Final reconciliation complete\n');
  result.final = {
    positions: verified.positions.length,
    openOrders: verified.openOrders.length,
    executions: verified.executions.length,
    reconciliationStatus: verified.reconciliation?.status ?? null,
    differences: verified.reconciliation?.differences?.length ?? null,
  };
  result.ok =
    result.final.positions === 0 &&
    result.final.openOrders === 0 &&
    result.final.reconciliationStatus === 'matched';
  if (!result.ok) process.exitCode = 2;
} catch (error) {
  result.error = {
    name: String(error?.name ?? 'Error'),
    code: String(error?.code ?? 'REHEARSAL_FAILED'),
    message: String(error?.message ?? error).slice(0, 300),
  };
  process.exitCode = 2;
} finally {
  await updateBrokerPaperReadiness(pool, {
    paperSubmissionEnabled: config.kisPaper.submissionEnabled,
    checkedAt: new Date().toISOString(),
  }).catch(() => undefined);
  if (operationClient) {
    let discard = false;
    await operationClient
      .query('SELECT pg_advisory_unlock(20260913)')
      .catch(() => {
        discard = true;
      });
    releaseClient(operationClient, discard);
  }
  await pool.end();
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
