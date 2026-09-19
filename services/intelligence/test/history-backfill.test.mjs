import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDailyBars } from '../src/trading/market-data.mjs';
import {
  runBackfill,
  enqueueSymbols,
  createHistoryFetcher,
  isNeverTradable,
} from '../src/trading/history-backfill.mjs';
import {
  saveDailyBars,
  saveListingStatus,
  readSessionDates,
} from '../src/trading/history-store.mjs';

/** Minimal pool double: records SQL and replays queued rows. */
function fakePool(responses = []) {
  const calls = [];
  const queue = [...responses];
  return {
    calls,
    query: async (text, values) => {
      calls.push({ text, values });
      return queue.length ? queue.shift() : { rows: [], rowCount: 0 };
    },
  };
}

const chart = (
  dates,
  { timezone = 'America/New_York', volume = 1000 } = {},
) => ({
  chart: {
    result: [
      {
        meta: { exchangeTimezoneName: timezone },
        timestamp: dates.map((d) =>
          Math.floor(Date.parse(`${d}T18:00:00Z`) / 1000),
        ),
        indicators: {
          quote: [
            {
              open: dates.map(() => 100),
              high: dates.map(() => 102),
              low: dates.map(() => 98),
              close: dates.map((_, i) => 100 + i),
              volume: dates.map(() => volume),
            },
          ],
          adjclose: [{ adjclose: dates.map((_, i) => 100 + i) }],
        },
      },
    ],
  },
});

test('the backfill parses the same completed bars the live engine trades on', async () => {
  const dates = ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17'];
  const payload = chart(dates);
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });
  const fetchHistory = createHistoryFetcher({
    fetchImpl,
    now: () => Date.parse('2026-09-17T18:00:00Z'),
  });
  const bars = await fetchHistory('AAPL');
  // 2026-09-17 is the session in progress in New York, so it is not a bar yet.
  assert.deepEqual(
    bars.map((bar) => bar.date),
    ['2026-09-14', '2026-09-15', '2026-09-16'],
  );
  // Identical to what the live path derives from the same payload.
  const live = parseDailyBars(payload.chart.result[0], {
    timezone: 'America/New_York',
    today: '2026-09-17',
  });
  assert.deepEqual(bars, live);
});

test('a row without volume is not a tradable bar, but an index bar is', async () => {
  const dates = ['2026-09-14', '2026-09-15'];
  const payload = chart(dates, { volume: 0 });
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => payload,
  });
  const at = () => Date.parse('2026-09-16T18:00:00Z');
  assert.equal(
    (await createHistoryFetcher({ fetchImpl, now: at })('AAPL')).length,
    0,
  );
  assert.equal(
    (await createHistoryFetcher({ fetchImpl, now: at })('^GSPC')).length,
    2,
  );
});

test('saving bars is idempotent and carries the trading value the ranking needs', async () => {
  const pool = fakePool([{ rowCount: 2 }]);
  const saved = await saveDailyBars(pool, {
    symbol: 'AAPL',
    currency: 'USD',
    bars: [
      {
        date: '2026-09-14',
        close: 100,
        adjustedClose: 100,
        volume: 5,
        high: 1,
        low: 1,
        open: 1,
      },
      { date: '2026-09-15', close: 110, adjustedClose: 110, volume: 4 },
      { date: '2026-09-16', close: NaN, adjustedClose: 1, volume: 1 },
    ],
  });
  assert.equal(saved, 2);
  const { text, values } = pool.calls[0];
  assert.match(text, /ON CONFLICT \(symbol, session_date\) DO UPDATE/);
  // close x volume is stored so a past cross-section can be ranked directly.
  assert.equal(values[9], 500);
  assert.equal(values[20], 440);
});

test('session dates stay calendar dates instead of shifting through local time', async () => {
  const pool = fakePool([
    {
      rows: [{ session_date: '2022-01-03' }, { session_date: '2022-01-07' }],
    },
  ]);
  const dates = await readSessionDates(pool, {
    from: '2022-01-03',
    to: '2022-01-07',
  });
  assert.deepEqual(dates, ['2022-01-03', '2022-01-07']);
  assert.match(pool.calls[0].text, /session_date::text AS session_date/);
});

test('a run resumes, skips a delisted symbol and never ends on one failure', async () => {
  const claimed = {
    rows: [
      { symbol: 'GOOD', currency: 'USD' },
      { symbol: 'GONE', currency: 'USD' },
      { symbol: 'BAD', currency: 'USD' },
    ],
  };
  const pool = fakePool([claimed]);
  const events = [];
  const totals = await runBackfill(pool, {
    wait: async () => {},
    fetchHistory: async (symbol) => {
      if (symbol === 'GONE') {
        const error = new Error('공급자에 없는 종목');
        error.missing = true;
        throw error;
      }
      if (symbol === 'BAD') throw new Error('시세 공급자 응답 오류 (500)');
      return [
        { date: '2026-09-14', close: 100, adjustedClose: 100, volume: 5 },
      ];
    },
    onProgress: (event) => events.push(event),
  });
  assert.equal(totals.done, 1);
  assert.equal(totals.missing, 1);
  assert.equal(totals.failed, 1);
  assert.deepEqual(
    events.map((event) => event.state),
    ['done', 'skipped', 'failed'],
  );
  // The queue is the source of truth for progress, so the outcomes are written.
  const updates = pool.calls.filter((call) =>
    /UPDATE market_history_backfill/.test(call.text),
  );
  assert.equal(updates.length, 3);
  assert.equal(updates[1].values[1], 'skipped');
});

test('repeated provider throttling stops the run instead of spinning', async () => {
  const pool = fakePool([
    {
      rows: [
        { symbol: 'A', currency: 'USD' },
        { symbol: 'B', currency: 'USD' },
      ],
    },
  ]);
  const waits = [];
  const totals = await runBackfill(pool, {
    maxConsecutiveRateLimits: 2,
    wait: async (ms) => waits.push(ms),
    fetchHistory: async () => {
      const error = new Error('공급자 요청 제한');
      error.rateLimited = true;
      throw error;
    },
  });
  assert.equal(totals.stoppedBy, 'rate-limit');
  assert.equal(totals.done, 0);
  // Backed off once, then gave up rather than looping on a blocked provider.
  assert.equal(waits.length, 1);
  // A throttled symbol keeps its pending state so the next run retries it.
  assert.equal(
    pool.calls.filter((call) =>
      /UPDATE market_history_backfill/.test(call.text),
    ).length,
    0,
  );
});

test('seeding the queue never resets progress already made', async () => {
  const pool = fakePool([{ rowCount: 2 }]);
  await enqueueSymbols(pool, [
    { symbol: 'AAPL', currency: 'USD', market: '미국', name: 'Apple' },
    { symbol: '005930', currency: 'KRW', market: 'KOSPI', name: '삼성전자' },
    { symbol: null, currency: 'USD' },
  ]);
  const { text, values } = pool.calls[0];
  assert.match(text, /ON CONFLICT \(symbol\) DO UPDATE/);
  assert.equal(values.length, 16);
  // Structural skips are decided here; status-based ones stay in the queue.
  assert.equal(values[6], 'pending');
});

test('a full market listing is split under the bind parameter limit', async () => {
  // One listing is far past Postgres' 65535 bind parameters at 4 per row.
  const listing = Array.from({ length: 17_553 }, (_, i) => ({
    symbol: `SYM${i}`,
    currency: 'KRW',
    market: 'KOSPI',
    name: `종목${i}`,
  }));
  const pool = fakePool();
  await enqueueSymbols(pool, listing);
  assert.ok(pool.calls.length > 1, '한 번의 INSERT로 보내면 안 됩니다');
  for (const call of pool.calls) assert.ok(call.values.length <= 65_535);
  assert.equal(
    pool.calls.reduce((sum, call) => sum + call.values.length / 8, 0),
    listing.length,
  );
  const stamped = fakePool();
  await saveListingStatus(stamped, '2026-09-18', listing);
  for (const call of stamped.calls) assert.ok(call.values.length <= 65_535);
  assert.equal(
    stamped.calls.reduce((sum, call) => sum + call.values.length / 7, 0),
    listing.length,
  );
});

test('instrument types that can never trade are skipped, halted names are not', async () => {
  const pool = fakePool();
  await enqueueSymbols(pool, [
    { symbol: 'SPY', currency: 'USD', excludedReason: 'ETF 제외' },
    {
      symbol: 'WRNT',
      currency: 'USD',
      excludedReason: '워런트·우선주·유닛·스팩 등 제외',
    },
    // Halted today, but it may have traded normally for years before that.
    {
      symbol: '000660.KS',
      currency: 'KRW',
      excludedReason: '거래정지·거래 제한',
    },
    { symbol: 'AAPL', currency: 'USD', excludedReason: null },
  ]);
  const states = pool.calls[0].values.filter((_, i) => i % 8 === 6);
  assert.deepEqual(states, ['skipped', 'skipped', 'pending', 'pending']);
  // Reclassification flips in both directions without touching finished work.
  assert.match(pool.calls[0].text, /WHEN EXCLUDED\.state = 'pending'/);
  assert.match(pool.calls[0].text, /ELSE market_history_backfill\.state/);
  assert.equal(isNeverTradable('거래정지·거래 제한'), false);
  assert.equal(isNeverTradable('상장 재무 상태 확인 필요'), false);
  assert.equal(isNeverTradable('ETF 제외'), true);
});

test('deep history asks by dated window and refuses monthly bars before saving', async () => {
  const urls = [];
  const respond = (payload) => async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => payload };
  };
  const now = () => Date.parse('2026-09-20T00:00:00Z');
  const daily = chart(['2026-09-14', '2026-09-15', '2026-09-16']);
  await createHistoryFetcher({
    fetchImpl: respond(daily),
    now,
    since: '2005-01-01',
  })('^GSPC');
  assert.match(urls[0], /period1=1104537600&period2=\d+/);
  assert.doesNotMatch(urls[0], /range=/);

  // 2026-09-01 as a monthly bar would overwrite that day's real session.
  const monthlyByMeta = chart(['2026-07-01', '2026-08-01', '2026-09-01']);
  monthlyByMeta.chart.result[0].meta.dataGranularity = '1mo';
  await assert.rejects(
    createHistoryFetcher({ fetchImpl: respond(monthlyByMeta), now })('^GSPC'),
    /1mo/,
  );
  const monthlyByGap = chart([
    '2026-06-01',
    '2026-07-01',
    '2026-08-03',
    '2026-09-01',
  ]);
  await assert.rejects(
    createHistoryFetcher({ fetchImpl: respond(monthlyByGap), now })('^GSPC'),
    /날짜 간격/,
  );
});
