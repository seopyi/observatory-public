import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarketData, WATCHLIST } from '../src/trading/market-data.mjs';
import {
  createMarketState,
  marketCommand,
  updateMarketState,
  assessInstrument,
  MARKET_CONFIG,
  validateMarketConfig,
} from '../src/trading/market-engine.mjs';
import { snapshotState } from '../src/trading/engine.mjs';

const at = Date.parse('2026-09-11T15:00:00Z');
const iso = (time) => new Date(time).toISOString();
function instrument(time, changes = {}) {
  return {
    symbol: 'AAPL',
    name: 'Apple',
    market: '미국',
    currency: 'USD',
    synthetic: false,
    price: 105,
    state: 'ready',
    tradable: true,
    availableQuantity: 1000,
    at: iso(time - 1000),
    receivedAt: iso(time),
    maxAgeSeconds: 180,
    sessionDate: '2026-09-11',
    sessionStart: '2026-09-11T13:30:00Z',
    sessionEnd: '2026-09-11T20:00:00Z',
    provider: 'test-real-feed',
    sourceUrl: 'https://example.com/quote/AAPL',
    splits: [],
    indicators: {
      sma20: 100,
      sma60: 95,
      priorSma20: 99,
      volumeRatio: 1.2,
      asOf: '2026-09-10',
      priceAboveSmaPct: 5,
    },
    bars: [],
    ...changes,
  };
}
const frame = (time, list = [instrument(time)]) => ({
  collectedAt: iso(time),
  instruments: list,
});
function start() {
  return marketCommand(createMarketState(at), { action: 'start' }, at);
}
function entered() {
  const queued = updateMarketState(start(), frame(at), at);
  return updateMarketState(queued, frame(at + 60000), at + 60000);
}

test('real mode never fills on signal observation; next later market price fills with evidence', () => {
  const state = updateMarketState(start(), frame(at), at);
  assert.equal(state.orders.length, 0);
  assert.equal(state.pending.length, 1);
  const repeated = updateMarketState(
    state,
    frame(at + 60000, [instrument(at)]),
    at + 60000,
  );
  assert.equal(repeated.orders.length, 0);
  assert.equal(repeated.pending.length, 1);
  const bought = updateMarketState(repeated, frame(at + 120000), at + 120000);
  assert.equal(bought.orders.length, 1);
  const order = bought.orders[0];
  assert.equal(order.synthetic, false);
  assert.equal(order.symbol, 'AAPL');
  assert.equal(order.evidence.price, 105);
  assert.ok(Date.parse(order.quote.at) > Date.parse(order.evidence.decisionAt));
  assert.equal(order.evidence.newsUsedForDecision, false);
  assert.equal(order.evidence.checks.length, 5);
});

test('closed, stale, future, wrong currency and synthetic quotes cannot execute pending real orders', () => {
  const queued = updateMarketState(start(), frame(at), at);
  for (const patch of [
    { state: 'closed' },
    { at: iso(at - 600000) },
    { receivedAt: iso(at + 999999) },
    { at: iso(at + 999999) },
    { synthetic: true },
    { currency: 'KRW' },
    { availableQuantity: 0 },
    { tradable: false },
    { price: NaN },
    { sessionEnd: iso(at - 1) },
  ]) {
    const after = updateMarketState(
      queued,
      frame(at + 60000, [instrument(at + 60000, patch)]),
      at + 60000,
    );
    assert.equal(after.orders.length, 0, JSON.stringify(patch));
  }
});

test('failed or missing collection cannot synthesize prices and fill', () => {
  const state = entered();
  const after = updateMarketState(
    state,
    frame(at + 120000, [
      {
        symbol: 'AAPL',
        name: 'Apple',
        currency: 'USD',
        state: 'error',
        synthetic: false,
        detail: 'connection failed',
      },
    ]),
    at + 120000,
  );
  assert.equal(after.orders.length, state.orders.length);
  assert.equal(after.positions[0].lastPrice, state.positions[0].lastPrice);
  assert.equal(after.positions[0].markStale, true);
  assert.equal(after.marketData.status, 'error');
});

test('entry must still qualify on fill; cancel if technical evidence changes', () => {
  const state = updateMarketState(start(), frame(at), at);
  const after = updateMarketState(
    state,
    frame(at + 60000, [instrument(at + 60000, { price: 90 })]),
    at + 60000,
  );
  assert.equal(after.orders.length, 0);
  assert.equal(after.pending.length, 0);
  assert.ok(
    after.events.some(
      (event) =>
        event.reason.includes('条件') || event.reason.includes('조건이 바뀌어'),
    ),
  );
});

test('exit needs a future quote too; round-trip cash and realized P&L reconcile', () => {
  const state = entered();
  const exit = updateMarketState(
    state,
    frame(at + 120000, [instrument(at + 120000, { price: 112 })]),
    at + 120000,
  );
  assert.equal(exit.orders.length, 1);
  assert.equal(exit.pending[0].side, 'sell');
  const sold = updateMarketState(
    exit,
    frame(at + 180000, [instrument(at + 180000, { price: 111 })]),
    at + 180000,
  );
  assert.equal(sold.positions.length, 0);
  assert.equal(sold.orders[0].side, 'sell');
  assert.equal(sold.orders[0].evidence.price, 112);
  assert.ok(
    Math.abs(sold.accounts.USD.cash - 10000 - sold.accounts.USD.realizedPnl) <
      0.001,
  );
  assert.equal(sold.pending.length, 0, 'no same-session reentry');
});

test('entry liquidity and per-market pending reservation enforce limits', () => {
  const state = start();
  state.config.maxPositions = 1;
  const list = [
    instrument(at),
    instrument(at, { symbol: 'MSFT', name: 'Microsoft' }),
  ];
  const queued = updateMarketState(state, frame(at, list), at);
  assert.equal(queued.pending.length, 1);
  const bought = updateMarketState(
    queued,
    frame(at + 60000, [instrument(at + 60000, { availableQuantity: 2 })]),
    at + 60000,
  );
  assert.equal(bought.positions[0].quantity, 2);
  assert.ok(bought.accounts.USD.cash > 0);
});

test('KRW and USD keep independent position capacity', () => {
  const state = start();
  state.config.maxPositions = 1;
  const korean = instrument(at, {
    symbol: '005930.KS',
    name: '삼성전자',
    market: '한국',
    currency: 'KRW',
    price: 100000,
    sourceUrl: 'https://example.com/quote/005930.KS',
  });
  const queued = updateMarketState(
    state,
    frame(at, [instrument(at), korean]),
    at,
  );
  assert.deepEqual(queued.pending.map((order) => order.currency).sort(), [
    'KRW',
    'USD',
  ]);

  const bought = updateMarketState(
    queued,
    frame(at + 60000, [
      instrument(at + 60000),
      { ...korean, at: iso(at + 59000), receivedAt: iso(at + 60000) },
    ]),
    at + 60000,
  );
  assert.equal(
    bought.positions.filter((position) => position.currency === 'KRW').length,
    1,
  );
  assert.equal(
    bought.positions.filter((position) => position.currency === 'USD').length,
    1,
  );
});

test('pause cancels all pending orders but continues real price observations', () => {
  const state = entered();
  const paused = marketCommand(state, { action: 'pause' }, at + 120000);
  const observed = updateMarketState(
    paused,
    frame(at + 180000, [instrument(at + 180000, { price: 112 })]),
    at + 180000,
  );
  assert.equal(observed.orders.length, 1);
  assert.equal(observed.pending.length, 0);
  assert.equal(observed.positions[0].lastPrice, 112);
  assert.equal(snapshotState(observed).accounts[1].currency, 'USD');
});

test('expired signals and split-affected holdings are not silently traded', () => {
  const queued = updateMarketState(start(), frame(at), at);
  const expired = updateMarketState(queued, frame(at + 3700000), at + 3700000);
  assert.equal(expired.orders.length, 0);
  const bought = entered();
  const split = updateMarketState(
    bought,
    frame(at + 120000, [
      instrument(at + 120000, {
        price: 52.5,
        splits: [{ at: iso(at + 90000), ratio: '2:1' }],
      }),
    ]),
    at + 120000,
  );
  assert.equal(split.positions[0].corporateActionBlocked, true);
  assert.equal(split.positions[0].lastPrice, 105);
  assert.equal(split.orders.length, 1);
  assert.equal(split.pending.length, 0);
});

test('market configuration validates parameters independently from old simulation ticks', () => {
  assert.deepEqual(validateMarketConfig(MARKET_CONFIG), MARKET_CONFIG);
  for (const patch of [
    { maxHoldingDays: 0 },
    { maxHoldingDays: 1.5 },
    { minVolumeRatio: NaN },
    { maxHoldingTicks: 12 },
  ])
    assert.throws(() => validateMarketConfig({ ...MARKET_CONFIG, ...patch }));
  assert.throws(() => marketCommand(start(), { action: 'step' }, at));
  assert.throws(() =>
    marketCommand(start(), { action: 'configure', config: MARKET_CONFIG }, at),
  );
});

test('provider parser excludes uncompleted current-day bars and retains market timestamps', () => {
  const asset = WATCHLIST.find((item) => item.symbol === 'AAPL');
  const timestamps = Array.from({ length: 70 }, (_, i) =>
    Math.floor((at - (70 - i) * 86400000) / 1000),
  );
  const currentDay = Math.floor(at / 1000);
  const meta = {
    symbol: 'AAPL',
    currency: 'USD',
    exchangeName: 'NMS',
    exchangeTimezoneName: 'America/New_York',
    regularMarketPrice: 106,
    regularMarketTime: currentDay - 1,
    currentTradingPeriod: {
      regular: { start: currentDay - 5400, end: currentDay + 18000 },
    },
  };
  const daily = {
    chart: {
      result: [
        {
          meta,
          timestamp: [...timestamps, currentDay],
          indicators: {
            quote: [
              {
                close: [...timestamps.map((_, i) => 90 + i / 5), 9999],
                volume: [...timestamps.map(() => 100000), 99999999],
              },
            ],
            adjclose: [
              { adjclose: [...timestamps.map((_, i) => 90 + i / 5), 9999] },
            ],
          },
        },
      ],
    },
  };
  const quote = {
    chart: {
      result: [
        {
          meta,
          timestamp: [currentDay - 120],
          indicators: { quote: [{ volume: [100000] }] },
        },
      ],
    },
  };
  const result = parseMarketData(daily, quote, asset, at);
  assert.equal(result.indicators.historyCount, 70);
  assert.ok(result.indicators.sma20 < 110);
  assert.equal(result.at, iso(at - 1000));
  assert.equal(result.receivedAt, iso(at));
  assert.equal(result.availableQuantity, 1000);
  assert.equal(result.synthetic, false);
  const wrong = structuredClone(quote);
  wrong.chart.result[0].meta.currency = 'KRW';
  assert.throws(() => parseMarketData(daily, wrong, asset, at), /일치/);
  const future = structuredClone(quote);
  future.chart.result[0].meta.regularMarketTime = currentDay + 600;
  assert.equal(parseMarketData(daily, future, asset, at).state, 'stale');
  assert.equal(assessInstrument(result, MARKET_CONFIG).checks.length, 5);
});

test('a silent quote feed is written into the ledger as an outage, and a normal round is not', () => {
  const first = updateMarketState(start(), frame(at), at);
  const steady = updateMarketState(first, frame(at + 60_000), at + 60_000);
  assert.equal(steady.outages, undefined);

  const gap = 18 * 60 * 60_000 + 5 * 60_000;
  const resumed = updateMarketState(
    steady,
    frame(at + 60_000 + gap),
    at + 60_000 + gap,
  );
  assert.equal(resumed.outages.length, 1);
  const [outage] = resumed.outages;
  assert.equal(outage.from, iso(at + 60_000));
  assert.equal(outage.to, iso(at + 60_000 + gap));
  assert.equal(outage.minutes, 1085);
  assert.equal(outage.positionsHeld, steady.positions.length);
  assert.equal(outage.pendingOrders, steady.pending.length);
  assert.match(resumed.journal[0].message, /18시간 5분/);
  assert.match(resumed.journal[0].message, /소급 체결하지 않으며/);

  // The window is a record, not a recovery: the resumed round fills only on a
  // quote of its own, and an older outage stays in the ledger beneath the new one.
  const later = updateMarketState(
    resumed,
    frame(at + 60_000 + 2 * gap),
    at + 60_000 + 2 * gap,
  );
  assert.equal(later.outages.length, 2);
  assert.equal(later.outages[1].from, outage.from);

  // The list is capped but the total is not, so uptime stays right once old
  // windows fall off the end.
  assert.equal(later.outageTotalMinutes, 1085 * 2);
  assert.equal(later.outageWatchSince, iso(at));
});

test('a replay stepping whole sessions never records its own clock jumps as outages', () => {
  const replay = { ...start(), retainFullLedger: true };
  const first = updateMarketState(replay, frame(at), at);
  const day = 24 * 60 * 60_000;
  const next = updateMarketState(first, frame(at + day), at + day);
  assert.equal(next.outages, undefined);
  assert.ok(!next.journal.some((item) => item.message.includes('끊겼습니다')));
});
