import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDirectory,
  parseKind,
  normalizeKorean,
  normalizeAmerican,
  selectCandidates,
  createUniverseCollector,
} from '../src/trading/universe.mjs';
import { assetsForCollection } from '../src/trading/universe-store.mjs';
import { createMarketProvider } from '../src/trading/market-data.mjs';
import {
  createMarketState,
  updateMarketState,
} from '../src/trading/market-engine.mjs';
const at = Date.parse('2026-09-11T15:00:00Z');
const directory =
  'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares\nAAPL|Apple - Common Stock|Q|N|N|100|N|N\nFUND|Index Fund|G|N|N|100|Y|N\nTEST|Test Common Stock|Q|Y|N|100|N|N\nWAR|Company Warrant|S|N|N|100|N|N\nBAD|Distressed|S|N|D|100|N|N\nFile Creation Time: 0911202614:01|||||||';
test('official symbol directories retain exclusions, skip trailers and map Nasdaq tiers without guessing a quote', () => {
  const rows = parseDirectory(directory, true);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].excludedReason, null);
  assert.deepEqual(rows[0].exchangeCodes, ['NMS', 'NGM', 'NCM']);
  assert.ok(rows.slice(1).every((r) => r.excludedReason));
  const us = normalizeAmerican(
    rows,
    [
      {
        symbol: 'AAPL',
        lastsale: '$200.00',
        volume: '1,000',
        pctchange: '2.5%',
        sector: 'Technology',
      },
    ],
    at,
  );
  assert.equal(us[0].tradingValue, 200000);
  assert.equal(us[0].marketAt, null);
  assert.equal(us[1].price, null);
});
test('Korean list preserves alphanumeric stock codes, maps KOSDAQ and excludes non-common and halted listings', () => {
  const html =
    '<table><tr><td>신규회사</td><td>코스닥</td><td>0197V0</td><td>소프트웨어</td><td>제품</td><td>2026-09-10</td></tr></table>';
  const companies = parseKind(html);
  const raw = {
    itemCode: '0197V0',
    stockName: '신규회사',
    tradeStopType: { name: 'TRADING' },
    tradableStatus: 'tradable',
    closePriceRaw: '2500',
    accumulatedTradingVolumeRaw: '1000000',
    accumulatedTradingValueRaw: '2500000000',
    fluctuationsRatio: '3',
  };
  const rows = normalizeKorean(
    [raw, { ...raw, itemCode: '999995' }, { ...raw, tradableStatus: 'halted' }],
    'KOSDAQ',
    companies,
    at,
  );
  assert.equal(rows[0].symbol, '0197V0.KQ');
  assert.equal(rows[0].benchmark, '^KQ11');
  assert.equal(rows[0].tradingValue, 2500000000);
  assert.ok(rows[1].excludedReason);
  assert.ok(rows[2].excludedReason);
});
test('market-wide selection uses independent market quotas and never selects excluded or illiquid rows', () => {
  const rows = ['KRW', 'USD'].flatMap((currency) =>
    Array.from({ length: 80 }, (_, i) => ({
      symbol: `${currency}-${i}`,
      currency,
      price: 10000,
      tradingValue: 1e12 - i * 1e8,
      changePct: i % 20,
      excludedReason: i === 0 ? 'halted' : null,
    })),
  );
  rows.push({
    symbol: 'thin',
    currency: 'USD',
    price: 1,
    tradingValue: 1e12,
    changePct: 999,
    excludedReason: null,
  });
  const picked = selectCandidates(rows);
  assert.equal(picked.length, 40);
  assert.equal(new Set(picked.map((r) => r.symbol)).size, 40);
  assert.equal(picked.filter((r) => r.currency === 'KRW').length, 20);
  assert.ok(picked.every((r) => !r.excludedReason && r.symbol !== 'thin'));
});
test('candidate rotation preserves holdings and pending orders in main and comparison accounts', () => {
  const metadata = {
    symbol: 'HELD',
    name: 'Held',
    currency: 'USD',
    exchangeCodes: ['NMS'],
  };
  const state = {
    positions: [{ symbol: 'HELD' }],
    pending: [],
    instruments: [
      metadata,
      { ...metadata, symbol: 'SHADOW' },
      { ...metadata, symbol: 'SETTLING' },
    ],
    hybridExperiment: {
      recommendations: [
        { symbol: 'SHADOW', outcome: { status: 'open' } },
        { symbol: 'CLOSED', outcome: { status: 'closed' } },
        // Closed, but a hole in its minutes waits for the next daily bar.
        {
          symbol: 'SETTLING',
          outcome: { status: 'closed', coverage: { status: 'pending' } },
        },
      ],
    },
    comparisons: {
      one: {
        positions: [],
        pending: [{ symbol: 'PENDING' }],
        instruments: [{ ...metadata, symbol: 'PENDING' }],
      },
    },
  };
  const universe = {
    checkedAt: new Date(at).toISOString(),
    rows: [],
    candidates: [{ ...metadata, symbol: 'NEW' }],
  };
  assert.deepEqual(
    assetsForCollection(universe, state, at).map((r) => r.symbol),
    ['NEW', 'HELD', 'PENDING', 'SHADOW', 'SETTLING'],
  );
  const stale = assetsForCollection(universe, state, at + 31 * 60_000);
  assert.deepEqual(
    stale.map((r) => r.symbol),
    ['HELD', 'PENDING', 'SHADOW', 'SETTLING'],
  );
  assert.ok(stale.every((r) => r.entryUniverseAllowed === false));
});
test('source failure reports missing coverage and returns no invented candidates', async () => {
  const x = await createUniverseCollector({
    fetchImpl: async () => ({ ok: false, status: 503 }),
    now: () => at,
  })();
  assert.equal(x.status, 'error');
  assert.equal(x.rows.length, 0);
  assert.equal(x.candidates.length, 0);
});

const koreanRows = Array.from({ length: 201 }, (_, i) => ({
  itemCode: String(100000 + i),
  stockName: `Company ${i}`,
  tradeStopType: { name: 'TRADING' },
  tradableStatus: 'tradable',
  closePriceRaw: '10000',
  accumulatedTradingValueRaw: '2000000000',
  fluctuationsRatio: '2',
  localTradedAt: '2026-09-14T14:05:00+09:00',
}));
async function collectKoreanPages(getPage) {
  const requests = [];
  const universe = await createUniverseCollector({
    now: () => at,
    fetchImpl: async (url) => {
      if (url.includes('kind.krx.co.kr'))
        return new Response(
          '<table><tr><td>Company 0</td><td>KOSPI</td><td>100000</td><td>Software</td><td>Product</td><td>2020-01-01</td></tr></table>',
        );
      if (!url.includes('/marketValue/KOSPI'))
        return new Response(null, { status: 503 });
      const params = new URL(url).searchParams,
        page = Number(params.get('page')),
        pageSize = Number(params.get('pageSize'));
      requests.push({ page, pageSize });
      return new Response(JSON.stringify(getPage(page, pageSize)));
    },
  })();
  return {
    universe,
    requests,
    market: universe.markets.find((m) => m.name === 'KOSPI'),
  };
}
function koreanPage(rows, page, pageSize, totalCount = rows.length) {
  return {
    totalCount,
    stocks: rows.slice((page - 1) * pageSize, page * pageSize),
  };
}
test('Korean collection reconciles moving page boundaries and retains the newest real quote', async () => {
  const { universe, requests, market } = await collectKoreanPages(
    (page, pageSize) => {
      const rows = koreanRows.map((row) => ({ ...row }));
      if (pageSize === 100) {
        rows[100] = rows[99]; // A stock moved from page one onto page two.
        rows[0].localTradedAt = '2026-09-14T14:05:10+09:00';
        rows[0].closePriceRaw = '11000';
      } else {
        rows[99] = rows[98]; // This scan has a different gap at its new boundary.
        rows[1].localTradedAt = '2026-09-14T14:05:20+09:00';
        rows[1].closePriceRaw = '12000';
      }
      return koreanPage(rows, page, pageSize);
    },
  );
  assert.equal(market.status, 'complete');
  assert.equal(market.listed, 201);
  assert.equal(universe.rows.length, 201);
  assert.equal(new Set(universe.rows.map((row) => row.symbol)).size, 201);
  assert.equal(
    universe.rows.find((row) => row.stockCode === '100000').price,
    11000,
  );
  assert.equal(
    universe.rows.find((row) => row.stockCode === '100001').price,
    12000,
  );
  assert.deepEqual(
    requests.map((r) => r.pageSize),
    [100, 100, 100, 99, 99, 99],
  );
});
test('Korean collection stops after a complete first scan', async () => {
  const { market, requests } = await collectKoreanPages((page, pageSize) =>
    koreanPage(koreanRows, page, pageSize),
  );
  assert.equal(market.status, 'complete');
  assert.equal(requests.length, 3);
});
test('Korean collection fails closed after bounded retries when a listing stays missing', async () => {
  const rows = [...koreanRows];
  rows[100] = rows[99];
  const { universe, requests, market } = await collectKoreanPages(
    (page, pageSize) => koreanPage(rows, page, pageSize),
  );
  assert.equal(market.status, 'error');
  assert.match(market.note, /일부 누락/);
  assert.deepEqual(
    requests.map((r) => r.pageSize),
    [100, 100, 100, 99, 99, 99, 98, 98, 98],
  );
  assert.deepEqual(universe.rows, []);
  assert.deepEqual(universe.candidates, []);
});
test('Korean collection rejects a changed total during reconciliation', async () => {
  const rows = [...koreanRows];
  rows[100] = rows[99];
  const { universe, requests, market } = await collectKoreanPages(
    (page, pageSize) =>
      koreanPage(rows, page, pageSize, pageSize === 100 ? 201 : 202),
  );
  assert.equal(market.status, 'error');
  assert.match(market.note, /종목 목록 변경/);
  assert.equal(requests.length, 4);
  assert.deepEqual(universe.rows, []);
});
test('Korean collection validates every retry page before accepting an apparently complete set', async () => {
  const { universe, requests, market } = await collectKoreanPages(
    (page, pageSize) => {
      const rows = [...koreanRows];
      if (pageSize === 100) rows[100] = rows[99];
      else rows[200] = { ...rows[200], itemCode: '999999' };
      return koreanPage(rows, page, pageSize);
    },
  );
  assert.equal(market.status, 'error');
  assert.match(market.note, /종목 목록 변경/);
  assert.equal(requests.length, 6);
  assert.deepEqual(universe.rows, []);
});
test('Korean collection rejects truncated pages and invalid listing codes', async () => {
  for (const malformed of ['truncated', 'invalid-code']) {
    const { universe, market } = await collectKoreanPages((page, pageSize) => {
      const response = koreanPage(koreanRows, page, pageSize);
      if (malformed === 'truncated') response.stocks.pop();
      else response.stocks[0] = { ...response.stocks[0], itemCode: null };
      return response;
    });
    assert.equal(market.status, 'error');
    assert.deepEqual(universe.rows, []);
    assert.deepEqual(universe.candidates, []);
  }
});
test('screening prices cannot fall through into executable quotes after provider failure', async () => {
  const collect = createMarketProvider({
    fetchImpl: async () => ({ ok: false, status: 503 }),
    now: () => at,
  });
  const x = await collect([
    {
      symbol: 'AAPL',
      name: 'Apple',
      currency: 'USD',
      price: 999999,
      at: new Date(at).toISOString(),
      exchangeCodes: ['NMS'],
    },
  ]);
  assert.equal(x.instruments[0].state, 'error');
  assert.equal(x.instruments[0].price, undefined);
  assert.equal(x.instruments[0].tradable, false);
  assert.deepEqual(x.instruments[0].exchangeCodes, ['NMS']);
});
test('live chart history stores new actual quote times once and never fabricates a point for missing data', () => {
  const quote = {
    symbol: 'AAPL',
    name: 'Apple',
    currency: 'USD',
    price: 100,
    synthetic: false,
    state: 'closed',
    at: new Date(at).toISOString(),
  };
  const frame = { instruments: [quote] };
  let state = updateMarketState(createMarketState(at), frame, at);
  state = updateMarketState(state, frame, at + 60000);
  assert.equal(state.priceHistory.AAPL.length, 1);
  state = updateMarketState(
    state,
    {
      instruments: [
        { ...quote, at: new Date(at + 120000).toISOString(), price: 101 },
      ],
    },
    at + 120000,
  );
  assert.deepEqual(
    state.priceHistory.AAPL.map((p) => p.price),
    [100, 101],
  );
  state = updateMarketState(
    state,
    { instruments: [{ ...quote, price: undefined, state: 'error' }] },
    at + 180000,
  );
  assert.equal(state.priceHistory.AAPL.length, 2);
});
