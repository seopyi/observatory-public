import { buildBrokerPortfolioAccount } from './broker-portfolio-view.mjs';

const round = (value, currency) => {
  const scale = currency === 'KRW' ? 1 : 100;
  return Math.round((value + Number.EPSILON) * scale) / scale;
};
const sequence = (order) => Number(order.id.match(/-order-(\d+)$/)?.[1] ?? 0);
const byTime = (a, b) =>
  Date.parse(a.filledAt) - Date.parse(b.filledAt) || sequence(a) - sequence(b);

function summarizeAccount(account, fills) {
  const symbols = new Map();
  const rowFor = (item) => {
    const key = `${item.currency}:${item.symbol}`;
    if (!symbols.has(key))
      symbols.set(key, {
        symbol: item.symbol,
        name: item.name,
        currency: item.currency,
        realizedPnl: 0,
        unrealizedPnl: 0,
        totalPnl: 0,
        realizedProfit: 0,
        realizedLoss: 0,
        fees: 0,
        boughtQuantity: 0,
        soldQuantity: 0,
        heldQuantity: 0,
        lastTradeAt: null,
        coverage: 'complete',
        lots: [],
      });
    return symbols.get(key);
  };
  const orders = [...fills].sort(byTime).map((fill) => {
    const row = rowFor(fill);
    const valid =
      ['buy', 'sell'].includes(fill.side) &&
      Number.isFinite(fill.quantity) &&
      fill.quantity > 0 &&
      Number.isFinite(fill.price) &&
      fill.price > 0 &&
      Number.isFinite(fill.fee) &&
      fill.fee >= 0;
    if (!valid) {
      row.coverage = 'incomplete';
      row.realizedPnl = null;
      return { ...fill, realizedPnl: null };
    }
    row.fees = round(row.fees + fill.fee, row.currency);
    row.lastTradeAt = fill.filledAt;
    const value = round(fill.price * fill.quantity, fill.currency);
    if (fill.side === 'buy') {
      row.boughtQuantity += fill.quantity;
      row.lots.push({
        quantity: fill.quantity,
        cost: round(value + fill.fee, fill.currency),
      });
      return { ...fill, realizedPnl: null };
    }
    row.soldQuantity += fill.quantity;
    let remaining = fill.quantity;
    let cost = 0;
    while (remaining > 0.0000001 && row.lots.length) {
      const lot = row.lots[0];
      const quantity = Math.min(lot.quantity, remaining);
      const soldCost = round(
        (lot.cost * quantity) / lot.quantity,
        row.currency,
      );
      cost += soldCost;
      lot.cost = round(lot.cost - soldCost, row.currency);
      lot.quantity = Number((lot.quantity - quantity).toFixed(6));
      remaining = Number((remaining - quantity).toFixed(6));
      if (lot.quantity <= 0.0000001) row.lots.shift();
    }
    const realizedPnl =
      remaining > 0.0000001
        ? null
        : round(value - fill.fee - cost, row.currency);
    if (realizedPnl === null) {
      row.coverage = 'incomplete';
      row.realizedPnl = null;
    } else if (row.realizedPnl !== null) {
      row.realizedPnl = round(row.realizedPnl + realizedPnl, row.currency);
      if (realizedPnl > 0)
        row.realizedProfit = round(
          row.realizedProfit + realizedPnl,
          row.currency,
        );
      if (realizedPnl < 0)
        row.realizedLoss = round(row.realizedLoss + realizedPnl, row.currency);
    }
    return { ...fill, realizedPnl };
  });
  for (const position of account.positions) {
    const row = rowFor(position);
    row.heldQuantity += position.quantity;
    row.unrealizedPnl = round(row.unrealizedPnl + position.pnl, row.currency);
  }
  const rows = [...symbols.values()].map(({ lots, ...row }) => {
    const expectedQuantity = lots.reduce((sum, lot) => sum + lot.quantity, 0);
    if (Math.abs(expectedQuantity - row.heldQuantity) > 0.000001)
      row.coverage = 'incomplete';
    row.totalPnl =
      row.realizedPnl === null || row.coverage !== 'complete'
        ? null
        : round(row.realizedPnl + row.unrealizedPnl, row.currency);
    return row;
  });
  const historyComplete =
    fills.length === account.orderCount &&
    rows.every((row) => row.coverage === 'complete');
  const books = account.books.map((book) => {
    const local = rows.filter((row) => row.currency === book.currency);
    const realized = round(
      local.reduce((sum, row) => sum + (row.realizedPnl ?? 0), 0),
      book.currency,
    );
    const tolerance = book.currency === 'KRW' ? 1 : 0.011;
    const reconciled =
      historyComplete && Math.abs(realized - book.realizedPnl) <= tolerance;
    return {
      ...book,
      // The account rounds the combined valuation once; individual positions
      // round separately. Preserve the account identity even at cent boundaries.
      unrealizedPnl: round(book.pnl - book.realizedPnl, book.currency),
      historyComplete: reconciled,
      realizedProfit: reconciled
        ? round(
            local.reduce((sum, row) => sum + row.realizedProfit, 0),
            book.currency,
          )
        : null,
      realizedLoss: reconciled
        ? round(
            local.reduce((sum, row) => sum + row.realizedLoss, 0),
            book.currency,
          )
        : null,
    };
  });
  return {
    ...account,
    books,
    historyComplete: books.every((book) => book.historyComplete),
    orders: orders.reverse(),
    symbols: rows,
  };
}

export function buildPortfolioTradingView(
  view,
  storedFills = [],
  brokerBook,
  intradayTrades,
) {
  const accounts = [
    {
      id: 'main',
      name: '주 모의계좌',
      featured: false,
      status: view.status,
      orderCount: view.orderCount,
      positions: view.positions,
      pendingOrders: view.pendingOrders ?? [],
      books: view.accounts,
      recent: view.orders,
    },
    ...(view.strategyComparisons ?? []).map((item) => ({
      id: item.id,
      name: item.id === 'toss-rehearsal' ? '소액·소수점 모의계좌' : item.name,
      featured: item.featured,
      status: item.status,
      orderCount: item.orderCount,
      positions: item.positionsDetail ?? [],
      pendingOrders: item.pendingOrders ?? [],
      books: item.accounts,
      recent: item.lastOrders ?? [],
    })),
  ];
  const cutoff = Date.parse(view.marketData?.checkedAt ?? view.updatedAt);
  const instrumentStates = new Map(
    (view.instruments ?? []).map((item) => [item.symbol, item.state]),
  );
  return {
    mode: 'market-paper',
    updatedAt: view.updatedAt,
    marketData: view.marketData,
    intradayExperiment: view.intradayExperiment ?? null,
    realOrders: false,
    brokerOrdersEnabled:
      view.brokerPaperSafety?.readiness.paperSubmissionEnabled === true,
    accounts: accounts
      .map(({ recent, ...account }) => {
        const prefix =
          account.id === 'main' ? view.id : `${view.id}-compare-${account.id}`;
        const merged = new Map(
          [...recent, ...storedFills]
            .filter(
              (fill) =>
                fill.id.startsWith(`${prefix}-order-`) &&
                Number.isFinite(Date.parse(fill.filledAt)) &&
                (!Number.isFinite(cutoff) ||
                  Date.parse(fill.filledAt) <= cutoff),
            )
            .map((fill) => [
              fill.id,
              {
                id: fill.id,
                symbol: fill.symbol,
                name: fill.name,
                currency: fill.currency,
                side: fill.side,
                quantity: fill.quantity,
                price: fill.price,
                fee: fill.fee,
                reason: fill.reason,
                filledAt: fill.filledAt,
              },
            ]),
        );
        return summarizeAccount(
          {
            ...account,
            source: 'virtual',
            positions: account.positions.map((position) => ({
              ...position,
              marketValue: round(
                position.lastPrice * position.quantity,
                position.currency,
              ),
              quoteState: instrumentStates.get(position.symbol) ?? 'unknown',
            })),
          },
          [...merged.values()],
        );
      })
      .concat(
        brokerBook
          ? [
              buildBrokerPortfolioAccount(
                brokerBook,
                view.instruments,
                Date.now(),
                intradayTrades,
              ),
            ]
          : [],
      ),
  };
}

export function createPortfolioTradingReader(pool, readMarket) {
  let fillKey;
  let storedFills = [];
  let previous;
  let cached;
  let pending;
  return function read() {
    if (pending) return pending;
    pending = (async () => {
      const view = await readMarket();
      if (previous === view) return cached;
      const key = JSON.stringify([
        view.orderCount,
        ...(view.strategyComparisons ?? []).map((item) => [
          item.id,
          item.orderCount,
        ]),
      ]);
      if (key !== fillKey) {
        const result = await pool.query(
          `SELECT jsonb_build_object(
          'id', id, 'symbol', payload->'symbol', 'name', payload->'name',
          'currency', payload->'currency', 'side', payload->'side',
          'quantity', payload->'quantity', 'price', payload->'price',
          'fee', payload->'fee', 'reason', payload->'reason',
          'filledAt', payload->'filledAt') AS fill
          FROM paper_trading_orders WHERE session_id=$1`,
          [view.id],
        );
        storedFills = result.rows.map((row) => row.fill);
        fillKey = key;
      }
      const broker = await pool.query(
        `SELECT jsonb_build_object(
          'environment',COALESCE(broker_payload,payload->'brokerPaper')->'environment',
          'liveExecution',COALESCE(broker_payload,payload->'brokerPaper')->'liveExecution',
          'observations',COALESCE(broker_payload,payload->'brokerPaper')->'observations',
          'accountBaselines',COALESCE(broker_payload,payload->'brokerPaper')->'accountBaselines',
          'orders',COALESCE(broker_payload,payload->'brokerPaper')->'orders',
          'executions',COALESCE(broker_payload,payload->'brokerPaper')->'executions',
          'reconciliation',COALESCE(broker_payload,payload->'brokerPaper')->'reconciliation',
          'paperBudgetReviews',COALESCE(broker_payload,payload->'brokerPaper')->'paperBudgetReviews',
          'readiness',COALESCE(broker_payload,payload->'brokerPaper')->'readiness',
          'experiment',COALESCE(broker_payload,payload->'brokerPaper')->'experiment',
          'usExperiment',COALESCE(broker_payload,payload->'brokerPaper')->'usExperiment',
          'positionStrategies',COALESCE(broker_payload,payload->'brokerPaper')->'positionStrategies',
          'lastRun',COALESCE(broker_payload,payload->'brokerPaper')->'lastRun',
          'killSwitches',COALESCE(broker_payload,payload->'brokerPaper')->'killSwitches') AS broker
          FROM paper_trading_sessions WHERE id=$1`,
        [view.id],
      );
      const history = await pool.query(`SELECT jsonb_build_object(
        'id',id,'name',payload->'name','symbol',payload->'symbol',
        'currency',currency,'sessionDate',session_date::text,
        'strategyId',strategy_id,'policyVersion',policy_version,
        'configurationKey',configuration_key,'status',payload->'status',
        'outcome',payload->'outcome') AS trade
        FROM intraday_broker_trades`);
      cached = buildPortfolioTradingView(
        view,
        storedFills,
        broker.rows[0]?.broker,
        history.rows.map((row) => row.trade),
      );
      previous = view;
      return cached;
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
}
