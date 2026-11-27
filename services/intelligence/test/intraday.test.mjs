import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceIntraday,
  ensureIntraday,
  intradaySetup,
  rotateIntradayWatch,
  selectIntradayCandidates,
} from '../src/trading/intraday-engine.mjs';
import {
  parseKisRealtime,
  createRealtimeBuffer,
  realtimeKey,
  createKisRealtimeClient,
  INTRADAY_REFERENCES,
} from '../src/trading/kis-realtime.mjs';
import {
  startBrokerIntraday,
  syncBrokerIntraday,
  brokerIntradayEntryEligible,
} from '../src/trading/broker-intraday.mjs';
import { recoverBrokerPaperExperiment } from '../src/trading/broker-paper-recovery.mjs';
import {
  intradayCadenceMs,
  intradayNeedsRestBars,
} from '../src/trading/intraday-store.mjs';

void test('REST repair detects middle-minute and unfinished-outcome gaps despite a fresh quote, and ignores the unfinished current minute', () => {
  const start = Date.parse('2026-10-06T00:00:00Z');
  const at = start + 31 * 60000 + 5000;
  const full = Array.from({ length: 31 }, (_, i) => ({
    at: new Date(start + i * 60000).toISOString(),
  }));
  const asset = {
    currency: 'KRW',
    at: new Date(at).toISOString(),
    provider: 'KIS paper WebSocket',
    bars: full,
  };
  assert.equal(intradayNeedsRestBars(asset, at), false);
  assert.equal(
    intradayNeedsRestBars(
      { ...asset, bars: full.filter((_, i) => i !== 25) },
      at,
    ),
    true,
  );
  const oldGap = { ...asset, bars: full.filter((_, i) => i !== 5) };
  assert.equal(intradayNeedsRestBars(oldGap, at), false);
  assert.equal(intradayNeedsRestBars(oldGap, at, start + 60000), true);
  assert.equal(
    intradayNeedsRestBars(
      { ...asset, at: new Date(at - 11000).toISOString() },
      at,
    ),
    true,
  );
  assert.equal(
    intradayNeedsRestBars(
      {
        ...asset,
        bars: [...full.slice(0, -1), { at: new Date(at).toISOString() }],
      },
      at,
    ),
    true,
    'a future or incomplete minute cannot fill the missing completed minute',
  );
});
import {
  createBrokerAccountRunner,
  brokerAccountCadenceMs,
} from '../src/trading/broker-account-runner.mjs';
import {
  createBrokerPaperBook,
  configureBrokerPaper,
  recordBrokerPaperObservation,
  establishBrokerPaperBaseline,
  reconcileBrokerAccount,
  planBrokerPaperOrder,
  beginBrokerSubmission,
  acceptBrokerOrder,
  recordBrokerFill,
  engageKillSwitch,
  submissionBlockers,
} from '../src/trading/broker-paper.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';
import {
  selectBrokerPaperOperation,
  buildBrokerPaperIntent,
  createBrokerPaperOrderRunner,
} from '../src/trading/broker-paper-orchestrator.mjs';

const now = Date.parse('2026-10-06T00:11:05Z'),
  iso = (at) => new Date(at).toISOString();
const metadata = {
  symbol: '123456.KQ',
  name: '소형주 테스트',
  currency: 'KRW',
  exchange: 'KRX',
  market: 'KR',
  brokerSymbol: '123456',
  price: 1000,
  tradingValue: 1e8,
  changePct: 15,
};
function asset(patch = {}) {
  return {
    ...metadata,
    price: 1000,
    at: iso(now),
    provider: 'KIS paper WebSocket',
    bid: 999,
    ask: 1001,
    askSize: 10,
    bidSize: 10,
    bookAt: iso(now),
    bars: Array.from({ length: 6 }, (_, i) => ({
      at: iso(Date.parse('2026-10-06T00:05:00Z') + i * 60_000),
      open: i === 5 ? 995 : 994,
      high: i === 5 ? 1002 : 998,
      low: 985,
      close: i === 5 ? 1000 : 995,
      volume: i === 5 ? 200000 : 100000,
      exactVwap: 997,
    })),
    ...patch,
  };
}
function shadow(a = asset()) {
  const state = {
    status: 'running',
    instruments: [],
    config: { ...MARKET_CONFIG },
    brokerPaper: createBrokerPaperBook({ now }),
  };
  ensureIntraday(state, now);
  state.intraday.watch = [a];
  state.intraday.candidates = [a];
  return state;
}
function ready() {
  const s = shadow(),
    book = s.brokerPaper;
  configureBrokerPaper(
    book,
    {
      credentialsConfigured: true,
      approvedMarketData: true,
      paperSubmissionEnabled: true,
      brokerConnected: true,
      accountReadReady: true,
      adapterId: 'test',
    },
    now,
  );
  recordBrokerPaperObservation(
    book,
    {
      accountId: 'paper-krw',
      market: 'KR',
      currency: 'KRW',
      cash: 10_000_000,
      positions: [],
      openOrders: [],
      executions: [],
      observedAt: now,
    },
    now,
  );
  establishBrokerPaperBaseline(
    book,
    { accountId: 'paper-krw', actor: 'test', reason: 'fixture' },
    now,
  );
  reconcileBrokerAccount(
    book,
    {
      accountId: 'paper-krw',
      internal: { cash: 10_000_000, positions: [], openOrders: [] },
      broker: { cash: 10_000_000, positions: [], openOrders: [] },
    },
    now,
  );
  startBrokerIntraday(s, { actor: 'test', reason: 'fixture' }, now);
  s.intraday.references = {
    '^KQ11': {
      provider: 'KIS paper WebSocket',
      at: iso(now),
      return5Pct: 0.1,
      dayChangePct: 0.5,
    },
  };
  return s;
}

void test('dynamic universe admits smallcaps, has no market-cap gate, and maps US exchanges explicitly', () => {
  const selected = selectIntradayCandidates({
    rows: [
      metadata,
      {
        ...metadata,
        symbol: 'CHEAP',
        currency: 'USD',
        price: 1.1,
        exchange: 'NYSE',
        marketCap: 1,
        tradingValue: 1000,
      },
      {
        ...metadata,
        symbol: 'BAD',
        currency: 'USD',
        price: 10,
        exchange: 'OTC',
      },
      { ...metadata, symbol: '888888.KQ', excludedReason: '거래정지' },
    ],
  });
  assert.deepEqual(
    selected.map((a) => a.symbol).sort((a, b) => a.localeCompare(b)),
    ['123456.KQ', 'CHEAP'],
  );
  assert.equal(selected.find((a) => a.symbol === 'CHEAP').exchange, 'NYSE');
});
void test('watch rotation pins actual holdings and unfinished accepted AND rejected outcomes', () => {
  const s = shadow();
  advanceIntraday(s, [asset()], now);
  s.brokerPaper.observations['paper-krw'] = {
    currency: 'KRW',
    positions: [
      { symbol: '005930', quantity: 1 },
      { symbol: '777777', quantity: 1 },
    ],
  };
  const u = {
    checkedAt: iso(now),
    rows: [
      metadata,
      { symbol: '005930.KS', currency: 'KRW', price: 90000, tradingValue: 2e9 },
      ...Array.from({ length: 70 }, (_, i) => ({
        ...metadata,
        symbol: `${String(i).padStart(6, '0')}.KQ`,
      })),
    ],
  };
  const watch = rotateIntradayWatch(s, u, now + 120_001);
  assert.ok(watch.some((a) => a.symbol === metadata.symbol));
  assert.ok(watch.some((a) => a.symbol === '005930.KS'));
  assert.ok(
    watch.some(
      (a) =>
        a.symbol === '777777' &&
        a.currency === 'KRW' &&
        a.brokerSymbol === '777777',
    ),
  );
  assert.equal(watch.length, 12);
  assert.equal(s.intraday.candidates.length, 60);
});
void test('same setup produces paired relaxed acceptance and conservative rejection, including rejection future returns', () => {
  const s = shadow();
  const rows = advanceIntraday(s, [asset()], now);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pairId, rows[1].pairId);
  assert.equal(rows[0].accepted, true);
  assert.equal(rows[1].accepted, false);
  assert.ok(rows[1].reasons.includes('low_liquidity'));
  const target = rows[0].plan.targetPrice;
  const future = {
    at: '2026-10-06T00:12:00.000Z',
    open: 1001,
    high: target + 1,
    low: 1000,
    close: target,
    volume: 100,
    exactVwap: 998,
  };
  advanceIntraday(
    s,
    [asset({ bars: [...asset().bars, future], at: iso(now + 120_000) })],
    now + 120_000,
  );
  for (const r of rows) {
    assert.equal(r.outcome.status, 'closed');
    assert.ok(r.outcome.netR > 0);
    assert.equal(r.outcome.actualBrokerFill, false);
  }
});
void test('restart and repeated quotes do not duplicate a pair or bypass daily attempt counters', () => {
  const s = shadow();
  advanceIntraday(s, [asset()], now);
  const recovered = structuredClone(s);
  assert.equal(advanceIntraday(recovered, [asset()], now + 1000).length, 0);
  recovered.intraday.observations = [];
  recovered.intraday.lastEvaluated = {};
  recovered.intraday.attempts[
    `intraday-vwap-reclaim:relaxed:${metadata.symbol}:2026-10-06`
  ] = 3;
  const rows = advanceIntraday(recovered, [asset()], now + 2000);
  assert.ok(
    rows
      .find((r) => r.variant === 'relaxed')
      .reasons.includes('daily_attempts'),
  );
});
void test('future tracking excludes the signal minute, chooses stop on ambiguous bars, and marks gaps explicitly', () => {
  const s = shadow();
  const [row] = advanceIntraday(s, [asset()], now);
  const during = {
    at: '2026-10-06T00:11:00.000Z',
    open: 1000,
    high: 2000,
    low: 1,
    close: 1000,
    volume: 100,
  };
  advanceIntraday(
    s,
    [asset({ bars: [...asset().bars, during], at: iso(now + 60_000) })],
    now + 60_000,
  );
  assert.equal(row.outcome.status, 'open');
  const ambiguous = { ...during, at: '2026-10-06T00:12:00.000Z' };
  advanceIntraday(
    s,
    [
      asset({
        bars: [...asset().bars, during, ambiguous],
        at: iso(now + 120_000),
      }),
    ],
    now + 120_000,
  );
  assert.equal(row.outcome.reason, 'stop');
  assert.ok(row.outcome.netR < 0);
  const g = shadow();
  const [gap] = advanceIntraday(g, [asset()], now);
  advanceIntraday(
    g,
    [
      asset({
        bars: [{ ...ambiguous, at: '2026-10-06T00:13:00.000Z' }],
        at: iso(now + 180_000),
      }),
    ],
    now + 180_000,
  );
  assert.equal(gap.outcome.status, 'data_gap');
});
void test('stale, invalid-time, confirmed-halt and near-close signals cannot become accepted entries', () => {
  const s = shadow();
  const rows = advanceIntraday(s, [asset({ at: null, halted: true })], now);
  assert.ok(
    rows.every(
      (r) =>
        !r.accepted &&
        r.reasons.includes('stale_quote') &&
        r.reasons.includes('halt_or_confirmed_event'),
    ),
  );
  const broken = asset();
  broken.bars.splice(3, 1);
  assert.equal(intradaySetup(broken, now), null);
  const late = Date.parse('2026-10-06T06:05:05Z'),
    a = asset({
      at: iso(late),
      bars: asset().bars.map((b, i) => ({
        ...b,
        at: iso(late - 60_000 * (6 - i) - 5000),
      })),
    });
  assert.ok(intradaySetup(a, late).hard.includes('entry_cutoff'));
});
void test('paper start preserves baselines, executions and old trades while disabling old new entries', () => {
  const s = ready(),
    before = structuredClone(s.brokerPaper);
  s.brokerPaper.experiment = { trades: [{ id: 'old' }], enabled: true };
  delete s.brokerPaper.intraday;
  startBrokerIntraday(s, { actor: 'test', reason: 'new experiment' }, now);
  assert.equal(s.brokerPaper.experiment.entriesEnabled, false);
  assert.deepEqual(s.brokerPaper.experiment.trades, [{ id: 'old' }]);
  assert.deepEqual(s.brokerPaper.accountBaselines, before.accountBaselines);
  assert.deepEqual(s.brokerPaper.executions, before.executions);
});
void test('broker path sizes to one actual share, refuses approximate VWAP, full accounts and duplicate submissions', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  assert.equal(s.brokerPaper.intraday.trades.length, 1);
  const t = s.brokerPaper.intraday.trades[0],
    op = selectBrokerPaperOperation(s, now);
  assert.equal(op.tradeId, t.id);
  assert.equal(op.symbol, metadata.symbol);
  const quote = {
    symbol: metadata.symbol,
    brokerSymbol: '123456',
    market: 'KR',
    exchange: 'KRX',
    currency: 'KRW',
    price: 1000,
    at: iso(now),
    approvedForPaper: true,
    referencePrice: 1000,
    tickSize: 1,
    executionPolicy: 'intraday-book',
    bid: 999,
    ask: 1001,
    bookAt: iso(now),
    askSize: 10,
    bidSize: 10,
  };
  assert.equal(buildBrokerPaperIntent(s, op, quote, now).quantity, 1);
  t.cohort = 'approx-vwap:bootstrap-rvol:assumed-cost-v1';
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
  t.cohort = 'exact-vwap:bootstrap-rvol:assumed-cost-v1';
  s.brokerPaper.observations['paper-krw'].positions = [
    { symbol: '005930.KS', quantity: 1 },
    { symbol: '000660.KS', quantity: 1 },
  ];
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
  s.brokerPaper.observations['paper-krw'].positions = [];
  syncBrokerIntraday(s, now + 1000);
  assert.equal(s.brokerPaper.intraday.trades.length, 1);
  s.brokerPaper.reconciliation['paper-krw'].status = 'blocked';
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
});
void test('shadow wins never masquerade as actual broker fills or closed positions', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0];
  s.intraday.observations[0].outcome = { status: 'closed', netR: 10 };
  syncBrokerIntraday(s, now + 1000);
  assert.equal(t.status, 'awaiting_entry');
  assert.equal(t.filledAt, undefined);
});

void test('market selloff blocks entries; actual fills alone enable a stop exit with a valid request time', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0],
    op = selectBrokerPaperOperation(s, now);
  const quote = {
    symbol: metadata.symbol,
    brokerSymbol: '123456',
    market: 'KR',
    exchange: 'KRX',
    currency: 'KRW',
    price: 1000,
    at: iso(now),
    approvedForPaper: true,
    referencePrice: 1000,
    tickSize: 1,
    executionPolicy: 'intraday-book',
    bid: 999,
    ask: 1001,
    bidSize: 10,
    askSize: 10,
    bookAt: iso(now),
  };
  const intent = buildBrokerPaperIntent(s, op, quote, now);
  assert.equal(intent.limitPrice, 1001);
  s.intraday.references['^KQ11'].return5Pct = -1;
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
  s.intraday.references['^KQ11'].return5Pct = 0.1;
  const { order } = planBrokerPaperOrder(s.brokerPaper, intent, now);
  beginBrokerSubmission(s.brokerPaper, order.clientOrderId, now);
  acceptBrokerOrder(s.brokerPaper, order.clientOrderId, 'entry-1', now);
  recordBrokerFill(
    s.brokerPaper,
    order.clientOrderId,
    { executionId: 'actual-fill', quantity: 1, price: 1001 },
    now,
  );
  s.intraday.quotes[metadata.symbol] = {
    ...asset(),
    price: t.plan.stopPrice - 1,
    at: iso(now + 1000),
  };
  const exit = selectBrokerPaperOperation(s, now + 1000);
  assert.equal(exit.leg, 'exit');
  assert.equal(exit.quantity, 1);
  assert.equal(t.filledAt, iso(now));
  const sell = buildBrokerPaperIntent(
    s,
    exit,
    {
      ...quote,
      price: 980,
      bid: 979,
      ask: 981,
      at: iso(now + 1000),
      bookAt: iso(now + 1000),
    },
    now + 1000,
  );
  assert.equal(sell.limitPrice, 979);
  assert.equal(sell.signalAt, iso(now + 1000));
});
function domesticFrame({
  price = 1000,
  volume = 1000,
  clock = '091105',
  date = '20261006',
  amount = 997000,
} = {}) {
  const f = Array(47).fill('0');
  f[0] = '123456';
  f[1] = clock;
  f[2] = String(price);
  f[6] = '997';
  f[13] = String(volume);
  f[14] = String(amount);
  f[33] = date;
  f[35] = 'N';
  return `0|H0STCNT0|001|${f.join('^')}`;
}
void test('official socket contracts reject wrong dates, stale/unknown symbols, partial and encrypted frames', () => {
  const tick = parseKisRealtime(domesticFrame(), [metadata], now)[0];
  assert.equal(tick.exactVwap, 997);
  assert.equal(
    parseKisRealtime(domesticFrame({ date: '20261005' }), [metadata], now)
      .length,
    0,
  );
  assert.equal(
    parseKisRealtime(domesticFrame({ clock: '091000' }), [metadata], now)
      .length,
    0,
  );
  assert.equal(parseKisRealtime(domesticFrame(), [], now).length, 0);
  assert.equal(
    parseKisRealtime(domesticFrame().replace('0|', '1|'), [metadata], now)
      .length,
    0,
  );
  assert.equal(
    parseKisRealtime('0|H0STCNT0|001|bad', [metadata], now).length,
    0,
  );
  assert.equal(
    parseKisRealtime(domesticFrame({ amount: 997 }), [metadata], now)[0]
      .exactVwap,
    null,
  );
});
void test('book offsets and overseas subscription keys preserve bid/ask and exchange identity', () => {
  const f = Array(63).fill('0');
  f[0] = '123456';
  f[1] = '091105';
  f[3] = '1001';
  f[13] = '999';
  f[23] = '2';
  f[33] = '3';
  const b = parseKisRealtime(
    `0|H0STASP0|001|${f.join('^')}`,
    [metadata],
    now,
  )[0];
  assert.equal(b.askSize, 2);
  assert.equal(b.bidSize, 3);
  assert.equal(
    realtimeKey({ currency: 'USD', exchange: 'NYSE', brokerSymbol: 'ABC' }),
    'DNYSABC',
  );
});
void test('tick aggregation ignores duplicates and refuses incomplete/reconnected minute bars', () => {
  const b = createRealtimeBuffer();
  const ingest = (clock, volume) => {
    const n = Date.parse(
      `2026-10-06T${clock.slice(0, 2)}:${clock.slice(2, 4)}:${clock.slice(4, 6)}+09:00`,
    );
    const tick = parseKisRealtime(
      domesticFrame({ clock, volume, amount: volume * 997 }),
      [metadata],
      n,
    )[0];
    b.ingest(tick);
  };
  // 10:59:59 KST then a complete 11:00 minute; every tick at most ten seconds apart.
  ingest('105959', 1000);
  for (let i = 0; i <= 5; i++)
    ingest(`1100${String(i * 10).padStart(2, '0')}`, 1001 + i);
  ingest('110050', 1006);
  ingest('110100', 1007);
  const bars = b.snapshot([metadata], Date.parse('2026-10-06T02:01:01Z'))[0]
    .bars;
  assert.equal(bars.length, 1);
  assert.equal(bars[0].volume, 6);
});

void test('REST hydration starts a new session without a WebSocket tick and clears previous-session quotes', () => {
  const buffer = createRealtimeBuffer();
  const previous = Date.parse('2026-10-06T00:07:05Z');
  const current = previous + 86_400_000;
  const bar = (at, price) => ({
    at: new Date(at).toISOString(),
    open: price,
    high: price,
    low: price,
    close: price,
    volume: 100,
  });
  const oldBar = bar(previous - 125_000, 1000);
  const newBar = bar(current - 125_000, 2000);
  buffer.mergeBars(metadata.symbol, [oldBar], previous);
  buffer.ingest({
    ...metadata,
    kind: 'book',
    at: new Date(previous).toISOString(),
    bid: 999,
    ask: 1001,
    bidSize: 2,
    askSize: 2,
  });
  buffer.fallbackQuote({
    symbol: metadata.symbol,
    price: 1000,
    at: new Date(previous).toISOString(),
    provider: 'KIS paper REST',
  });
  buffer.mergeBars(
    metadata.symbol,
    [oldBar, newBar, bar(current, 3000)],
    current,
  );
  const snapshot = buffer.snapshot([metadata], current)[0];
  assert.deepEqual(
    snapshot.bars.map((b) => b.at),
    [newBar.at],
  );
  assert.equal(snapshot.bars[0].close, 2000);
  assert.equal(snapshot.at, null);
  assert.equal(snapshot.price, null);
  assert.equal(snapshot.bookAt, null);
});

function orderPool(s) {
  const pool = {
    state: structuredClone(s),
    async connect() {
      let backup,
        inTransaction = false;
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN') {
            inTransaction = true;
            backup = structuredClone(pool.state);
            return { rows: [] };
          }
          if (sql === 'ROLLBACK') {
            inTransaction = false;
            pool.state = backup;
            return { rows: [] };
          }
          if (sql === 'COMMIT') {
            inTransaction = false;
            return { rows: [] };
          }
          if (sql.includes('pg_advisory_unlock')) {
            assert.equal(
              inTransaction,
              false,
              'finish recording the response before releasing the operation lock',
            );
            return { rows: [] };
          }
          if (sql.includes('pg_try_advisory_lock'))
            return { rows: [{ locked: true }] };
          if (
            sql.startsWith('SELECT payload') ||
            sql.startsWith('SELECT COALESCE')
          )
            return { rows: [{ payload: structuredClone(pool.state) }] };
          if (sql.startsWith('INSERT INTO intraday_broker_'))
            return { rows: [] };
          if (sql.startsWith('UPDATE paper_trading_sessions')) {
            pool.state = { ...pool.state, ...JSON.parse(values[0]) };
            return { rows: [] };
          }
          throw new Error(sql);
        },
        release() {
          assert.equal(
            inTransaction,
            false,
            'do not return a client with an unfinished ledger transaction',
          );
        },
      };
    },
  };
  return pool;
}

void test('intraday runner persists submitting before one POST and a repeated run cannot resubmit', async () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  const pool = orderPool(s);
  let posts = 0,
    quotes = 0;
  const adapter = {
    environment: 'paper',
    getMarketStatus: async () => ({ verified: true, open: true }),
    getQuote: async () => ({
      symbol: metadata.symbol,
      brokerSymbol: '123456',
      market: 'KR',
      exchange: 'KRX',
      currency: 'KRW',
      price: 1000,
      at: iso(now),
      approvedForPaper: true,
      referencePrice: 1000,
      tickSize: 1,
      executionPolicy: 'intraday-book',
      bid: quotes === 0 ? 1004 : 999,
      ask: ++quotes === 1 ? 1005 : 1001,
      bookAt: iso(now),
      askSize: 10,
      bidSize: 10,
    }),
    getAccount: async () => ({}),
    submitOrder: async (order) => {
      posts++;
      assert.equal(pool.state.brokerPaper.orders[0].state, 'submitting');
      return {
        brokerOrderId: 'paper-1',
        brokerOrgNo: '91234',
        market: order.market,
        exchange: order.exchange,
      };
    },
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
  const run = createBrokerPaperOrderRunner(pool, adapter, { now: () => now });
  const rejected = await run();
  assert.equal(rejected.kind, 'not_submitted');
  assert.equal(posts, 0);
  assert.equal(
    pool.state.brokerPaper.intraday.trades[0].executionDecision.stage,
    'submission_precondition',
  );
  assert.deepEqual(
    pool.state.brokerPaper.intraday.trades[0].executionDecision.reasons,
    ['ask_above_entry_ceiling'],
  );
  assert.equal(
    pool.state.brokerPaper.intraday.trades[0].executionDecision.diagnostics.ask,
    1005,
  );
  await run();
  await run();
  assert.equal(posts, 1);
  assert.equal(pool.state.brokerPaper.orders[0].state, 'accepted');
  assert.equal(pool.state.brokerPaper.intraday.trades[0].filledAt, undefined);
});

void test('one connecting paper socket survives repeated ticks and reconnects only after bounded backoff', async () => {
  let at = now,
    authorizations = 0;
  const sockets = [];
  class Socket extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      assert.equal(url, 'ws://ops.koreainvestment.com:31000');
      sockets.push(this);
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
    send() {}
  }
  const client = createKisRealtimeClient({
    adapter: {
      getRealtimeApproval: async () => {
        authorizations++;
        return 'test-secret';
      },
    },
    WebSocketImpl: Socket,
    now: () => at,
    onTick: () => {},
  });
  await client.update([]);
  await client.update([]);
  assert.equal(sockets.length, 1);
  at += 16_000;
  await client.update([]);
  assert.equal(client.status().errorCode, 'KIS_WS_CONNECT_TIMEOUT');
  await client.update([]);
  assert.equal(sockets.length, 1);
  at += 7_000;
  await client.update([]);
  assert.equal(sockets.length, 2);
  assert.equal(authorizations, 2);
  assert.ok(!JSON.stringify(client.status()).includes('test-secret'));
  client.stop();
});

void test('socket errors re-entering close cannot recurse, duplicate backoff or affect the next connection', async () => {
  let at = now;
  const sockets = [];
  class Socket {
    readyState = 0;
    closes = 0;
    listeners = new Map();
    constructor() {
      sockets.push(this);
    }
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }
    emit(type) {
      this.listeners.get(type)?.();
    }
    send() {}
    close() {
      this.closes++;
      if (this.closes > 3) throw new Error('recursive socket close');
      this.emit('error');
      this.readyState = 3;
      this.emit('close');
    }
  }
  const client = createKisRealtimeClient({
    adapter: { getRealtimeApproval: async () => 'fixture' },
    WebSocketImpl: Socket,
    now: () => at,
    onTick: () => {},
  });
  await client.update([]);
  assert.doesNotThrow(() => sockets[0].emit('error'));
  assert.equal(sockets[0].closes, 1);
  assert.equal(client.status().state, 'disconnected');
  assert.equal(client.status().reconnects, 1);
  await client.update([]);
  assert.equal(sockets.length, 1);
  at += 7000;
  await client.update([]);
  assert.equal(sockets.length, 2);
  sockets[1].readyState = 1;
  sockets[1].emit('open');
  sockets[0].emit('error');
  sockets[0].emit('close');
  assert.equal(client.status().state, 'connected');
  assert.equal(client.status().reconnects, 1);
  client.stop();
  assert.equal(sockets[1].closes, 1);
  assert.equal(
    client.status().reconnects,
    1,
    'shutdown is not a reconnect failure',
  );
});

void test('market reference requires a continuous five-minute window and preserves daily change', () => {
  const b = createRealtimeBuffer(),
    base = Date.parse('2026-10-06T00:05:00Z');
  for (let i = 0; i <= 30; i++) {
    const at = base + i * 10_000,
      clock = new Date(at + 9 * 3_600_000)
        .toISOString()
        .slice(11, 19)
        .replaceAll(':', '');
    const f = Array(30).fill('0');
    f[0] = '1001';
    f[1] = clock;
    f[2] = String(1000 - i / 6);
    f[9] = '-1';
    const tick = parseKisRealtime(
      `0|H0UPCNT0|001|${f.join('^')}`,
      INTRADAY_REFERENCES,
      at,
    )[0];
    assert.ok(tick);
    b.ingest(tick);
  }
  const ref = b.references(base + 300_000)['^KQ11'];
  assert.ok(Math.abs(ref.return5Pct + 0.5) < 0.0001);
  assert.equal(ref.dayChangePct, -1);
  assert.equal(b.references(base + 320_000)['^KQ11'].return5Pct, null);
});

void test('expired broker candidates are immutable across idle ticks and closed-market work slows down', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  syncBrokerIntraday(s, now + 61_000);
  const before = JSON.stringify(s.brokerPaper.intraday.trades);
  for (let i = 0; i < 12; i++) syncBrokerIntraday(s, now + 70_000 + i * 5000);
  assert.equal(JSON.stringify(s.brokerPaper.intraday.trades), before);
  assert.equal(intradayCadenceMs(now), 5000);
  assert.equal(intradayCadenceMs(Date.parse('2026-10-07T10:00:00Z')), 60_000);
});

void test('waiting candidates do not occupy real account slots; unaffordable candidates cannot starve a feasible one', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const expensive = s.brokerPaper.intraday.trades[0];
  const cheap = structuredClone(expensive);
  Object.assign(cheap, {
    id: expensive.id + ':second',
    sourceObservationId: expensive.sourceObservationId + ':second',
    symbol: '999999.KQ',
    instrument: { ...expensive.instrument, symbol: '999999.KQ' },
  });
  s.brokerPaper.intraday.trades.push(cheap);
  s.intraday.candidates.push({ ...asset(), symbol: cheap.symbol });
  s.intraday.quotes[cheap.symbol] = { ...asset(), symbol: cheap.symbol };
  s.brokerPaper.observations['paper-krw'].positions = [
    { symbol: '005930', quantity: 1 },
  ];
  assert.equal(
    brokerIntradayEntryEligible(
      s,
      expensive,
      s.intraday.quotes[expensive.symbol],
      now,
    ),
    true,
  );
  assert.equal(
    brokerIntradayEntryEligible(s, cheap, s.intraday.quotes[cheap.symbol], now),
    true,
  );
  Object.assign(expensive.plan, {
    entryPrice: 100100,
    stopPrice: 98900,
    targetPrice: 102500,
    riskPerShare: 1700,
  });
  Object.assign(s.intraday.quotes[expensive.symbol], {
    price: 100000,
    bid: 99900,
    ask: 100000,
  });
  const operation = selectBrokerPaperOperation(s, now);
  assert.equal(operation.tradeId, cheap.id);
  assert.ok(
    s.brokerPaper.intraday.executionDecisions
      .find((d) => d.id === expensive.sourceObservationId)
      .reasons.includes('one_share_allocation_budget'),
  );
  s.brokerPaper.observations['paper-krw'].positions = [
    { symbol: cheap.symbol.slice(0, 6), quantity: 1 },
  ];
  assert.equal(
    brokerIntradayEntryEligible(s, cheap, s.intraday.quotes[cheap.symbol], now),
    false,
  );
});

void test('free live subscriptions prioritize affordable paper candidates without removing expensive research candidates', () => {
  const s = ready();
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...metadata,
    symbol: String(100000 + i) + '.KQ',
    price: i < 18 ? 100000 : 1000,
    tradingValue: 1e10 - i * 1000,
  }));
  const watch = rotateIntradayWatch(s, { checkedAt: iso(now), rows }, now);
  assert.equal(watch.length, 12);
  assert.ok(watch.every((a) => a.price === 1000));
  assert.equal(s.intraday.candidates.length, 30);
  assert.equal(s.intraday.watchSelectionPolicy, 'paper-affordable-watch-v1');
  const again = rotateIntradayWatch(
    s,
    { checkedAt: iso(now + 121000), rows },
    now + 121000,
  );
  assert.ok(again.every((a) => a.price === 1000));
});

void test('US account failures cannot block a healthy domestic intent, while failed and stale domestic accounts remain blocked', () => {
  const s = ready(),
    b = s.brokerPaper;
  configureBrokerPaper(
    b,
    {
      accounts: {
        'paper-krw': {
          readReady: true,
          marketDataReady: true,
          checkedAt: iso(now),
        },
      },
    },
    now,
  );
  for (const at of [now + 1, now + 2])
    configureBrokerPaper(
      b,
      {
        accounts: {
          'paper-usd': {
            readReady: false,
            marketDataReady: true,
            checkedAt: iso(at),
            errorCode: 'BROKER_ACCOUNT_DEADLINE',
            stage: 'balance',
          },
        },
      },
      at,
    );
  assert.equal(b.killSwitches.system?.active ?? false, false);
  assert.equal(b.killSwitches.accounts['paper-usd'].active, true);
  assert.deepEqual(
    submissionBlockers(b, {
      accountId: 'paper-krw',
      strategyId: 'intraday-vwap-reclaim',
    }),
    [],
  );
  assert.ok(
    submissionBlockers(b, {
      accountId: 'paper-usd',
      strategyId: 'intraday-vwap-reclaim',
    }).length,
  );
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const op = selectBrokerPaperOperation(s, now);
  assert.equal(op.leg, 'entry');
  assert.equal(op.accountId, 'paper-krw');
  b.observations['paper-krw'].observedAt = iso(now - 121000);
  assert.equal(selectBrokerPaperOperation(s, now), null);
  b.observations['paper-krw'].observedAt = iso(now);
  engageKillSwitch(
    b,
    { scope: 'system', actor: 'operator', reason: 'manual stop' },
    now,
  );
  assert.equal(selectBrokerPaperOperation(s, now), null);
});

void test('separate account deadlines retain KR success and diagnose a delayed US balance without a global stop', async () => {
  const b = ready().brokerPaper;
  const adapter = {
    id: 'fixture',
    health: async () => ({ ok: true }),
    getQuote: async () => ({ price: 1000 }),
  };
  const runner = createBrokerAccountRunner({}, adapter, {
    readState: async () => null,
    submissionEnabled: true,
    timeoutFor: (t) => (t.market === 'KR' ? 200 : 35),
    cadenceFor: () => 100000,
    update: async (_p, patch, at) => configureBrokerPaper(b, patch, at),
    refresh: async (_p, _a, _at, o) => {
      o.onStep('balance');
      if (o.accounts[0].market === 'US')
        await new Promise((_resolve, reject) => {
          o.signal.addEventListener('abort', () => reject(o.signal.reason), {
            once: true,
          });
        });
    },
  });
  runner();
  await runner.settled();
  runner.stop();
  assert.equal(b.readiness.accounts['paper-krw'].readReady, true);
  assert.equal(b.readiness.accounts['paper-usd'].readReady, false);
  assert.equal(
    b.readiness.accounts['paper-usd'].errorCode,
    'BROKER_ACCOUNT_DEADLINE',
  );
  assert.equal(b.readiness.accounts['paper-usd'].stage, 'balance');
  assert.equal(b.killSwitches.system?.active ?? false, false);
  assert.equal(runner.busy(), false);
});

void test('legacy global transport stops recover with fresh KR evidence while stale failed USD remains durably isolated', () => {
  const b = stoppedRecoveryBook();
  b.killSwitches.system.reason =
    'broker paper 계좌 읽기가 2회 연속 중단됐습니다.';
  Object.assign(b.killSwitches.system.diagnostics, {
    accountReadReady: false,
    accountErrorCode: 'KIS_TRANSPORT',
  });
  for (const delta of [10000, 40000, 70000]) {
    const at = now + delta;
    configureBrokerPaper(
      b,
      {
        checkedAt: iso(at),
        accounts: {
          'paper-krw': {
            readReady: true,
            marketDataReady: true,
            checkedAt: iso(at),
          },
          'paper-usd': {
            readReady: false,
            marketDataReady: true,
            checkedAt: iso(at),
            errorCode: 'BROKER_ACCOUNT_DEADLINE',
          },
        },
      },
      at,
    );
    b.observations['paper-krw'].observedAt = iso(at);
    b.observations['paper-usd'].observedAt = iso(now - 300000);
    recoverBrokerPaperExperiment(b, at);
  }
  assert.equal(b.killSwitches.system.active, false);
  assert.equal(b.killSwitches.accounts['paper-usd'].active, true);
  assert.equal(b.killSwitches.accounts['paper-krw'].active, false);
});

function stoppedRecoveryBook() {
  const b = ready().brokerPaper;
  b.observations['paper-usd'] = {
    ...structuredClone(b.observations['paper-krw']),
    accountId: 'paper-usd',
    currency: 'USD',
    market: 'US',
  };
  b.accountBaselines['paper-usd'] = {
    ...structuredClone(b.accountBaselines['paper-krw']),
    accountId: 'paper-usd',
  };
  b.reconciliation['paper-usd'] = {
    status: 'blocked',
    differences: [{ kind: 'cash', amount: 5.95 }],
  };
  engageKillSwitch(
    b,
    {
      scope: 'account',
      id: 'paper-usd',
      actor: 'system',
      reason: '계좌 대사 불일치 1건',
    },
    now,
  );
  engageKillSwitch(
    b,
    {
      scope: 'account',
      id: 'paper-krw',
      actor: 'system',
      reason: '계좌 대사 불일치 1건',
    },
    now,
  );
  configureBrokerPaper(b, { brokerConnected: false }, now);
  configureBrokerPaper(b, { brokerConnected: true }, now + 1);
  return b;
}
function recoverySample(b, at) {
  b.readiness.checkedAt = iso(at);
  for (const o of Object.values(b.observations)) o.observedAt = iso(at);
  return recoverBrokerPaperExperiment(b, at);
}
void test('paper transport recovers after three independent healthy samples while USD mismatch remains blocked', () => {
  const b = stoppedRecoveryBook(),
    before = JSON.stringify(b.accountBaselines);
  assert.deepEqual(recoverySample(b, now + 10_000), []);
  assert.deepEqual(recoverBrokerPaperExperiment(b, now + 15_000), []);
  assert.deepEqual(recoverySample(b, now + 40_000), []);
  const restored = JSON.parse(JSON.stringify(b));
  assert.deepEqual(recoverySample(restored, now + 70_000), [
    'system',
    'paper-krw',
  ]);
  assert.equal(restored.killSwitches.system.active, false);
  assert.equal(restored.killSwitches.accounts['paper-krw'].active, false);
  assert.equal(restored.killSwitches.accounts['paper-usd'].active, true);
  assert.equal(restored.reconciliation['paper-usd'].status, 'blocked');
  assert.equal(JSON.stringify(restored.accountBaselines), before);
});
void test('recovery never clears ambiguous submissions, operator stops, loss stops, stale evidence or live mode', () => {
  for (const mutation of [
    (b) => b.orders.push({ state: 'unknown', accountId: 'paper-krw' }),
    (b) => b.orders.push({ state: 'submitting', accountId: 'paper-krw' }),
    (b) => (b.killSwitches.system.actor = 'operator'),
    (b) => (b.killSwitches.system.reason = 'daily loss budget'),
    (b) => (b.liveExecution = true),
    (b) => (b.environment = 'live'),
  ]) {
    const b = stoppedRecoveryBook();
    mutation(b);
    for (const offset of [10_000, 40_000, 70_000, 100_000])
      recoverySample(b, now + offset);
    assert.equal(b.killSwitches.system.active, true);
  }
  const b = stoppedRecoveryBook();
  recoverySample(b, now + 10_000);
  b.readiness.brokerConnected = false;
  recoverySample(b, now + 40_000);
  b.readiness.brokerConnected = true;
  recoverySample(b, now + 70_000);
  recoverySample(b, now + 100_000);
  assert.equal(b.killSwitches.system.active, true);
  recoverBrokerPaperExperiment(b, now + 300_000);
  assert.equal(b.intraday.recovery.samples.system.count, 0);
});

void test('account-read and market-data transport stops recover while the discrepant USD account stays isolated', () => {
  for (const [reason, diagnostics] of [
    [
      'broker paper 계좌 읽기가 2회 연속 중단됐습니다.',
      { accountReadReady: false, accountErrorCode: 'KIS_TRANSPORT' },
    ],
    [
      '승인된 거래용 시세가 중단됐습니다.',
      { approvedMarketData: false, marketDataErrorCode: 'KIS_HTTP_ERROR' },
    ],
  ]) {
    const b = stoppedRecoveryBook();
    Object.assign(b.killSwitches.system, {
      reason,
      diagnostics: { ...b.readiness, ...diagnostics },
    });
    for (const offset of [10_000, 40_000, 70_000])
      recoverySample(b, now + offset);
    assert.equal(b.killSwitches.system.active, false);
    assert.equal(b.killSwitches.accounts['paper-usd'].active, true);
    assert.equal(b.reconciliation['paper-usd'].status, 'blocked');
  }
  for (const code of [
    'KIS_CASH_UNKNOWN',
    'KIS_CONFIGURATION_INVALID',
    '90020000',
  ]) {
    const b = stoppedRecoveryBook();
    Object.assign(b.killSwitches.system, {
      reason: 'broker paper 계좌 읽기가 2회 연속 중단됐습니다.',
      diagnostics: { accountReadReady: false, accountErrorCode: code },
    });
    for (const offset of [10_000, 40_000, 70_000])
      recoverySample(b, now + offset);
    assert.equal(b.killSwitches.system.active, true);
  }
});

void test('a low-price candidate with an invalid stop or stale account records the actual reason and preserves its history', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0];
  s.brokerPaper.observations['paper-krw'].observedAt = iso(now - 121_000);
  assert.equal(selectBrokerPaperOperation(s, now), null);
  assert.ok(t.executionDecision.reasons.includes('account_observation_stale'));
  s.brokerPaper.observations['paper-krw'].observedAt = iso(now);
  t.plan.stopPrice = 1001.1;
  assert.equal(selectBrokerPaperOperation(s, now), null);
  assert.ok(t.executionDecision.reasons.includes('entry_below_stop'));
  assert.ok(
    t.executionDecision.diagnostics.invalidReasons.includes(
      'invalid_risk_plan',
    ),
  );
  assert.ok(
    t.executionDecision.history.some((d) =>
      d.reasons.includes('account_observation_stale'),
    ),
  );
  syncBrokerIntraday(s, now + 61_000);
  assert.equal(t.executionDecision.stage, 'expired');
  assert.ok(
    t.executionDecision.history.some((d) =>
      d.reasons.includes('entry_below_stop'),
    ),
  );
});

void test('an expired read-only preflight cannot POST even if the provider ignores abort and returns late', async () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  s.brokerPaper.intraday.trades[0].expiresAt = iso(now + 25);
  const pool = orderPool(s);
  let release,
    posts = 0,
    quotes = 0;
  const held = new Promise((r) => {
    release = r;
  });
  const adapter = {
    environment: 'paper',
    getMarketStatus: async (input) => {
      assert.equal(input.priority, 10);
      await held;
      return { verified: true, open: true };
    },
    getQuote: async () => {
      quotes++;
      return {};
    },
    getAccount: async () => ({}),
    submitOrder: async () => {
      posts++;
      return {};
    },
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
  const result = await createBrokerPaperOrderRunner(pool, adapter, {
    now: () => now,
  })();
  assert.equal(result.reason, 'BROKER_ORDER_READ_DEADLINE');
  assert.equal(
    pool.state.brokerPaper.intraday.trades[0].executionDecision.stage,
    'preflight_timeout',
  );
  assert.equal(pool.state.brokerPaper.orders.length, 0);
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(quotes, 0);
  assert.equal(posts, 0);
});

void test('a candidate changed during quote retrieval records the reselection failure without creating an order', async () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const pool = orderPool(s);
  const adapter = {
    environment: 'paper',
    getMarketStatus: async () => ({ verified: true, open: true }),
    getQuote: async () => {
      pool.state.brokerPaper.intraday.trades[0].expiresAt = iso(now - 1);
      return {};
    },
    getAccount: async () => ({}),
    submitOrder: async () => {
      assert.fail('expired candidate must never POST');
    },
    cancelOrder: async () => ({}),
    getOrderByClientId: async () => ({}),
    listOpenOrders: async () => [],
    listExecutions: async () => [],
    health: async () => ({ ok: true }),
  };
  const result = await createBrokerPaperOrderRunner(pool, adapter, {
    now: () => now,
  })();
  assert.equal(result.reason, 'fresh_signal_selection_changed');
  assert.equal(
    pool.state.brokerPaper.intraday.trades[0].executionDecision.stage,
    'selection_changed',
  );
  assert.equal(pool.state.brokerPaper.orders.length, 0);
});

void test('US holdings, pending budget evidence and recoverable stops refresh in time for fresh-account and recovery checks even while the market is closed', () => {
  const target = { accountId: 'paper-usd', market: 'US' };
  const closed = Date.parse('2026-10-13T07:00:00Z');
  assert.equal(brokerAccountCadenceMs(target, closed, {}), 300_000);
  for (const book of [
    { observations: { 'paper-usd': { positions: [{ quantity: 1 }] } } },
    { orders: [{ accountId: 'paper-usd', state: 'accepted' }] },
    { paperBudgetReviews: { 'paper-usd': { candidate: { count: 1 } } } },
    {
      killSwitches: {
        accounts: {
          'paper-usd': {
            active: true,
            actor: 'system',
            scope: 'account',
            reason: '계좌 대사 불일치 1건',
          },
        },
      },
    },
  ])
    assert.equal(brokerAccountCadenceMs(target, closed, book), 60_000);
  assert.equal(
    brokerAccountCadenceMs(target, closed, {
      killSwitches: {
        accounts: {
          'paper-usd': {
            active: true,
            actor: 'operator',
            reason: 'manual stop',
          },
        },
      },
    }),
    300_000,
  );
});

void test('a recoverable global connection stop temporarily accelerates idle US evidence, and a released stop restores the idle cadence', () => {
  const target = { accountId: 'paper-usd', market: 'US' },
    at = Date.parse('2026-10-13T07:00:00Z');
  const book = {
    killSwitches: {
      system: {
        active: true,
        scope: 'system',
        actor: 'system',
        reason: 'broker paper 연결이 끊겼습니다.',
        diagnostics: { brokerConnected: false },
      },
    },
  };
  assert.equal(brokerAccountCadenceMs(target, at, book), 60_000);
  book.killSwitches.system.active = false;
  assert.equal(brokerAccountCadenceMs(target, at, book), 300_000);
});

void test('ORB and EMA pullback become one-share domestic broker intents under the existing shared risk and exposure limits', () => {
  for (const strategyId of ['intraday-orb', 'intraday-ema-pullback']) {
    const at = Date.parse(
      strategyId === 'intraday-orb'
        ? '2026-10-06T00:12:05Z'
        : '2026-10-06T00:21:05Z',
    );
    const ema = strategyId === 'intraday-ema-pullback';
    const bars = Array.from({ length: ema ? 21 : 12 }, (_, i) => ({
      at: iso(Date.parse('2026-10-06T00:00:00Z') + i * 60000),
      open: ema ? 999 + i : i === 11 ? 997 : 994,
      high: ema ? 1001 + i : i === 11 ? 1002 : 998,
      low: ema ? 998 + i : i === 11 ? 997 : 985,
      close: ema ? 1000 + i : i === 11 ? 1000 : i === 10 ? 997 : 995,
      volume: !ema && i === 11 ? 200000 : 100000,
      exactVwap: 990,
    }));
    if (ema) {
      Object.assign(bars[19], {
        open: 1018,
        low: 1010,
        high: 1020,
        close: 1018,
      });
      Object.assign(bars[20], {
        open: 1018,
        low: 1018,
        high: 1021,
        close: 1020,
        volume: 200000,
      });
    }
    const price = ema ? 1020 : 1000,
      a = asset({
        price,
        bid: price - 1,
        ask: price + 1,
        at: iso(at),
        bookAt: iso(at),
        bars,
      });
    const s = ready();
    s.brokerPaper.observations['paper-krw'].observedAt = iso(at);
    s.brokerPaper.readiness.checkedAt = iso(at);
    s.intraday.references['^KQ11'].at = iso(at);
    advanceIntraday(s, [a], at);
    syncBrokerIntraday(s, at);
    assert.equal(s.brokerPaper.intraday.trades.length, 1);
    assert.equal(s.brokerPaper.intraday.trades[0].strategyId, strategyId);
    const operation = selectBrokerPaperOperation(s, at);
    assert.equal(operation.leg, 'entry');
    const intent = buildBrokerPaperIntent(
      s,
      operation,
      {
        ...a,
        brokerSymbol: '123456',
        approvedForPaper: true,
        tickSize: 1,
        executionPolicy: 'intraday-book',
      },
      at,
    );
    assert.equal(intent.quantity, 1);
    assert.equal(intent.strategyId, strategyId);
    assert.equal(s.brokerPaper.intraday.config.maxPositions, 2);
    const t = s.brokerPaper.intraday.trades[0];
    t.strategyId = 'intraday-range-reversion';
    assert.equal(
      brokerIntradayEntryEligible(s, t, a, at),
      false,
      'research-only hypotheses never authorize orders',
    );
  }
});

void test('strategy rollout preserves old fills and funding, expires obsolete unsubmitted candidates, and never reopens old signals', () => {
  const s = ready(),
    b = s.brokerPaper;
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const old = structuredClone(b.intraday.trades[0]);
  b.intraday.policyVersion = 'old-policy';
  b.intraday.configurationKey = 'old-config';
  old.policyVersion = 'old-policy';
  old.configurationKey = 'old-config';
  b.intraday.trades = [old];
  const protectedLedger = JSON.stringify([
    b.orders,
    b.executions,
    b.accountBaselines,
    b.baselineCorrections,
  ]);
  const capital = b.intraday.budgets.KRW.capital;
  syncBrokerIntraday(s, now + 1000);
  assert.equal(b.intraday.trades[0].status, 'expired');
  assert.equal(b.intraday.trades.length, 1);
  assert.equal(
    JSON.stringify([
      b.orders,
      b.executions,
      b.accountBaselines,
      b.baselineCorrections,
    ]),
    protectedLedger,
  );
  assert.equal(b.intraday.budgets.KRW.capital, capital);
  syncBrokerIntraday(s, now + 2000);
  assert.equal(b.intraday.trades.length, 1);
  assert.equal(
    b.audit.filter((r) => r.type === 'broker_intraday_strategies_updated')
      .length,
    1,
  );
});

void test('broker preflight rejects cost-dominated relaxed signals and rechecks changed executable quotes', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0];
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), true);
  const original = structuredClone(t.plan);
  t.plan.targetPrice = t.plan.entryPrice + 1;
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
  t.plan = original;
  assert.equal(
    brokerIntradayEntryEligible(s, t, asset({ ask: 1020, bid: 1019 }), now),
    false,
  );
  t.plan.cost.feeBps = NaN;
  assert.equal(brokerIntradayEntryEligible(s, t, asset(), now), false);
});

void test('new policy confines VWAP exits to reclaim and requires recent completed bars while retaining legacy exits', () => {
  for (const [strategyId, legacy, stale, unfinished, expected] of [
    ['intraday-vwap-reclaim', false, false, false, true],
    ['intraday-ema-pullback', false, false, false, false],
    ['intraday-orb', false, false, false, false],
    ['intraday-ema-pullback', true, false, false, true],
    ['intraday-vwap-reclaim', false, true, false, false],
    ['intraday-vwap-reclaim', false, false, true, false],
  ]) {
    const s = ready();
    advanceIntraday(s, [asset()], now);
    syncBrokerIntraday(s, now);
    const t = s.brokerPaper.intraday.trades[0];
    t.strategyId = strategyId;
    if (legacy) {
      t.policyVersion = 'dynamic-intraday-multi-v2';
      delete t.exitPolicy;
    }
    t.filledAt = iso(now);
    t.entryPrice = 1000;
    const at = now + 5 * 60000;
    s.brokerPaper.orders.push({
      sourceTradeId: t.id,
      leg: 'entry',
      state: 'filled',
      filledQuantity: 1,
    });
    const last =
      Math.floor(at / 60000) * 60000 -
      (unfinished ? 0 : stale ? 180000 : 60000);
    s.intraday.quotes[t.symbol] = asset({
      at: iso(at),
      price: 1000,
      bars: [last - 60000, last].map((b) => ({
        at: iso(b),
        close: 1000,
        exactVwap: 1005,
      })),
    });
    syncBrokerIntraday(s, at);
    assert.equal(
      t.outcome.exitKind === 'vwap_exit',
      expected,
      JSON.stringify({ strategyId, legacy, stale, unfinished }),
    );
    if (!expected) {
      s.intraday.quotes[t.symbol].price = t.plan.stopPrice - 1;
      syncBrokerIntraday(s, at);
      assert.equal(t.outcome.exitKind, 'stop');
    }
  }
});

void test('broker entry preserves the signal target when executable entry is repriced', () => {
  const s = ready();
  const rows = advanceIntraday(s, [asset()], now);
  const signal = rows.find((row) => row.variant === 'relaxed');
  syncBrokerIntraday(s, now);
  const trade = s.brokerPaper.intraday.trades[0];
  assert.ok(trade.plan.entryPrice > signal.plan.entryPrice);
  assert.equal(trade.plan.targetPrice, signal.plan.targetPrice);
  assert.equal(trade.signalEvidence.triggerPrice, signal.vwap);
  assert.equal(
    trade.signalEvidence.completedClose,
    signal.features.completedClose,
  );
  assert.deepEqual(trade.signalEvidence.plan, signal.plan);
  signal.features.completedClose = 999999;
  signal.plan.targetPrice = 999999;
  assert.notEqual(trade.signalEvidence.completedClose, 999999);
  assert.notEqual(trade.plan.targetPrice, 999999);
  const saved = structuredClone(s);
  assert.deepEqual(
    saved.brokerPaper.intraday.trades[0].signalEvidence,
    trade.signalEvidence,
  );
  assert.deepEqual(
    trade.executionDecision.signalEvidence,
    trade.signalEvidence,
  );
});

void test('a reclaimed level must still hold at selection and the final executable quote', () => {
  const s = ready();
  const a = asset({
    bars: asset().bars.map((b) => ({ ...b, exactVwap: 999 })),
  });
  advanceIntraday(s, [a], now);
  syncBrokerIntraday(s, now);
  const trade = s.brokerPaper.intraday.trades[0];
  const operation = selectBrokerPaperOperation(s, now);
  assert.ok(trade);
  assert.equal(brokerIntradayEntryEligible(s, trade, a, now), true);
  const failed = { ...a, price: 999, bid: 999, ask: 1000 };
  assert.equal(brokerIntradayEntryEligible(s, trade, failed, now), false);
  assert.throws(
    () =>
      buildBrokerPaperIntent(
        s,
        operation,
        {
          ...failed,
          brokerSymbol: '123456',
          approvedForPaper: true,
          tickSize: 1,
          executionPolicy: 'intraday-book',
        },
        now,
      ),
    (error) => error.reasons.includes('signal_trigger_invalidated'),
  );
  delete trade.signalEvidence;
  assert.equal(brokerIntradayEntryEligible(s, trade, a, now), false);
});

void test('completed signals cannot be issued or reused from an older minute', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const trade = s.brokerPaper.intraday.trades[0];
  trade.signalEvidence = { ...trade.signalEvidence, barAt: iso(now - 120_000) };
  assert.equal(brokerIntradayEntryEligible(s, trade, asset(), now), false);
  assert.equal(
    intradaySetup(asset({ at: iso(now + 60_000) }), now + 60_000),
    null,
  );
});

void test('v3 held EMA positions retain their strategy-specific exit after a later rollout', () => {
  const s = ready();
  advanceIntraday(s, [asset()], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0];
  t.policyVersion = 'dynamic-intraday-multi-v3';
  delete t.exitPolicy;
  t.strategyId = 'intraday-ema-pullback';
  t.filledAt = iso(now);
  const at = now + 5 * 60_000;
  s.brokerPaper.orders.push({
    sourceTradeId: t.id,
    leg: 'entry',
    state: 'filled',
    filledQuantity: 1,
  });
  const last = Math.floor(at / 60_000) * 60_000 - 60_000;
  s.intraday.quotes[t.symbol] = asset({
    at: iso(at),
    price: 1000,
    bars: [last - 60_000, last].map((b) => ({
      at: iso(b),
      close: 1000,
      exactVwap: 1005,
    })),
  });
  syncBrokerIntraday(s, at);
  assert.equal(t.status, 'open');
  assert.equal(t.outcome.exitKind, undefined);
});

void test('a higher executable entry cannot enlarge its target to bypass the cost gate', () => {
  const s = ready();
  const a = asset({ bars: asset().bars.map((b) => ({ ...b, low: 991 })) });
  const rows = advanceIntraday(s, [a], now);
  syncBrokerIntraday(s, now);
  const t = s.brokerPaper.intraday.trades[0];
  assert.ok(t);
  assert.equal(t.plan.targetPrice, rows[0].plan.targetPrice);
  assert.equal(brokerIntradayEntryEligible(s, t, a, now), true);
  assert.equal(
    brokerIntradayEntryEligible(s, t, { ...a, bid: 1001, ask: 1002 }, now),
    false,
  );
});
