import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_STUDY,
  clusteredMean,
  measureEvents,
  summarizeCategory,
} from '../src/trading/disclosure-event-study.mjs';

// Forty consecutive sessions; the calendar need not be a real one.
const dates = Array.from({ length: 60 }, (_, index) =>
  new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10),
);
const flatIndex = dates.map((date) => ({ date, open: 100, close: 100 }));
const indexBars = new Map([
  ['^KS11', flatIndex],
  ['^KQ11', flatIndex],
]);
const stock = (patch = () => ({})) =>
  dates.map((date, index) => ({
    date,
    market: 'KOSPI',
    open: 10_000,
    adjustedOpen: 10_000,
    adjustedClose: 10_000,
    tradingValue: 5e9,
    ...patch(index, date),
  }));
const filing = (patch = {}) => ({
  rceptNo: `2024${String(Math.random()).slice(2, 12)}`,
  rceptDt: dates[20],
  stockCode: '000001',
  corpName: '시험',
  corpCls: 'Y',
  reportNm: '주요사항보고서(자기주식취득결정)',
  ...patch,
});
const run = (filings, bars, periodEnd = dates.at(-1)) =>
  measureEvents(filings, { bars, indexBars, periodEnd });

void test('entry is the next session open and returns are measured against the index', () => {
  // Rises 1% a session from the entry session (index 21) on.
  const bars = new Map([
    [
      '000001',
      stock((index) =>
        index >= 21
          ? {
              adjustedOpen: 10_000,
              adjustedClose: 10_000 * (1 + 0.01 * (index - 20)),
            }
          : {},
      ),
    ],
  ]);
  const { events } = run([filing()], bars);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.category, 'buyback');
  assert.equal(event.entryDate, dates[21]);
  assert.ok(Math.abs(event.abnormal[1] - 0.01) < 1e-12);
  assert.ok(Math.abs(event.abnormal[5] - 0.05) < 1e-12);
  assert.ok(Math.abs(event.abnormal[20] - 0.2) < 1e-12);
  assert.equal(event.stoppedTrading, false);
});

void test('amendments, duplicates and out-of-scope filings are not new events', () => {
  const bars = new Map([['000001', stock()]]);
  const { events, excluded } = run(
    [
      filing({ reportNm: '[기재정정]주요사항보고서(자기주식취득결정)' }),
      filing({ reportNm: '투자설명서', rceptDt: dates[22] }),
      filing({ reportNm: '집합투자증권 신고서', rceptDt: dates[22] }),
      filing(),
      // Same company and category three sessions later: the first one stands.
      filing({ rceptDt: dates[23] }),
      // Six sessions later is a new event.
      filing({ rceptDt: dates[26] }),
    ],
    bars,
  );
  assert.equal(excluded.amendment, 1);
  assert.equal(excluded.duplicate, 1);
  assert.equal(excluded.category, 1);
  assert.deepEqual(
    events.map((event) => [event.category, event.rceptDt]),
    [
      ['buyback', dates[20]],
      ['routine', dates[22]],
      ['buyback', dates[26]],
    ],
  );
});

void test('a halted entry counts as untradable, thin or cheap names are filtered', () => {
  const halted = stock((index) =>
    index === 21 ? { open: 0, adjustedOpen: 0 } : {},
  );
  const cheap = stock(() => ({ open: 900 }));
  const thin = stock(() => ({ tradingValue: 5e8 }));
  const { events, excluded } = run(
    [
      filing({ stockCode: 'HALT00' }),
      filing({ stockCode: 'CHEAP0' }),
      filing({ stockCode: 'THIN00' }),
      filing({ stockCode: 'NONE00' }),
      // Only 10 sessions of history before entry.
      filing({
        stockCode: 'HALT00',
        rceptDt: dates[9],
        reportNm: '단일판매ㆍ공급계약체결',
      }),
    ],
    new Map([
      ['HALT00', halted],
      ['CHEAP0', cheap],
      ['THIN00', thin],
    ]),
  );
  assert.equal(excluded.untradable, 1);
  assert.equal(excluded.price, 1);
  assert.equal(excluded.liquidity, 1);
  assert.equal(excluded.not_common_stock, 1);
  assert.equal(excluded.history, 1);
  assert.deepEqual(
    events.map((event) => event.untradable),
    [true],
  );
});

void test('a stock that stops trading is marked at its last close', () => {
  // Trades through session 23, then nothing: delisted two sessions in.
  const bars = new Map([
    [
      '000001',
      stock((index) => (index === 23 ? { adjustedClose: 5_000 } : {})).slice(
        0,
        24,
      ),
    ],
  ]);
  const { events } = run([filing()], bars);
  assert.equal(events[0].stoppedTrading, true);
  assert.ok(Math.abs(events[0].abnormal[5] + 0.5) < 1e-12);
  assert.ok(Math.abs(events[0].abnormal[20] + 0.5) < 1e-12);
});

void test('an event whose longest holding leaves the period is dropped, not shortened', () => {
  const bars = new Map([['000001', stock()]]);
  // Entry at session 21, twenty sessions end at 40; the period ends at 39.
  const { events, excluded } = run([filing()], bars, dates[39]);
  assert.equal(events.length, 0);
  assert.equal(excluded.beyond_period, 1);
  assert.equal(run([filing()], bars, dates[40]).events.length, 1);
});

void test('a session the index source lacks drops the event instead of shifting it', () => {
  const gapped = flatIndex.map((row, index) =>
    index === 25 ? { ...row, open: null, close: null } : row,
  );
  const { events, excluded } = measureEvents([filing()], {
    bars: new Map([['000001', stock()]]),
    indexBars: new Map([
      ['^KS11', gapped],
      ['^KQ11', gapped],
    ]),
    periodEnd: dates.at(-1),
  });
  assert.equal(events.length, 0);
  assert.equal(excluded.index_missing, 1);
});

void test('clustering by entry date widens the error when events share a day', () => {
  const values = [0.1, 0.1, 0.1, -0.05, -0.05, -0.05];
  const spread = clusteredMean(values, ['a', 'b', 'c', 'd', 'e', 'f']);
  const shared = clusteredMean(values, ['a', 'a', 'a', 'b', 'b', 'b']);
  assert.ok(Math.abs(spread.mean - 0.025) < 1e-12);
  assert.ok(shared.se > spread.se);
  assert.equal(shared.clusters, 2);
});

const event = (abnormal5, patch = {}) => ({
  category: 'buyback',
  stockCode: patch.stockCode ?? `S${Math.random()}`,
  entryDate: patch.entryDate ?? `d${Math.random()}`,
  year: patch.year ?? '2024',
  abnormal: { 1: abnormal5, 5: abnormal5, 20: abnormal5 },
  ...patch,
});

void test('a buy verdict needs every pre-registered check, not a good average', () => {
  const years = ['2024', '2025'];
  const strong = [];
  for (let index = 0; index < 240; index += 1)
    strong.push(
      event(index % 2 ? 0.03 : 0.02, { year: index % 2 ? '2024' : '2025' }),
    );
  const passed = summarizeCategory(strong, 'buyback', { years });
  assert.equal(passed.entered, 240);
  assert.ok(passed.net.t >= EVENT_STUDY.tThreshold);
  assert.equal(passed.buyPass, true);

  // The same average, carried by 2024 alone.
  const oneYear = strong.map((row, index) =>
    event(index % 2 ? 0.05 : 0, { year: index % 2 ? '2024' : '2025' }),
  );
  const failed = summarizeCategory(oneYear, 'buyback', { years });
  assert.equal(failed.buyChecks.everyYear, false);
  assert.equal(failed.buyPass, false);

  // One name makes all of it.
  const lucky = [
    event(2, { stockCode: 'ONE' }),
    ...Array.from({ length: 239 }, () => event(0)),
  ];
  assert.equal(
    summarizeCategory(lucky, 'buyback', { years }).buyChecks.concentration,
    false,
  );
});

void test('controls never pass, and a risk verdict needs a negative drift in both years', () => {
  const years = ['2024', '2025'];
  const falling = Array.from({ length: 150 }, (_, index) =>
    event(index % 3 ? -0.04 : -0.02, {
      category: 'dilution',
      year: index % 2 ? '2024' : '2025',
    }),
  );
  const risk = summarizeCategory(falling, 'dilution', { years });
  assert.equal(risk.riskPass, true);
  assert.equal(risk.buyPass, false);
  const control = summarizeCategory(
    falling.map((row) => ({ ...row, category: 'routine' })),
    'routine',
    { years },
  );
  assert.equal(control.control, true);
  assert.equal(control.riskPass, false);
});
