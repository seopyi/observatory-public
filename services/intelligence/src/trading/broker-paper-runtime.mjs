import {
  acceptBrokerOrder,
  engageKillSwitch,
  expectedBrokerAccount,
  recordBrokerFill,
  recordBrokerPaperObservation,
  reconcileBrokerAccount,
  validateBrokerPaperAdapter,
} from './broker-paper.mjs';
import { brokerObservationMatchesOrder } from './broker-order-identity.mjs';

export const BROKER_PAPER_ACCOUNTS = Object.freeze([
  Object.freeze({
    accountId: 'paper-krw',
    market: 'KR',
    currency: 'KRW',
    exchange: 'KRX',
  }),
  Object.freeze({
    accountId: 'paper-usd',
    market: 'US',
    currency: 'USD',
    exchange: 'NASD',
  }),
]);
export const BROKER_EXECUTION_LOOKBACK_MS = 7 * 86_400_000;

const iso = (at) => new Date(at).toISOString();
const localDayStart = (at, timeZone) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(at))
      .map((item) => [item.type, item.value]),
  );
  const desiredUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
  );
  let candidate = desiredUtc;
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const observed = Object.fromEntries(
      formatter
        .formatToParts(new Date(candidate))
        .map((item) => [item.type, item.value]),
    );
    const observedUtc = Date.UTC(
      Number(observed.year),
      Number(observed.month) - 1,
      Number(observed.day),
      Number(observed.hour),
      Number(observed.minute),
      Number(observed.second),
    );
    const correction = desiredUtc - observedUtc;
    candidate += correction;
    if (correction === 0) break;
  }
  return candidate;
};
const executionKey = (item) =>
  item?.sourceExecutionId ?? item?.executionId ?? null;
const finiteNonNegative = (value) => Number.isFinite(value) && value >= 0;

function externalExecutionsSinceBaseline(book, accountId, executions) {
  return executions.flatMap((item) => {
    const key = executionKey(item);
    if (!key) return [];
    const progress = book.brokerFillProgress[key];
    const baselineQuantity = Number(progress?.baselineQuantity ?? 0);
    const baselineNotional = Number(progress?.baselineNotional ?? 0);
    const baselineFee = Number(progress?.baselineFee ?? 0);
    const quantity = Number(item.quantity) - baselineQuantity;
    const notional =
      Number(item.quantity) * Number(item.price) - baselineNotional;
    const fee = Number(item.fee ?? 0) - baselineFee;
    if (quantity <= 1e-9) return [];
    return [
      {
        executionId: key,
        sourceExecutionId: key,
        clientOrderId: item.clientOrderId ?? null,
        brokerOrderId: item.brokerOrderId ?? null,
        quantity,
        price: notional / quantity,
        fee,
        at: item.at,
        accountId,
      },
    ];
  });
}

function syncBrokerFills(book, accountId, executions, at) {
  for (const item of executions) {
    const key = executionKey(item);
    const brokerOrderId = item.brokerOrderId;
    if (!key || !brokerOrderId) continue;
    const quantity = Number(item.quantity);
    const price = Number(item.price);
    const fee = Number(item.fee ?? 0);
    if (!(quantity > 0 && price > 0 && finiteNonNegative(fee))) continue;
    const previous = book.brokerFillProgress[key] ?? {
      accountId,
      brokerOrderId,
      quantity: 0,
      notional: 0,
      fee: 0,
      baselineQuantity: 0,
      baselineNotional: 0,
      baselineFee: 0,
    };
    const currentNotional = quantity * price;
    if (
      quantity + 1e-9 < Number(previous.quantity) ||
      currentNotional + 0.000001 < Number(previous.notional) ||
      fee + 0.01 < Number(previous.fee)
    ) {
      engageKillSwitch(
        book,
        {
          scope: 'account',
          id: accountId,
          reason: `브로커 누적 체결값이 감소했습니다: ${key}`,
          actor: 'system',
        },
        at,
      );
      continue;
    }
    const deltaQuantity = quantity - Number(previous.quantity);
    if (deltaQuantity <= 1e-9) continue;
    const candidates = book.orders.filter(
      (candidate) =>
        candidate.accountId === accountId &&
        brokerObservationMatchesOrder(item, candidate),
    );
    if (candidates.length !== 1) continue;
    const order = candidates[0];
    const deltaNotional = currentNotional - Number(previous.notional);
    const deltaFee = fee - Number(previous.fee);
    if (!(deltaNotional > 0 && finiteNonNegative(deltaFee))) {
      engageKillSwitch(
        book,
        {
          scope: 'account',
          id: accountId,
          reason: `브로커 체결 증분을 계산할 수 없습니다: ${key}`,
          actor: 'system',
        },
        at,
      );
      continue;
    }
    recordBrokerFill(
      book,
      order.clientOrderId,
      {
        executionId: `${key}:${quantity}:${fee}`,
        sourceExecutionId: key,
        quantity: deltaQuantity,
        price: deltaNotional / deltaQuantity,
        fee: deltaFee,
        at: item.at ?? at,
        orderAt: item.orderAt ?? null,
        observationTimePolicy: item.observationTimePolicy ?? null,
      },
      at,
    );
    book.brokerFillProgress[key] = {
      ...previous,
      accountId,
      brokerOrderId,
      quantity,
      notional: currentNotional,
      fee,
      updatedAt: iso(at),
    };
  }
}

function recoverKnownBrokerOrders(book, accountId, openOrders, at) {
  for (const order of book.orders) {
    if (
      order.accountId !== accountId ||
      order.state !== 'unknown' ||
      !order.brokerOrderId
    )
      continue;
    const observed = openOrders.find(
      (item) =>
        brokerObservationMatchesOrder(item, order) &&
        book.orders.filter(
          (candidate) =>
            candidate.accountId === accountId &&
            brokerObservationMatchesOrder(item, candidate),
        ).length === 1,
    );
    if (!observed) continue;
    acceptBrokerOrder(book, order.clientOrderId, order.brokerOrderId, at, {
      brokerOrgNo: observed.brokerOrgNo,
      market: observed.market,
      exchange: observed.exchange,
    });
  }
}

export async function collectBrokerPaperAccountSnapshots(
  adapter,
  {
    accounts = BROKER_PAPER_ACCOUNTS,
    baselines = {},
    now = Date.now(),
    signal,
    onSnapshot,
    onStep,
    priority = 5,
  } = {},
) {
  validateBrokerPaperAdapter(adapter);
  const snapshots = [];
  for (const target of accounts) {
    signal?.throwIfAborted();
    const baseline = baselines[target.accountId];
    const baselineAt = Date.parse(baseline?.establishedAt ?? '');
    const timeZone = target.market === 'US' ? 'America/New_York' : 'Asia/Seoul';
    const executionFrom = Math.max(
      Number.isFinite(baselineAt) ? baselineAt : now,
      localDayStart(now - BROKER_EXECUTION_LOOKBACK_MS, timeZone),
    );
    const query = {
      market: target.market,
      exchange: target.exchange,
      from: executionFrom,
      at: now,
      signal,
      priority,
      onStep: (stage) => onStep?.(stage, target.accountId),
    };
    onStep?.('open_orders', target.accountId);
    const openOrders = await adapter.listOpenOrders(query);
    onStep?.('executions', target.accountId);
    const executions = await adapter.listExecutions(query);
    // Balance is last so reconciliation compares the queried fills with a
    // newly received balance, rather than one captured before the queue wait.
    onStep?.('balance', target.accountId);
    const account = await adapter.getAccount({ ...query, openOrders });
    const snapshot = {
      target,
      account,
      openOrders,
      executions,
      baselineEstablishedAt: baseline?.establishedAt ?? null,
      executionFrom,
      observedAt: account.checkedAt ?? now,
    };
    signal?.throwIfAborted();
    snapshots.push(snapshot);
    await onSnapshot?.(snapshot);
  }
  return snapshots;
}

export function applyBrokerPaperAccountSnapshots(
  book,
  snapshots,
  now = Date.now(),
) {
  const results = [];
  for (const snapshot of snapshots) {
    const { target, account, openOrders, executions } = snapshot;
    const baseline = book.accountBaselines[target.accountId];
    if ((baseline?.establishedAt ?? null) !== snapshot.baselineEstablishedAt)
      throw new Error(
        '계좌 기준점이 조회 중 변경되어 다음 주기에 다시 확인합니다.',
      );
    const previousAt = Date.parse(
      book.observations[target.accountId]?.observedAt ?? '',
    );
    const snapshotAt =
      typeof snapshot.observedAt === 'number'
        ? snapshot.observedAt
        : Date.parse(snapshot.observedAt ?? '');
    if (
      Number.isFinite(previousAt) &&
      Number.isFinite(snapshotAt) &&
      snapshotAt < previousAt
    ) {
      results.push(
        book.reconciliation[target.accountId] ?? {
          accountId: target.accountId,
          status: 'not_checked',
          at: iso(now),
          differences: [],
        },
      );
      continue;
    }
    const observation = recordBrokerPaperObservation(
      book,
      {
        ...account,
        accountId: target.accountId,
        market: target.market,
        currency: target.currency,
        openOrders,
        executions,
        observedAt: snapshot.observedAt,
      },
      now,
    );
    if (!baseline) {
      const result = {
        accountId: target.accountId,
        status: 'baseline_required',
        at: iso(now),
        differences: [],
      };
      book.reconciliation[target.accountId] = result;
      results.push(result);
      continue;
    }
    recoverKnownBrokerOrders(
      book,
      target.accountId,
      observation.openOrders,
      now,
    );
    syncBrokerFills(book, target.accountId, observation.executions, now);
    const internal = expectedBrokerAccount(book, target.accountId);
    internal.executions = internal.executions.filter(
      (item) => Date.parse(item.at ?? '') >= snapshot.executionFrom,
    );
    const broker = {
      cash: observation.cash,
      positions: observation.positions,
      openOrders: observation.openOrders,
      executions: externalExecutionsSinceBaseline(
        book,
        target.accountId,
        observation.executions,
      ),
    };
    results.push(
      reconcileBrokerAccount(
        book,
        {
          accountId: target.accountId,
          internal,
          broker,
          cashTolerance: target.currency === 'KRW' ? 1 : 0.01,
          executionPriceTolerance: target.currency === 'KRW' ? 1 : 0.0001,
        },
        now,
      ),
    );
  }
  return results;
}

export async function refreshBrokerPaperAccounts(
  book,
  adapter,
  { accounts = BROKER_PAPER_ACCOUNTS, now = Date.now() } = {},
) {
  const collectionClock = Date.now();
  const snapshots = await collectBrokerPaperAccountSnapshots(adapter, {
    accounts,
    baselines: book.accountBaselines,
    now,
  });
  return applyBrokerPaperAccountSnapshots(
    book,
    snapshots,
    now + Math.max(0, Date.now() - collectionClock),
  );
}
