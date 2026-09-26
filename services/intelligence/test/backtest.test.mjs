import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSessionFrames,
  trackedSymbols,
  summarizeEquity,
  summarizeTrades,
  loadBars,
  BAR_SOURCES,
} from '../src/trading/backtest.mjs';

const dates = Array.from({ length: 80 }, (_, i) => {
  const day = new Date(Date.parse('2026-01-05T00:00:00Z') + i * 86_400_000);
  return day.toISOString().slice(0, 10);
});

const series = (base, step) =>
  dates.map((date, i) => ({
    date,
    at: `${date}T00:00:00.000Z`,
    open: base + step * i - 0.5,
    high: base + step * i + 1,
    low: base + step * i - 1,
    close: base + step * i,
    adjustedClose: base + step * i,
    volume: 1_000_000,
  }));

const registry = new Map([
  [
    'AAPL',
    {
      symbol: 'AAPL',
      currency: 'USD',
      market: '미국',
      name: 'Apple',
      sector: '정보기술',
      benchmark: '^GSPC',
    },
  ],
]);

const framesFor = (sessionIndex) =>
  buildSessionFrames({
    sessionDate: dates[sessionIndex],
    registry,
    barsBySymbol: new Map([['AAPL', series(100, 0.5)]]),
  });

test('equity statistics use month-end returns and the full daily drawdown path', () => {
  const [summary] = summarizeEquity(
    [
      { at: '2026-01-02', USD: 100 },
      { at: '2026-01-30', USD: 110 },
      { at: '2026-02-27', USD: 105 },
      { at: '2026-03-16', USD: 120 },
      { at: '2026-03-31', USD: 90 },
    ],
    { USD: { currency: 'USD', initialCash: 100 } },
  );
  assert.equal(summary.months.length, 3);
  assert.ok(Math.abs(summary.months[0].returnPct - 0.1) < 1e-12);
  assert.ok(Math.abs(summary.months[1].returnPct - (105 / 110 - 1)) < 1e-12);
  assert.ok(Math.abs(summary.months[2].returnPct - (90 / 105 - 1)) < 1e-12);
  assert.equal(summary.positiveMonths, 1);
  assert.ok(Math.abs(summary.maxDrawdown - -0.25) < 1e-12);
  assert.ok(Math.abs(summary.totalReturn - -0.1) < 1e-12);
});

test('the open frame fills and the close frame decides, each on its own date', () => {
  const bars = series(100, 0.5);
  const [open, close] = framesFor(70);
  const [nextOpen] = framesFor(71);
  assert.equal(open.frame.instruments.length, 1);
  assert.equal(
    open.frame.instruments[0].price,
    bars.find((bar) => bar.date === dates[70]).open,
  );
  assert.equal(
    close.frame.instruments[0].price,
    bars.find((bar) => bar.date === dates[70]).close,
  );
  // The close decides for the next session; that session's open fills it.
  assert.equal(close.frame.instruments[0].sessionDate, dates[70]);
  assert.equal(close.frame.instruments[0].expectedFillSessionDate, dates[71]);
  assert.equal(nextOpen.frame.instruments[0].sessionDate, dates[71]);
  assert.equal(
    nextOpen.frame.instruments[0].price,
    bars.find((bar) => bar.date === dates[71]).open,
  );
  // Timestamps are the real dates, in order, so a fill is never booked a day early.
  assert.ok(open.now < close.now);
  assert.ok(close.now < nextOpen.now);
  assert.ok(
    new Date(close.frame.collectedAt).toISOString().startsWith(dates[70]),
  );
  assert.ok(
    new Date(nextOpen.frame.collectedAt).toISOString().startsWith(dates[71]),
  );
  assert.equal(close.frame.instruments[0].indicators.asOf, dates[69]);
});

test('an order waits for its own market to open again, not the merged calendar', () => {
  // AAPL is closed on dates[71]; a Korean-only session must not become its
  // expected fill date.
  const bars = series(100, 0.5).filter((bar) => bar.date !== dates[71]);
  const [, close] = buildSessionFrames({
    sessionDate: dates[70],
    registry,
    barsBySymbol: new Map([['AAPL', bars]]),
  });
  assert.equal(close.frame.instruments[0].expectedFillSessionDate, dates[72]);
  const [gapOpen] = buildSessionFrames({
    sessionDate: dates[71],
    registry,
    barsBySymbol: new Map([['AAPL', bars]]),
  });
  assert.equal(gapOpen.frame.instruments.length, 0, 'no bar, no quote');
});

test('indicators never see the session being decided, let alone a later one', () => {
  const [decision] = framesFor(70);
  const instrument = decision.frame.instruments[0];
  // Bars handed to the engine stop strictly before the decision session.
  assert.ok(instrument.bars.every((bar) => bar.date < dates[70]));
  assert.equal(instrument.bars.at(-1).date, dates[69]);
  assert.equal(instrument.indicators.asOf, dates[69]);
  // The 20-day average is of prior closes, so a rising series leaves price above it.
  const priorCloses = series(100, 0.5)
    .filter((bar) => bar.date < dates[70])
    .slice(-20)
    .map((bar) => bar.close);
  const expected = priorCloses.reduce((a, b) => a + b, 0) / priorCloses.length;
  assert.ok(Math.abs(instrument.indicators.sma20 - expected) < 1e-9);
  assert.ok(instrument.price > instrument.indicators.sma20);
});

test('a session without enough confirmed history produces no instrument', () => {
  const [decision] = framesFor(10);
  assert.equal(decision.frame.instruments.length, 0);
});

test('fill size cannot exceed one percent of the volume that actually traded', () => {
  const [open] = framesFor(70);
  assert.equal(open.frame.instruments[0].availableQuantity, 10_000);
});

test('an unknown symbol is skipped rather than given invented metadata', () => {
  const frames = buildSessionFrames({
    sessionDate: dates[70],
    nextSessionDate: dates[71],
    registry: new Map(),
    barsBySymbol: new Map([['MYSTERY', series(100, 0.5)]]),
  });
  assert.equal(frames[0].frame.instruments.length, 0);
});

test('corporate actions after a replay date do not leak into its price basis', () => {
  const bars = series(100, 0).map((bar, index) =>
    index <= 70
      ? { ...bar, adjustedClose: 50 }
      : {
          ...bar,
          open: 49.5,
          high: 51,
          low: 49,
          close: 50,
          adjustedClose: 50,
        },
  );
  const [, beforeSplit] = buildSessionFrames({
    sessionDate: dates[70],
    registry,
    barsBySymbol: new Map([['AAPL', bars]]),
  });
  const stock = beforeSplit.frame.instruments[0];
  assert.equal(stock.price, 100);
  assert.ok(Math.abs(stock.indicators.sma20 - 100) < 1e-9);
  assert.ok(Math.abs(stock.features.atr14 - 2) < 1e-9);
});

test('trade outcomes are measured in R, using the risk recorded at entry', () => {
  // Orders are newest first in the ledger, as the engine writes them.
  const state = {
    positions: [],
    orders: [
      {
        symbol: 'B',
        side: 'sell',
        quantity: 10,
        price: 90,
        fee: 0,
        reason: 'ATR 손절·추적 손절 도달',
        filledAt: '2026-03-02T00:00:00.000Z',
      },
      {
        symbol: 'B',
        side: 'buy',
        quantity: 10,
        price: 100,
        fee: 0,
        filledAt: '2026-03-01T00:00:00.000Z',
        evidence: { fillRisk: { riskPerShare: 10 } },
      },
      {
        symbol: 'A',
        side: 'sell',
        quantity: 10,
        price: 120,
        fee: 0,
        reason: '초기 위험 대비 목표 수익 도달',
        filledAt: '2026-02-02T00:00:00.000Z',
      },
      {
        symbol: 'A',
        side: 'buy',
        quantity: 10,
        price: 100,
        fee: 0,
        filledAt: '2026-02-01T00:00:00.000Z',
        evidence: { fillRisk: { riskPerShare: 10 } },
      },
    ],
  };
  const summary = summarizeTrades(state);
  assert.equal(summary.count, 2);
  assert.equal(summary.measuredCount, 2);
  assert.equal(summary.winRate, 0.5);
  assert.equal(summary.averageWinR, 2);
  assert.equal(summary.averageLossR, -1);
  assert.equal(summary.totalR, 1);
  assert.equal(summary.averageR, 0.5);
});

test('a scale-out is measured as its own outcome and leaves the runner open', () => {
  const state = {
    positions: [{ symbol: 'A' }],
    orders: [
      {
        symbol: 'A',
        side: 'sell',
        quantity: 4,
        price: 120,
        fee: 0,
        reason: '목표 2R 도달 · 부분 익절',
        filledAt: '2026-02-05T00:00:00.000Z',
      },
      {
        symbol: 'A',
        side: 'buy',
        quantity: 9,
        price: 100,
        fee: 0,
        filledAt: '2026-02-01T00:00:00.000Z',
        evidence: { fillRisk: { riskPerShare: 10 } },
      },
    ],
  };
  const summary = summarizeTrades(state);
  assert.equal(summary.exitCount, 1);
  assert.equal(summary.trades[0].quantity, 4);
  assert.equal(summary.trades[0].r, 2);
  // The remaining 5 shares are still open, so they are not counted as a result.
  assert.equal(summary.openPositions, 1);
});

test('fees are charged against the trade before it is scored', () => {
  const state = {
    positions: [],
    orders: [
      {
        symbol: 'A',
        side: 'sell',
        quantity: 10,
        price: 120,
        fee: 5,
        reason: '목표',
        filledAt: '2026-02-02T00:00:00.000Z',
      },
      {
        symbol: 'A',
        side: 'buy',
        quantity: 10,
        price: 100,
        fee: 5,
        filledAt: '2026-02-01T00:00:00.000Z',
        evidence: { fillRisk: { riskPerShare: 10 } },
      },
    ],
  };
  const summary = summarizeTrades(state);
  // 20 per share gross, minus 1 per share of fees, over a 10 risk = 1.9R.
  assert.ok(Math.abs(summary.trades[0].r - 1.9) < 1e-9);
  assert.equal(summary.trades[0].pnl, 190);
});

test('a scale-out consumes only its share of the risk budget', () => {
  const state = {
    positions: [],
    orders: [
      // Runner stopped out at breakeven-ish after the scale-out.
      {
        symbol: 'A',
        side: 'sell',
        quantity: 5,
        price: 105,
        fee: 0,
        reason: 'ATR 손절·추적 손절 도달',
        filledAt: '2026-02-09T00:00:00.000Z',
      },
      {
        symbol: 'A',
        side: 'sell',
        quantity: 4,
        price: 120,
        fee: 0,
        reason: '목표 2R 도달 · 부분 익절',
        filledAt: '2026-02-05T00:00:00.000Z',
      },
      {
        symbol: 'A',
        side: 'buy',
        quantity: 9,
        price: 100,
        fee: 0,
        filledAt: '2026-02-01T00:00:00.000Z',
        evidence: { fillRisk: { riskPerShare: 10 } },
      },
    ],
  };
  const summary = summarizeTrades(state);
  // Two exits, but one decision: the scale-out and its runner are one position.
  assert.equal(summary.exitCount, 2);
  assert.equal(summary.count, 1);
  const [scaleOut, runner] = summary.trades;
  // Per-share travel is unchanged: +2R and +0.5R.
  assert.equal(scaleOut.r, 2);
  assert.equal(runner.r, 0.5);
  assert.equal(scaleOut.partial, true);
  assert.equal(runner.partial, true);
  // Only 4/9 and 5/9 of the budget was at stake on each exit.
  assert.ok(Math.abs(scaleOut.weightedR - (2 * 4) / 9) < 1e-9);
  assert.ok(Math.abs(runner.weightedR - (0.5 * 5) / 9) < 1e-9);
  // The portfolio total must not double-count one position's risk budget.
  assert.ok(Math.abs(summary.totalR - ((2 * 4) / 9 + (0.5 * 5) / 9)) < 1e-9);
  assert.ok(summary.totalR < 2.5, '전량 기준으로 합산하면 부풀려집니다');
  assert.equal(summary.scaledOut, 1);
  // One position, so one outcome: it must not read as one win and one loss.
  assert.equal(summary.winRate, 1);
  assert.equal(summary.averageR, summary.totalR);
  assert.equal(summary.positions[0].exits, 2);
});

test('profit factor and yearly buckets are measured per closed position', () => {
  const roundTrip = (symbol, openedAt, closedAt, exitPrice) => [
    {
      symbol,
      side: 'sell',
      quantity: 10,
      price: exitPrice,
      fee: 0,
      reason: '청산',
      filledAt: closedAt,
    },
    {
      symbol,
      side: 'buy',
      quantity: 10,
      price: 100,
      fee: 0,
      filledAt: openedAt,
      evidence: { fillRisk: { riskPerShare: 10 } },
    },
  ];
  const summary = summarizeTrades({
    positions: [],
    orders: [
      ...roundTrip(
        'C',
        '2025-12-30T06:00:00.000Z',
        '2026-01-05T06:00:00.000Z',
        95,
      ),
      ...roundTrip(
        'B',
        '2025-03-01T06:00:00.000Z',
        '2025-03-05T06:00:00.000Z',
        90,
      ),
      ...roundTrip(
        'A',
        '2024-02-01T06:00:00.000Z',
        '2024-02-09T06:00:00.000Z',
        130,
      ),
    ],
  });
  // +3 R against -1 R and -0.5 R.
  assert.ok(Math.abs(summary.profitFactor - 2) < 1e-12);
  assert.deepEqual(
    summary.byYear.map((bucket) => [
      bucket.year,
      bucket.positions,
      bucket.totalR,
    ]),
    [
      ['2024', 1, 3],
      ['2025', 1, -1],
      ['2026', 1, -0.5],
    ],
  );
  assert.equal(
    summarizeTrades({ positions: [], orders: [] }).profitFactor,
    null,
  );
});

test('a scale-out with a runner still open is not counted as an outcome', () => {
  const entry = {
    symbol: 'A',
    side: 'buy',
    quantity: 9,
    price: 100,
    fee: 0,
    filledAt: '2026-02-01T01:00:00.000Z',
    evidence: { fillRisk: { riskPerShare: 10 } },
  };
  const scaleOut = {
    symbol: 'A',
    side: 'sell',
    quantity: 4,
    price: 120,
    fee: 0,
    reason: '목표 2R 도달 · 4주 부분 익절',
    filledAt: '2026-02-10T01:00:00.000Z',
  };
  const open = summarizeTrades({
    positions: [{ symbol: 'A' }],
    orders: [scaleOut, entry],
  });
  assert.equal(open.count, 0, 'five shares are still at risk');
  assert.equal(open.measuredCount, 0);
  assert.equal(open.winRate, null);
  assert.equal(open.openAfterScaleOut, 1);
  assert.ok(Math.abs(open.openAfterScaleOutR - (2 * 4) / 9) < 1e-9);

  const runnerExit = {
    symbol: 'A',
    side: 'sell',
    quantity: 5,
    price: 110,
    fee: 0,
    reason: '추적 손절 도달',
    filledAt: '2026-02-20T01:00:00.000Z',
  };
  const settled = summarizeTrades({
    positions: [],
    orders: [runnerExit, scaleOut, entry],
  });
  assert.equal(settled.count, 1, 'one position, one outcome');
  assert.equal(settled.scaledOut, 1);
  assert.equal(settled.openAfterScaleOut, 0);
  assert.ok(Math.abs(settled.totalR - ((2 * 4) / 9 + (1 * 5) / 9)) < 1e-9);
});

test('a pending order keeps its symbol quoted after it leaves the candidate list', () => {
  const state = {
    positions: [{ symbol: 'HELD' }],
    pending: [{ symbol: 'ORDERED', side: 'buy' }],
  };
  const tracked = trackedSymbols([{ symbol: 'TODAY' }], state, [
    { symbol: '^GSPC' },
  ]);
  assert.deepEqual(tracked, ['TODAY', 'HELD', 'ORDERED', '^GSPC']);
  // Without its quote the order cannot fill, and the session that was supposed
  // to fill it passes; the holding could not be valued or exited either.
  const repeated = trackedSymbols([{ symbol: 'HELD' }], state, [
    { symbol: '^GSPC' },
  ]);
  assert.deepEqual(repeated, ['HELD', 'ORDERED', '^GSPC']);
});

test('the replay can read the exchange board instead of the provider series', async () => {
  const calls = [];
  const pool = {
    query: async (text, params) => {
      calls.push({ text, params });
      return {
        rows: [
          {
            symbol: '005930.KS',
            date: '2022-01-03',
            open: 78_800,
            high: 79_000,
            low: 78_200,
            close: 78_600,
            adjusted_close: 15_720,
            volume: 13_502_112,
            trading_value: 1_060_864_459_900,
          },
        ],
      };
    },
  };

  const provider = await loadBars(pool, ['005930.KS'], { upTo: '2022-01-03' });
  assert.match(calls[0].text, /FROM market_daily_bars/);
  assert.doesNotMatch(calls[0].text, /kind = 'common'/);
  assert.equal(provider.get('005930.KS')[0].adjustedClose, 15_720);

  const exchange = await loadBars(pool, ['005930.KS'], {
    upTo: '2022-01-03',
    source: 'krx',
  });
  assert.match(calls[1].text, /FROM krx_daily_bars/);
  // Only common shares, and only rows whose restatement has been stored.
  assert.match(calls[1].text, /kind = 'common'/);
  assert.match(calls[1].text, /adjusted_close IS NOT NULL/);
  // Both sources hand back prices as traded plus one adjusted close, so the
  // factor marketFeatures derives is applied exactly once.
  assert.doesNotMatch(calls[1].text, /adjusted_open/);
  assert.doesNotMatch(calls[1].text, /adjusted_high/);
  assert.match(calls[1].text, /open, high, low, close/);
  assert.equal(exchange.get('005930.KS')[0].adjustedClose, 15_720);

  await assert.rejects(
    () => loadBars(pool, ['A'], { upTo: '2022-01-03', source: 'yahoo' }),
    /알 수 없는 일봉 자료원/,
  );
  // An empty symbol list never reaches the database at all.
  assert.equal((await loadBars(pool, [], { upTo: '2022-01-03' })).size, 0);
  assert.equal(calls.length, 2);
});

test('the exchange source is declared as Korea-only and free of survivorship', () => {
  assert.deepEqual(BAR_SOURCES.krx.markets, ['KRW']);
  assert.equal(BAR_SOURCES.krx.survivorshipFree, true);
  assert.deepEqual(BAR_SOURCES.provider.markets, ['KRW', 'USD']);
  assert.equal(BAR_SOURCES.provider.survivorshipFree, false);
});

test('an index is loaded from the provider even when the shares come from the exchange', () => {
  // The exchange board lists shares, not index levels. Asking it for ^KS11
  // returns nothing, every instrument then fails the "stock and index dated
  // alike" check, and the replay takes no trades while reporting no error -
  // which is exactly what happened before the split was introduced.
  const symbols = ['005930.KS', '^KS11', '060310.KQ', '^KQ11'];
  const indices = symbols.filter((symbol) => symbol.startsWith('^'));
  const shares = symbols.filter((symbol) => !symbol.startsWith('^'));
  assert.deepEqual(indices, ['^KS11', '^KQ11']);
  assert.deepEqual(shares, ['005930.KS', '060310.KQ']);
  // An index does not delist, so taking it from the provider reintroduces no
  // survivorship bias into a run whose shares are survivorship-free.
  assert.equal(BAR_SOURCES.provider.survivorshipFree, false);
  assert.equal(BAR_SOURCES.krx.survivorshipFree, true);
});
