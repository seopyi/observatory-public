import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
import { submissionBlockers } from './broker-paper.mjs';
import { brokerExperimentSummary } from './broker-paper-experiment.mjs';
import { brokerPositionsSummary } from './broker-positions.mjs';
import { brokerOrderIdKey } from './broker-order-identity.mjs';

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const amount = (value) => (finite(value) ? value : null);
const round = (value, currency) => {
  if (!finite(value)) return null;
  const scale = currency === 'KRW' ? 1 : 100;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};
const code = (symbol) => String(symbol ?? '').replace(/\.(KS|KQ)$/, '');
const targets = [
  { accountId: 'paper-krw', currency: 'KRW', market: 'KR' },
  { accountId: 'paper-usd', currency: 'USD', market: 'US' },
];
const openStates = new Set([
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);

// This view reads the broker ledger only. Virtual strategy cash/fills never
// serve as a fallback for a missing broker balance or missing cost basis.
export function buildBrokerPortfolioAccount(
  book = {},
  instruments = [],
  now = Date.now(),
  intradayTrades = book.intraday?.trades ?? [],
) {
  const names = new Map(
    [...intradayTrades, ...instruments]
      .filter((item) => item.name && item.name !== item.symbol)
      .map((item) => [code(item.symbol), item.name]),
  );
  const positions = [];
  const orders = [];
  const symbols = [];
  const pendingOrders = [];
  const activity = [];
  const books = targets.map(({ accountId, currency }) => {
    const observation = book.observations?.[accountId];
    const baseline = book.accountBaselines?.[accountId];
    const reconciliation = book.reconciliation?.[accountId];
    const localOrders = (book.orders ?? []).filter(
      (item) => item.accountId === accountId,
    );
    const byClient = new Map(
      localOrders.map((item) => [item.clientOrderId, item]),
    );
    const byBroker = new Map(
      localOrders
        .filter((item) => item.brokerOrderId)
        .map((item) => [brokerOrderIdKey(item.brokerOrderId), item]),
    );
    const observedAt = observation?.observedAt ?? null;
    const cutoff = Date.parse(observedAt ?? '');
    const baselineAt = Date.parse(baseline?.establishedAt ?? '');
    const fresh =
      Number.isFinite(cutoff) && cutoff <= now && now - cutoff <= 120_000;
    const rows = new Map();
    const rowFor = (symbol) => {
      const key = code(symbol);
      if (!rows.has(key))
        rows.set(key, {
          symbol: key,
          name: names.get(key) ?? key,
          currency,
          realizedPnl: 0,
          unrealizedPnl: 0,
          totalPnl: null,
          realizedProfit: 0,
          realizedLoss: 0,
          fees: null,
          boughtQuantity: 0,
          soldQuantity: 0,
          heldQuantity: 0,
          lastTradeAt: null,
          coverage: 'complete',
          quantity: 0,
          cost: 0,
        });
      return rows.get(key);
    };
    const fills = [];
    const seen = new Set();
    const trackedSources = new Map();
    for (const fill of book.executions ?? []) {
      const order = byClient.get(fill.clientOrderId);
      if (!order || seen.has(fill.executionId)) continue;
      const at = Date.parse(fill.at ?? '');
      if (!Number.isFinite(at) || !Number.isFinite(cutoff) || at > cutoff)
        continue;
      seen.add(fill.executionId);
      const sourceId = fill.sourceExecutionId ?? fill.executionId;
      trackedSources.set(
        sourceId,
        (trackedSources.get(sourceId) ?? 0) + Number(fill.quantity),
      );
      fills.push({
        ...fill,
        order,
        symbol: code(order.symbol),
        source: 'ledger',
        timeBasis: 'observed',
      });
    }
    let observedCovered = true;
    for (const fill of observation?.executions ?? []) {
      const sourceId = fill.sourceExecutionId ?? fill.executionId;
      const tracked = trackedSources.get(sourceId) ?? 0;
      if (Math.abs(tracked - Number(fill.quantity)) <= 0.000001) continue;
      observedCovered = false;
      // Include untracked broker executions without inventing their side or
      // pretending that a rolling query is a complete historical ledger.
      if (tracked > 0) continue;
      const order = byBroker.get(brokerOrderIdKey(fill.brokerOrderId));
      fills.push({
        ...fill,
        executionId: `observed-${sourceId}`,
        order,
        symbol: code(fill.symbol ?? order?.symbol),
        source: 'observation',
        timeBasis: fill.timeBasis ?? 'observed',
      });
    }
    fills.sort(
      (a, b) =>
        Date.parse(a.at) - Date.parse(b.at) ||
        String(a.executionId).localeCompare(String(b.executionId)),
    );
    for (const fill of fills) {
      const row = rowFor(fill.symbol);
      if (fill.source !== 'ledger') row.coverage = 'incomplete';
      const side = fill.order?.side ?? fill.side ?? 'unknown';
      const quantity = Number(fill.quantity);
      const price = Number(fill.price);
      const at = Date.parse(fill.at ?? '');
      let realizedPnl = null;
      if (
        !(quantity > 0 && price > 0) ||
        !['buy', 'sell'].includes(side) ||
        !Number.isFinite(baselineAt) ||
        at < baselineAt
      ) {
        row.coverage = 'incomplete';
        row.realizedPnl = null;
      } else if (side === 'buy') {
        row.boughtQuantity += quantity;
        row.quantity += quantity;
        row.cost += quantity * price;
      } else {
        row.soldQuantity += quantity;
        if (quantity > row.quantity + 0.000001) {
          row.coverage = 'incomplete';
          row.realizedPnl = null;
        } else {
          const soldCost = (row.cost * quantity) / row.quantity;
          realizedPnl = round(quantity * price - soldCost, currency);
          row.quantity -= quantity;
          row.cost -= soldCost;
          if (row.realizedPnl !== null) {
            row.realizedPnl = round(row.realizedPnl + realizedPnl, currency);
            row.realizedProfit = round(
              row.realizedProfit + Math.max(0, realizedPnl),
              currency,
            );
            row.realizedLoss = round(
              row.realizedLoss + Math.min(0, realizedPnl),
              currency,
            );
          }
        }
      }
      row.lastTradeAt = fill.at ?? null;
      const rehearsal = fill.order?.strategyId === 'broker-paper-rehearsal';
      const origin = !fill.order
        ? 'external'
        : rehearsal
          ? 'rehearsal'
          : 'strategy';
      orders.push({
        id: `${accountId}-${fill.executionId}`,
        symbol: row.symbol,
        name: row.name,
        currency,
        side,
        quantity,
        price,
        fee: null,
        realizedPnl,
        reason: rehearsal
          ? '한투 모의 API 연결·주문 검증용 거래'
          : fill.order
            ? `전략 ${fill.order.strategyId ?? '미상'} · ${fill.order.leg === 'exit' ? '청산' : '주문'} 체결`
            : '한투 계좌에서 조회된 체결 · 전략 연결 확인 필요',
        filledAt: fill.at,
        origin,
        timeBasis: fill.timeBasis,
        orderAt: fill.orderAt ?? null,
        pnlBasis: 'before-costs',
      });
    }
    for (const trade of intradayTrades.filter((t) => t.currency === currency)) {
      const linked = localOrders.filter((o) => o.sourceTradeId === trade.id);
      if (!linked.length) continue;
      const ids = new Set(linked.map((o) => o.clientOrderId));
      const actual = fills.filter(
        (f) => f.source === 'ledger' && ids.has(f.order?.clientOrderId),
      );
      const leg = (side) => {
        const matches = actual.filter((f) => f.order.side === side);
        const valid = matches.every(
          (f) =>
            finite(f.quantity) &&
            f.quantity > 0 &&
            finite(f.price) &&
            f.price > 0,
        );
        const quantity = valid
          ? matches.reduce((sum, f) => sum + f.quantity, 0)
          : 0;
        return {
          quantity,
          price: quantity
            ? matches.reduce((sum, f) => sum + f.quantity * f.price, 0) /
              quantity
            : null,
          observedAt: matches.at(-1)?.at ?? null,
          valid,
        };
      };
      const entry = leg('buy'),
        exit = leg('sell');
      const closed =
        trade.status === 'closed' &&
        entry.valid &&
        exit.valid &&
        entry.quantity > 0 &&
        Math.abs(entry.quantity - exit.quantity) <= 0.000001;
      const status = linked.some((o) => o.state === 'unknown')
        ? 'unknown'
        : closed
          ? 'closed'
          : entry.quantity > 0
            ? 'open'
            : linked.some((o) => o.state === 'rejected')
              ? 'rejected'
              : linked.some((o) => openStates.has(o.state))
                ? 'pending'
                : 'unfilled';
      activity.push({
        id: trade.id,
        symbol: code(trade.symbol),
        name: trade.name ?? names.get(code(trade.symbol)) ?? code(trade.symbol),
        currency,
        sessionDate: trade.sessionDate ?? null,
        strategyId: trade.strategyId ?? 'legacy-unclassified',
        policyVersion: trade.policyVersion ?? 'legacy-unclassified',
        configurationKey: trade.configurationKey ?? 'legacy-unclassified',
        status,
        boughtQuantity: entry.quantity,
        soldQuantity: exit.quantity,
        entryPrice: entry.price,
        exitPrice: exit.price,
        entryObservedAt: entry.observedAt,
        exitObservedAt: exit.observedAt,
        grossRealizedPnl: closed
          ? round((exit.price - entry.price) * exit.quantity, currency)
          : null,
        exitReason: closed ? (trade.outcome?.exitKind ?? null) : null,
        submittedOrders: linked.length,
        fills: actual.length,
      });
    }
    for (const position of observation?.positions ?? []) {
      const row = rowFor(position.symbol);
      const quantity = Number(position.quantity);
      const averagePrice =
        finite(position.averagePrice) && position.averagePrice > 0
          ? position.averagePrice
          : null;
      const marketValue = amount(position.marketValue);
      const cost = averagePrice === null ? null : averagePrice * quantity;
      const pnl =
        cost === null || marketValue === null
          ? null
          : round(marketValue - cost, currency);
      row.heldQuantity += quantity;
      row.unrealizedPnl =
        pnl === null || row.unrealizedPnl === null
          ? null
          : round(row.unrealizedPnl + pnl, currency);
      if (
        Math.abs(row.quantity - quantity) > 0.000001 ||
        cost === null ||
        Math.abs(row.cost - cost) > (currency === 'KRW' ? 1 : 0.011)
      )
        row.coverage = 'incomplete';
      const firstBuy = orders.find(
        (item) =>
          item.currency === currency &&
          item.symbol === row.symbol &&
          item.side === 'buy',
      );
      positions.push({
        id: `${accountId}-${row.symbol}`,
        symbol: row.symbol,
        name: row.name,
        currency,
        quantity,
        entryPrice: averagePrice,
        lastPrice: amount(position.currentPrice),
        marketValue,
        pnl,
        openedAt: firstBuy?.filledAt ?? null,
        markedAt: observedAt,
        markStale: !fresh,
        quoteState: fresh ? 'broker' : 'stale',
        pnlBasis: 'before-costs',
      });
    }
    for (const row of rows.values()) {
      if (Math.abs(row.quantity - row.heldQuantity) > 0.000001)
        row.coverage = 'incomplete';
      if (row.coverage !== 'complete') row.realizedPnl = null;
      row.totalPnl =
        row.realizedPnl === null || row.unrealizedPnl === null
          ? null
          : round(row.realizedPnl + row.unrealizedPnl, currency);
      const { quantity: _quantity, cost: _cost, ...result } = row;
      symbols.push(result);
    }
    const local = symbols.filter((item) => item.currency === currency);
    const cleanBaseline =
      Number.isFinite(baselineAt) &&
      finite(baseline?.cash) &&
      (baseline.positions ?? []).length === 0;
    const ledgerCovered = localOrders.every((order) => {
      const expected = finite(order.filledQuantity)
        ? order.filledQuantity
        : order.state === 'filled'
          ? Number(order.quantity)
          : 0;
      const recorded = fills
        .filter(
          (fill) =>
            fill.source === 'ledger' &&
            fill.order?.clientOrderId === order.clientOrderId,
        )
        .reduce((sum, fill) => sum + Number(fill.quantity), 0);
      return finite(expected) && Math.abs(expected - recorded) <= 0.000001;
    });
    const historyComplete = Boolean(
      observation &&
      cleanBaseline &&
      observedCovered &&
      ledgerCovered &&
      local.every((row) => row.coverage === 'complete'),
    );
    const reconciled = reconciliation?.status === 'matched';
    const equity =
      observation?.valuationComplete === true
        ? amount(observation.equity)
        : null;
    const cash = amount(observation?.cash);
    const pnl =
      historyComplete && reconciled && equity !== null
        ? round(equity - baseline.cash, currency)
        : null;
    const realizedPnl = historyComplete
      ? round(
          local.reduce((sum, row) => sum + row.realizedPnl, 0),
          currency,
        )
      : null;
    const unrealizedPnl =
      local.every((row) => row.unrealizedPnl !== null) &&
      observation?.valuationComplete === true
        ? round(
            local.reduce((sum, row) => sum + row.unrealizedPnl, 0),
            currency,
          )
        : null;
    const fees =
      pnl === null || realizedPnl === null || unrealizedPnl === null
        ? null
        : round(realizedPnl + unrealizedPnl - pnl, currency);
    for (const item of observation?.openOrders ?? []) {
      const order = byBroker.get(brokerOrderIdKey(item.brokerOrderId));
      pendingOrders.push({
        id: `${accountId}-${item.brokerOrderId}`,
        symbol: code(item.symbol),
        currency,
        side: order?.side ?? item.side ?? 'unknown',
        quantity: item.remainingQuantity,
        reason:
          order?.state === 'unknown'
            ? '접수 상태 확인 필요'
            : '한투 미체결 주문',
        createdAt: order?.createdAt ?? observedAt,
      });
    }
    return {
      currency,
      cash,
      cashBasis: observation?.cashBasis ?? 'broker-cash',
      buyingPower: amount(observation?.buyingPower),
      equity,
      initialCash: cleanBaseline ? baseline.cash : null,
      pnl,
      realizedPnl,
      unrealizedPnl,
      fees: fees !== null && fees >= 0 ? fees : null,
      blocked: !brokerReconciliationAllowsTrading(book, accountId),
      executionReady:
        book.readiness &&
        book.killSwitches &&
        submissionBlockers(book, {
          accountId,
          strategyId: (currency === 'USD' ? book.usExperiment : book.experiment)
            ?.strategyId,
        }).length === 0,
      cashReview: reconciliation?.cashReview ?? null,
      budgetPnl:
        reconciliation?.status === 'operational' &&
        historyComplete &&
        equity !== null
          ? round(equity - baseline.cash, currency)
          : null,
      historyComplete,
      realizedProfit: historyComplete
        ? round(
            local.reduce((sum, row) => sum + row.realizedProfit, 0),
            currency,
          )
        : null,
      realizedLoss: historyComplete
        ? round(
            local.reduce((sum, row) => sum + row.realizedLoss, 0),
            currency,
          )
        : null,
      pnlBasis: 'before-costs',
      totalPnlBasis: 'baseline-equity',
      available: Boolean(observation),
      observedAt,
      baselineAt: baseline?.establishedAt ?? null,
      reconciliationStatus: reconciliation?.status ?? 'not_checked',
      unknownOrders: localOrders.filter(
        (item) => item.state === 'unknown' && openStates.has(item.state),
      ).length,
    };
  });
  return {
    id: 'kis-paper',
    name: '한투 모의계좌',
    source: 'kis-paper',
    positionStrategies: brokerPositionsSummary(book),
    experiment: brokerExperimentSummary(book, now),
    experiments: {
      KRW: brokerExperimentSummary(book, now),
      USD: brokerExperimentSummary(book, now, 'USD'),
    },
    featured: true,
    status: book.readiness?.brokerConnected ? 'connected' : 'disconnected',
    executionStatus:
      book.readiness?.paperSubmissionEnabled !== true
        ? 'disabled'
        : book.readiness?.accountReadReady !== true ||
            (book.killSwitches?.system &&
              !book.killSwitches.system.releasedAt) ||
            [
              ...Object.values(book.killSwitches?.accounts ?? {}),
              ...Object.values(book.killSwitches?.strategies ?? {}),
            ].some((item) => item && !item.releasedAt)
          ? 'blocked'
          : 'ready',
    orderCount: orders.length,
    historyComplete: books.every((item) => item.historyComplete),
    books,
    positions,
    pendingOrders,
    orders: orders.reverse(),
    intradayTrades: activity.sort(
      (a, b) =>
        Date.parse(
          b.exitObservedAt ?? b.entryObservedAt ?? b.sessionDate ?? '',
        ) -
        Date.parse(
          a.exitObservedAt ?? a.entryObservedAt ?? a.sessionDate ?? '',
        ),
    ),
    symbols,
  };
}
