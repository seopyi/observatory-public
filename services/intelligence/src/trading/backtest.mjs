import {
  marketFeatures,
  classifyRegime,
  withCrossSectionRanks,
} from './features.mjs';
import { BENCHMARKS } from './market-data.mjs';
import { krxPriceLimits } from './price-limits.mjs';
import {
  createMarketState,
  upgradeEvidenceState,
  updateMarketState,
  marketCommand,
  MARKET_CONFIG,
  OBSERVATION_CONFIG,
  SWING_CONFIG,
  validateMarketConfig,
} from './market-engine.mjs';
import { reconstructKrxUniverse } from './krx-universe.mjs';
import { reconstructUniverse } from './backtest-universe.mjs';
import { readSymbolRegistry, readSessionDates } from './history-store.mjs';
import {
  OBSERVATION_STRATEGY,
  OBSERVATION_POLICY,
  SWING_STRATEGY,
  SWING_POLICY,
} from './strategies.mjs';

/**
 * Replay past sessions through the live engine.
 *
 * Nothing here reimplements a trading rule. The same `updateMarketState` that
 * runs the paper account consumes frames built from stored bars, so a change to
 * entry, sizing or exit logic lands in both at once. What this module owns is
 * only the shape of a session:
 *
 *   decision -> that session's CLOSE, with indicators from bars strictly before
 *               it, so nothing is decided on a price it could not have seen
 *   fill     -> the NEXT session's OPEN
 *
 * Both are real stored prices. The overnight gap between them is borne by the
 * backtest, which is the honest direction: a daily system cannot decide and
 * fill on the same print.
 *
 * The wall clock is synthetic and compressed, but it advances one calendar day
 * per session so holding-period rules stay true. Only timestamps are invented;
 * every price is a stored bar.
 */

const LOOKBACK_DAYS = 520;
const MINIMUM_BARS = 65;
const iso = (ms) => new Date(ms).toISOString();

const BACKTEST_ONLY_CONFIG = Object.freeze({
  structureExit: { min: 0, max: 1, integer: true },
  swingMinSignals: { min: 1, max: 5, integer: true },
  krwFeeBps: { min: 0, max: 100 },
  usdFeeBps: { min: 0, max: 100 },
  sellTaxBps: { min: 0, max: 100 },
  swingTrendOnly: { min: 0, max: 1, integer: true },
  swingIndexSma200: { min: 0, max: 1, integer: true },
});

/**
 * Backtests accept the live market settings plus a small, explicit set of
 * research-only switches. Validate both groups before a replay starts: a
 * negative cost otherwise becomes a fill subsidy and can manufacture an edge.
 */
export function validateBacktestConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('백테스트 설정이 올바르지 않습니다.');
  const marketKeys = new Set(Object.keys(MARKET_CONFIG));
  const extraKeys = new Set(Object.keys(BACKTEST_ONLY_CONFIG));
  const unknown = Object.keys(input).find(
    (key) => !marketKeys.has(key) && !extraKeys.has(key),
  );
  if (unknown)
    throw new Error(`${unknown}: 지원하지 않는 백테스트 설정입니다.`);
  validateMarketConfig(
    Object.fromEntries(
      Object.keys(MARKET_CONFIG).map((key) => [key, input[key]]),
    ),
  );
  for (const [key, rule] of Object.entries(BACKTEST_ONLY_CONFIG)) {
    if (!(key in input)) continue;
    const value = input[key];
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < rule.min ||
      value > rule.max
    )
      throw new Error(
        `${key}: ${rule.min}~${rule.max} 범위의 숫자가 필요합니다.`,
      );
    if (rule.integer && !Number.isInteger(value))
      throw new Error(`${key}: 정수가 필요합니다.`);
  }
  return { ...input };
}

// Real dates, not a compressed clock: an order filled on the next session is
// stamped with that session's own date, so holding periods, monthly returns and
// yearly buckets all land where they happened.
const openClock = (sessionDate) => Date.parse(`${sessionDate}T01:00:00.000Z`);
const closeClock = (sessionDate) => Date.parse(`${sessionDate}T07:00:00.000Z`);

const adjustmentFactor = (bar) =>
  Number.isFinite(bar?.adjustedClose) &&
  Number.isFinite(bar?.close) &&
  bar.close > 0
    ? bar.adjustedClose / bar.close
    : 1;

/**
 * Express old bars in the raw-price units of the quote being replayed. Yahoo's
 * adjusted close is revised for corporate actions that occur after the replay
 * date; dividing by the quote date's factor makes those future adjustments
 * cancel instead of leaking into an earlier decision.
 */
function normalizeHistory(bars, quoteFactor) {
  const target = quoteFactor > 0 ? quoteFactor : 1;
  return bars.map((bar) => {
    const ratio = adjustmentFactor(bar) / target;
    const scale = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
    const normalize = (value) =>
      Number.isFinite(value) ? value * scale : value;
    return {
      ...bar,
      open: normalize(bar.open),
      high: normalize(bar.high),
      low: normalize(bar.low),
      close: normalize(bar.close),
      adjustedClose: normalize(bar.close),
      // Split-adjust volume into the quote date's share units. Raw historical
      // trading value remains attached separately for the liquidity filter.
      volume:
        Number.isFinite(bar.volume) && scale > 0
          ? bar.volume / scale
          : bar.volume,
    };
  });
}

function instrumentAt(
  meta,
  bars,
  price,
  sessionDate,
  at,
  {
    historyBefore = sessionDate,
    quoteFactor = 1,
    expectedFillSessionDate = sessionDate,
  } = {},
) {
  // Indicators come from bars strictly before this session: the live engine
  // never sees a forming bar, and neither may the replay.
  const prior = bars.filter((bar) => bar.date < historyBefore);
  const history = normalizeHistory(prior, quoteFactor);
  if (history.length < MINIMUM_BARS) return null;
  // KRX sets the band from the prior session's raw close. A split between that
  // close and this price lands outside the band and voids it, like live data.
  const priceLimits =
    meta.currency === 'KRW' && !meta.isIndex
      ? krxPriceLimits(prior.at(-1)?.close, price)
      : null;
  const features = marketFeatures(history, price);
  if (!features) return null;
  const last = history.at(-1);
  const window = history.slice(-21, -1);
  const volumeAverage = window.length
    ? window.reduce((sum, bar) => sum + (bar.volume ?? 0), 0) / window.length
    : 0;
  const clock = Date.parse(at);
  return {
    symbol: meta.symbol,
    name: meta.name ?? meta.symbol,
    currency: meta.currency,
    market: meta.market ?? (meta.currency === 'KRW' ? '한국' : '미국'),
    sector: meta.sector ?? '업종 미확인',
    benchmark: meta.benchmark,
    isIndex: Boolean(meta.isIndex),
    price,
    synthetic: false,
    state: 'ready',
    tradable: true,
    provider: '저장된 확정 일봉 재생',
    sourceUrl: null,
    at,
    receivedAt: at,
    maxAgeSeconds: meta.currency === 'KRW' ? 1800 : 180,
    sessionStart: iso(clock - 60_000),
    sessionEnd: iso(clock + 6 * 3_600_000),
    sessionDate,
    expectedFillSessionDate,
    priceLimits,
    // A daily bar carries no order book. Cap an order at 1% of the volume that
    // actually traded, so the replay cannot fill size the day never offered.
    availableQuantity: Math.max(1, Math.floor((last.volume ?? 0) / 100)),
    splits: [],
    bars: history,
    indicators: {
      asOf: last.date,
      sma20: features.sma20,
      sma60: features.sma60,
      volumeRatio: volumeAverage > 0 ? (last.volume ?? 0) / volumeAverage : 0,
      lastClose: last.close,
      priceAboveSmaPct: (price / features.sma20 - 1) * 100,
    },
    features,
  };
}

/**
 * Two frames per session, both built from that session's own bars: the open
 * fills orders decided earlier, the close decides. A symbol appears only on the
 * dates it actually traded, so a market closed for a holiday simply has no
 * instruments that day and its pending orders wait for their own next session.
 */
export function buildSessionFrames({
  sessionDate,
  registry,
  barsBySymbol,
  benchmarkMeta = new Map(),
}) {
  const build = ({ priceOf, clock, fillsNextSession }) => {
    const at = iso(clock);
    const instruments = [];
    const benchmarks = [];
    for (const [symbol, bars] of barsBySymbol) {
      const quoteBar = bars.find((bar) => bar.date === sessionDate);
      const price = priceOf(quoteBar);
      if (!Number.isFinite(price) || price <= 0) continue;
      const meta = benchmarkMeta.get(symbol) ?? registry.get(symbol) ?? null;
      if (!meta) continue;
      // Each symbol's own next traded date. A merged calendar would send a US
      // order to a Korean-only session, where it would be cancelled unfilled.
      const nextOwnDate =
        bars.find((bar) => bar.date > sessionDate)?.date ?? sessionDate;
      const built = instrumentAt(
        { ...meta, symbol },
        bars,
        price,
        sessionDate,
        at,
        {
          historyBefore: sessionDate,
          quoteFactor: adjustmentFactor(quoteBar),
          expectedFillSessionDate: fillsNextSession ? nextOwnDate : sessionDate,
        },
      );
      if (!built) continue;
      if (built.isIndex)
        benchmarks.push({ ...built, regime: classifyRegime(built, clock) });
      else instruments.push(built);
    }
    return {
      collectedAt: at,
      instruments,
      benchmarks,
      // The open is where yesterday's decisions fill; deciding again there would
      // queue orders the same session's close cancels as expired, holding
      // position slots against the decisions that can actually fill.
      entriesAllowed: fillsNextSession,
    };
  };
  return [
    {
      now: openClock(sessionDate),
      frame: build({
        priceOf: (bar) => bar?.open ?? bar?.close ?? NaN,
        clock: openClock(sessionDate),
        fillsNextSession: false,
      }),
    },
    {
      now: closeClock(sessionDate),
      frame: build({
        priceOf: (bar) => bar?.close ?? NaN,
        clock: closeClock(sessionDate),
        fillsNextSession: true,
      }),
    },
  ];
}

/**
 * Every symbol the replay must quote this session. Holdings and open orders
 * stay on the list whether or not they are still candidates: a pending order
 * with no quote cannot fill and would sit unfilled until its session passes,
 * and an unquoted holding cannot be valued or exited. The live engine watches
 * both for the same reason.
 */
export function trackedSymbols(candidates, state, benchmarks = BENCHMARKS) {
  return [
    ...new Set([
      ...candidates.map((row) => row.symbol),
      ...(state.positions ?? []).map((position) => position.symbol),
      ...(state.pending ?? []).map((order) => order.symbol),
      ...benchmarks.map((benchmark) => benchmark.symbol),
    ]),
  ];
}

/** Bars for a set of symbols, keyed by symbol, ascending, bounded by date. */
/**
 * Where a replay reads its prices from.
 *
 * `provider` is the quote provider's adjusted series, which has no delisted
 * companies in it at all. `krx` is the exchange's own board, which does, with
 * the restatement computed once per symbol and stored - see krx-adjust.mjs for
 * why that cannot be done per window. The exchange has no US listings, so a krx
 * replay is Korea only, and the caller is told that rather than left to notice.
 */
export const BAR_SOURCES = Object.freeze({
  provider: {
    table: 'market_daily_bars',
    close: 'adjusted_close',
    where: '',
    markets: ['KRW', 'USD'],
    survivorshipFree: false,
  },
  krx: {
    table: 'krx_daily_bars',
    close: 'adjusted_close',
    // Only common shares, and only rows whose restatement has been computed.
    where: `AND kind = 'common' AND adjusted_close IS NOT NULL`,
    markets: ['KRW'],
    survivorshipFree: true,
  },
});

export async function loadBars(
  pool,
  symbols,
  { upTo, lookbackDays = LOOKBACK_DAYS, source = 'provider' },
) {
  if (!symbols.length) return new Map();
  const spec = BAR_SOURCES[source];
  if (!spec) throw new Error(`알 수 없는 일봉 자료원: ${source}`);
  const rows = (
    await pool.query(
      // Every source returns the SAME shape: prices as traded, plus the single
      // adjusted close. marketFeatures derives its own factor from those two and
      // applies it to the high and the low, so handing it pre-adjusted highs
      // would apply the factor twice and quietly shrink every range and ATR.
      `SELECT symbol, session_date::text AS date, open, high, low, close,
              ${spec.close} AS adjusted_close, volume, trading_value
       FROM ${spec.table}
       WHERE symbol = ANY($1)
         AND session_date <= $2
         AND session_date >= $2::date - $3::int
         ${spec.where}
       ORDER BY symbol, session_date ASC`,
      [symbols, upTo, lookbackDays],
    )
  ).rows;
  const bySymbol = new Map();
  for (const row of rows) {
    const bar = {
      date: row.date,
      at: `${row.date}T00:00:00.000Z`,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      adjustedClose: row.adjusted_close,
      volume: row.volume,
      tradingValue: row.trading_value,
    };
    const list = bySymbol.get(row.symbol);
    if (list) list.push(bar);
    else bySymbol.set(row.symbol, [bar]);
  }
  return bySymbol;
}

const benchmarkRegistry = new Map(
  BENCHMARKS.map((index) => [
    index.symbol,
    { ...index, sector: '지수', isIndex: true },
  ]),
);

/**
 * Replay [from, to]. Returns the ledger plus the caveats that apply to every
 * number in it. Reporting the equity curve without the caveats reports fiction.
 */
export async function runBacktest(
  pool,
  {
    from,
    to,
    config = null,
    strategy,
    source = 'provider',
    onSession = () => {},
  } = {},
) {
  const spec = BAR_SOURCES[source];
  if (!spec) throw new Error(`알 수 없는 일봉 자료원: ${source}`);
  const sessions = await readSessionDates(pool, { from, to, source });
  if (sessions.length < 2)
    throw new Error('재생할 수 있는 확정 일봉 날짜가 2일 미만입니다.');
  const opened = openClock(sessions[0]) - 60_000;
  let state = marketCommand(
    upgradeEvidenceState(createMarketState(opened), opened),
    { action: 'start' },
    opened,
  );
  const preset =
    strategy === OBSERVATION_STRATEGY
      ? OBSERVATION_CONFIG
      : strategy === SWING_STRATEGY
        ? SWING_CONFIG
        : MARKET_CONFIG;
  // C5 is C1's names with a different size. The rule lives in planRisk behind
  // this flag, and nothing else switches it on - without this line the two
  // candidates run identically and the comparison measures nothing. The design
  // period caught exactly that: both returned 255 fills and -1.99%.
  const candidatePreset =
    strategy === 'c5-vol-scaled' ? { volatilityScaled: 1 } : {};
  state.config = { ...preset, ...candidatePreset, ...config };
  state.retainFullLedger = true;
  if (strategy) {
    state.strategySelection = strategy;
    if ([OBSERVATION_STRATEGY, SWING_STRATEGY].includes(strategy)) {
      state.comparison = true;
      if (strategy === OBSERVATION_STRATEGY) {
        state.portfolioId = 'short-term';
        state.horizon = 'intraday';
        state.observationPolicy = { ...OBSERVATION_POLICY };
      } else {
        state.portfolioId = 'long-term';
        state.horizon = 'swing';
        state.swingPolicy = { ...SWING_POLICY };
      }
    }
  }
  // Comparison ledgers multiply the work and answer a different question.
  state.comparisons = {};
  const limitations = new Set([
    // Stated per source: claiming survivorship bias on a source that has none,
    // or denying it on one that does, both mislead the reader of the result.
    spec.survivorshipFree
      ? '지수는 기존 공급자 자료를 사용합니다. 종목은 거래소 자료이며 상장폐지 종목을 포함합니다.'
      : '상장폐지 종목은 일봉이 없어 후보에서 빠집니다. 생존편향으로 결과가 실제보다 좋게 나옵니다.',
    '결정은 당일 종가, 체결은 다음 거래일 시가로 재생합니다. 장중 호가·체결 흐름은 재현하지 않습니다.',
    '일봉에는 호가 잔량이 없어 당일 거래량의 1%를 체결 상한으로 둡니다.',
    '업종은 현재 등록된 값이며 과거 재분류는 반영되지 않습니다.',
  ]);
  // A ranking by trading value is only meaningful against the whole listing.
  // While the backfill is incomplete the replay ranks a fraction of the market,
  // which is a different experiment than the live engine runs.
  const coverage = (
    await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM market_history_backfill
          WHERE state IN ('pending', 'done', 'failed')) AS expected,
         (SELECT COUNT(DISTINCT symbol)::int FROM market_daily_bars) AS stored`,
    )
  ).rows[0];
  const covered = coverage.expected ? coverage.stored / coverage.expected : 1;
  if (covered < 0.95)
    limitations.add(
      `일봉을 보유한 종목이 매매 대상 ${coverage.expected.toLocaleString()}개 중 ${coverage.stored.toLocaleString()}개(${(covered * 100).toFixed(0)}%)뿐입니다. ` +
        '거래대금 순위를 전체 시장이 아니라 일부에서 매기므로, 백필이 끝나기 전 결과는 실전과 다른 후보를 재생한 것입니다.',
    );
  const equityCurve = [];
  // The live ledger trims to the newest 100 orders so a long-running account
  // does not grow without bound. A replay must score every fill it made, so it
  // copies each new order out before the trim can drop it.
  const ledger = [];
  let seenOrders = 0;
  const collectOrders = () => {
    const fresh = state.orderCount - seenOrders;
    if (fresh > 0) ledger.unshift(...state.orders.slice(0, fresh));
    seenOrders = state.orderCount;
  };
  // What the index itself did over the same sessions. A strategy that does not
  // beat holding the index has not earned the risk, the effort or the costs, and
  // that comparison is only honest against the exact same window - so it is
  // taken from the same bars the replay already loads rather than quoted from
  // elsewhere.
  const indexLevels = new Map();
  for (let index = 0; index < sessions.length; index += 1) {
    const sessionDate = sessions[index];
    const nextSessionDate = sessions[index + 1] ?? sessionDate;
    const universe =
      source === 'krx'
        ? await reconstructKrxUniverse(pool, sessionDate)
        : await reconstructUniverse(pool, sessionDate);
    for (const line of universe.limitations) limitations.add(line);
    const symbols = trackedSymbols(universe.candidates, state);
    const registry = await readSymbolRegistry(pool, symbols);
    // The exchange board carries listed shares, not index levels, so an index
    // asked for there comes back empty and every instrument then fails the
    // "stock and index dated alike" check - which is how a krx replay silently
    // takes no trades at all. Indices are not subject to survivorship anyway:
    // an index does not delist. So they keep coming from the provider series
    // while the shares come from the exchange.
    const indexSymbols = symbols.filter((symbol) => symbol.startsWith('^'));
    const shareSymbols = symbols.filter((symbol) => !symbol.startsWith('^'));
    const barsBySymbol = await loadBars(pool, shareSymbols, {
      upTo: nextSessionDate,
      source,
    });
    if (indexSymbols.length) {
      const indexBars = await loadBars(pool, indexSymbols, {
        upTo: nextSessionDate,
        source: 'provider',
      });
      for (const [symbol, bars] of indexBars) barsBySymbol.set(symbol, bars);
    }
    for (const { now, frame } of buildSessionFrames({
      sessionDate,
      registry,
      barsBySymbol,
      benchmarkMeta: benchmarkRegistry,
    })) {
      for (const benchmark of frame.benchmarks ?? [])
        if (Number.isFinite(benchmark.price) && benchmark.price > 0) {
          const seen = indexLevels.get(benchmark.symbol) ?? {};
          seen.first ??= benchmark.price;
          seen.last = benchmark.price;
          indexLevels.set(benchmark.symbol, seen);
        }
      if (!frame.instruments.length) continue;
      // Where each name stands against the rest of the day's market. The
      // cross-sectional candidates read this; computing it here is the only
      // place the whole session is in hand at once.
      frame.instruments = withCrossSectionRanks(frame.instruments);
      state = updateMarketState(state, frame, now);
      collectOrders();
    }
    const marks = Object.fromEntries(
      Object.values(state.accounts).map((account) => [
        account.currency,
        account.cash +
          state.positions
            .filter((position) => position.currency === account.currency)
            .reduce(
              (sum, position) => sum + position.quantity * position.lastPrice,
              0,
            ),
      ]),
    );
    equityCurve.push({ at: sessionDate, ...marks });
    onSession({
      sessionDate,
      index,
      total: sessions.length,
      candidates: universe.candidates.length,
      instruments: symbols.length,
      orders: state.orderCount,
      positions: state.positions.length,
      equity: marks,
    });
  }
  return {
    from: sessions[0],
    to: sessions.at(-1),
    sessions: sessions.length,
    state,
    // Newest first, matching the engine's own ordering, but complete.
    ledger,
    equityCurve,
    coverage: { ...coverage, ratio: covered },
    // Buy and hold, before any cost. The real thing costs a spread once and an
    // ETF's fee each year, so this is the friendly version of the bar - a
    // strategy that only just clears it has not cleared it.
    buyAndHold: [...indexLevels]
      .filter(([, level]) => level.first > 0 && Number.isFinite(level.last))
      .map(([symbol, level]) => ({
        symbol,
        from: level.first,
        to: level.last,
        returnPct: (level.last / level.first - 1) * 100,
      }))
      .sort((a, b) => a.symbol.localeCompare(b.symbol)),
    limitations: [...limitations],
  };
}

/** Equity-path statistics by currency, including every open-position mark. */
export function summarizeEquity(equityCurve, accounts) {
  const values = Array.isArray(accounts) ? accounts : Object.values(accounts);
  return values.map((account) => {
    const points = equityCurve
      .map((point) => ({ at: point.at, value: point[account.currency] }))
      .filter((point) => Number.isFinite(point.value) && point.value > 0);
    let peak = account.initialCash;
    let maxDrawdown = 0;
    const monthEnds = new Map();
    for (const point of points) {
      peak = Math.max(peak, point.value);
      maxDrawdown = Math.min(maxDrawdown, point.value / peak - 1);
      monthEnds.set(point.at.slice(0, 7), point.value);
    }
    let previous = account.initialCash;
    const months = [...monthEnds].map(([month, value]) => {
      const returnPct = value / previous - 1;
      previous = value;
      return { month, value, returnPct };
    });
    const returns = months.map((month) => month.returnPct);
    const sorted = [...returns].sort((a, b) => a - b);
    const averageMonthlyReturn = returns.length
      ? returns.reduce((sum, value) => sum + value, 0) / returns.length
      : null;
    const medianMonthlyReturn = sorted.length
      ? sorted.length % 2
        ? sorted[Math.floor(sorted.length / 2)]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
      : null;
    const last = points.at(-1)?.value ?? account.initialCash;
    return {
      currency: account.currency,
      totalReturn: last / account.initialCash - 1,
      maxDrawdown,
      months,
      positiveMonths: returns.filter((value) => value > 0).length,
      averageMonthlyReturn,
      medianMonthlyReturn,
      bestMonthlyReturn: sorted.at(-1) ?? null,
      worstMonthlyReturn: sorted[0] ?? null,
    };
  });
}

/**
 * Per-trade outcomes in R, the unit every risk setting is expressed in. A win
 * rate in percent means nothing without the R it was won at.
 */
/**
 * `orders` must be the complete run of fills. Passing `state.orders` scores only
 * the newest hundred, which silently drops most of a long replay.
 */
export function summarizeTrades(state, orders = state.orders) {
  const opened = new Map();
  const trades = [];
  for (const order of [...orders].reverse()) {
    if (order.side === 'buy') {
      opened.set(order.symbol, {
        ...order,
        riskPerShare:
          order.evidence?.fillRisk?.riskPerShare ??
          order.evidence?.risk?.riskPerShare ??
          null,
        openedQuantity: order.quantity,
        remaining: order.quantity,
      });
      continue;
    }
    const entry = opened.get(order.symbol);
    if (!entry) continue;
    const grossPerShare = order.price - entry.price;
    const costPerShare =
      entry.quantity > 0 && order.quantity > 0
        ? entry.fee / entry.quantity + order.fee / order.quantity
        : 0;
    const net = grossPerShare - costPerShare;
    const r = entry.riskPerShare > 0 ? net / entry.riskPerShare : null;
    // `r` is how far the price travelled per share. A scale-out only retires
    // part of the position, so only that share of the risk budget was at stake.
    // Summing raw `r` across partial exits counts the same budget twice and
    // flatters the result; the portfolio total must use the weighted figure.
    const share =
      entry.openedQuantity > 0 ? order.quantity / entry.openedQuantity : 0;
    trades.push({
      symbol: order.symbol,
      currency: order.currency,
      quantity: order.quantity,
      openedQuantity: entry.openedQuantity,
      remainingAfter: Number((entry.remaining - order.quantity).toFixed(6)),
      partial: order.quantity < entry.openedQuantity,
      entryPrice: entry.price,
      exitPrice: order.price,
      openedAt: entry.filledAt,
      closedAt: order.filledAt,
      reason: order.reason,
      pnl: net * order.quantity,
      r,
      weightedR: r === null ? null : r * share,
    });
    entry.remaining -= order.quantity;
    if (entry.remaining <= 0) opened.delete(order.symbol);
  }
  // Statistics belong at the position level. A scale-out plus its runner is one
  // decision, not a win and a loss: counting each exit separately inflates the
  // trade count, distorts the win rate, and makes the average R incomparable to
  // the cumulative total. Each position contributes exactly one outcome, summed
  // in risk-budget units so it lines up with the equity curve.
  const positions = new Map();
  for (const trade of trades) {
    if (!Number.isFinite(trade.weightedR)) continue;
    const key = `${trade.symbol}@${trade.openedAt}`;
    const position = positions.get(key) ?? {
      symbol: trade.symbol,
      currency: trade.currency,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt,
      openedQuantity: trade.openedQuantity,
      exits: 0,
      scaledOut: false,
      remaining: trade.openedQuantity,
      r: 0,
      pnl: 0,
      reasons: [],
    };
    position.exits += 1;
    position.remaining = trade.remainingAfter;
    position.scaledOut = position.scaledOut || trade.partial;
    position.r += trade.weightedR;
    position.pnl += trade.pnl;
    position.closedAt = trade.closedAt;
    position.reasons.push(trade.reason);
    positions.set(key, position);
  }
  // A position is an outcome only once its last share is sold. A scale-out with
  // a runner still open has realised part of its budget and none of its result,
  // so counting it would inflate both the sample and the win rate.
  const settled = [...positions.values()];
  const closed = settled.filter((position) => position.remaining <= 1e-9);
  const openAfterScaleOut = settled.filter(
    (position) => position.remaining > 1e-9,
  );
  const openPartialRealizations = openAfterScaleOut.map((position) => ({
    symbol: position.symbol,
    currency: position.currency,
    openedAt: position.openedAt,
    lastRealizedAt: position.closedAt,
    openedQuantity: position.openedQuantity,
    remainingQuantity: position.remaining,
    exits: position.exits,
    realizedR: position.r,
    realizedPnl: position.pnl,
    reasons: [...position.reasons],
  }));
  const wins = closed.filter((position) => position.r > 0);
  const losses = closed.filter((position) => position.r <= 0);
  const mean = (list) =>
    list.length
      ? list.reduce((sum, item) => sum + item.r, 0) / list.length
      : null;
  const byCurrency = new Map();
  for (const position of closed) {
    const bucket = byCurrency.get(position.currency) ?? {
      currency: position.currency,
      positions: 0,
      wins: 0,
      totalR: 0,
      pnl: 0,
    };
    bucket.positions += 1;
    bucket.wins += position.r > 0 ? 1 : 0;
    bucket.totalR += position.r;
    bucket.pnl += position.pnl;
    byCurrency.set(position.currency, bucket);
  }
  // Which exit is bleeding. Grouping by the reason that finally closed a
  // position shows whether losses come from stops, from time running out, or
  // from a rule firing early, which is the difference between a sizing problem
  // and an entry problem.
  const byExit = new Map();
  for (const position of closed) {
    const reason = position.reasons.at(-1) ?? '알 수 없음';
    const key = `${position.currency} · ${reason}`;
    const bucket = byExit.get(key) ?? {
      currency: position.currency,
      reason,
      positions: 0,
      wins: 0,
      totalR: 0,
    };
    bucket.positions += 1;
    bucket.wins += position.r > 0 ? 1 : 0;
    bucket.totalR += position.r;
    byExit.set(key, bucket);
  }
  // A result carried by one good year is a regime bet, not an edge, so the
  // replay reports each calendar year of closes on its own.
  const byYear = new Map();
  for (const position of closed) {
    const year = String(position.closedAt).slice(0, 4);
    const bucket = byYear.get(year) ?? {
      year,
      positions: 0,
      wins: 0,
      totalR: 0,
    };
    bucket.positions += 1;
    bucket.wins += position.r > 0 ? 1 : 0;
    bucket.totalR += position.r;
    byYear.set(year, bucket);
  }
  const grossWinR = wins.reduce((sum, position) => sum + position.r, 0);
  const grossLossR = -losses.reduce((sum, position) => sum + position.r, 0);
  return {
    trades,
    positions: closed,
    profitFactor: grossLossR > 0 ? grossWinR / grossLossR : null,
    byYear: [...byYear.values()].sort((a, b) => a.year.localeCompare(b.year)),
    byExit: [...byExit.values()].sort((a, b) => a.totalR - b.totalR),
    exitCount: trades.length,
    count: closed.length,
    measuredCount: closed.length,
    winRate: closed.length ? wins.length / closed.length : null,
    averageR: mean(closed),
    totalR: closed.reduce((sum, position) => sum + position.r, 0),
    averageWinR: mean(wins),
    averageLossR: mean(losses),
    scaledOut: closed.filter((position) => position.scaledOut).length,
    openPartialRealizations,
    openPartialRealizedR: openPartialRealizations.reduce(
      (sum, position) => sum + position.realizedR,
      0,
    ),
    openPartialRealizedPnl: openPartialRealizations.reduce(
      (sum, position) => sum + position.realizedPnl,
      0,
    ),
    // Compatibility aliases for existing reports. New consumers should use the
    // explicit `openPartialRealizations` fields above.
    openAfterScaleOut: openAfterScaleOut.length,
    openAfterScaleOutR: openAfterScaleOut.reduce(
      (sum, position) => sum + position.r,
      0,
    ),
    openAfterScaleOutPnl: openAfterScaleOut.reduce(
      (sum, position) => sum + position.pnl,
      0,
    ),
    byCurrency: [...byCurrency.values()],
    openPositions: state.positions.length,
  };
}
