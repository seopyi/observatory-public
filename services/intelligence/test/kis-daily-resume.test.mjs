import test from 'node:test';
import assert from 'node:assert/strict';
import { createKisMarketReaders } from '../src/trading/kis-market-readers.mjs';

function dailyPage(params, market) {
  const cursor = params.BYMD ?? params.FID_INPUT_DATE_2;
  const time = Date.parse(
    `${cursor.slice(0, 4)}-${cursor.slice(4, 6)}-${cursor.slice(6, 8)}T12:00:00Z`,
  );
  return {
    body: {
      output2: Array.from({ length: 100 }, (_, i) => {
        const date = new Date(time - i * 86400000)
          .toISOString()
          .slice(0, 10)
          .replaceAll('-', '');
        return market === 'US'
          ? {
              xymd: date,
              open: '100',
              high: '102',
              low: '99',
              clos: '101',
              tvol: '1000',
            }
          : {
              stck_bsop_date: date,
              stck_oprc: '100',
              stck_hgpr: '102',
              stck_lwpr: '99',
              stck_clpr: '101',
              acml_vol: '1000',
              acml_tr_pbmn: '101000',
            };
      }),
    },
  };
}

for (const market of ['KR', 'US']) {
  void test(`${market} daily history resumes completed official pages after a later request times out`, async () => {
    const cursors = [];
    const reader = createKisMarketReaders(
      async (_path, { params }) => {
        cursors.push(params.BYMD ?? params.FID_INPUT_DATE_2);
        if (cursors.length === 2) throw new Error('account queue deadline');
        return dailyPage(params, market);
      },
      () => Date.parse('2026-10-14T02:05:00Z'),
    );
    const input =
      market === 'US'
        ? { symbol: 'AAPL', exchange: 'NASD' }
        : { symbol: '005930.KS' };
    const read = () =>
      market === 'US'
        ? reader.getUsDailyBars(input)
        : reader.getDomesticDailyBars(input);
    await assert.rejects(read(), /account queue deadline/);
    const bars = await read();
    assert.equal(
      cursors[2],
      cursors[1],
      'retry must resume the unfinished page instead of restarting page one',
    );
    assert.equal(bars.length, 252);
    assert.equal(new Set(bars.map((bar) => bar.date)).size, 252);
  });

  void test(`${market} partial daily pages cannot carry into another session`, async () => {
    let time = Date.parse('2026-10-14T02:05:00Z');
    const cursors = [];
    const reader = createKisMarketReaders(
      async (_path, { params }) => {
        cursors.push(params.BYMD ?? params.FID_INPUT_DATE_2);
        if (cursors.length === 2) throw new Error('queue deadline');
        return dailyPage(params, market);
      },
      () => time,
    );
    const input =
      market === 'US'
        ? { symbol: 'AAPL', exchange: 'NASD' }
        : { symbol: '005930.KS' };
    const read = () =>
      market === 'US'
        ? reader.getUsDailyBars(input)
        : reader.getDomesticDailyBars(input);
    await assert.rejects(read(), /queue deadline/);
    time += 86400000;
    const bars = await read();
    assert.ok(
      cursors[2] > cursors[0],
      'a new session starts from its own most recent completed day',
    );
    assert.equal(bars.length, 252);
  });

  void test(`${market} a late response after cancellation cannot populate resumable history`, async () => {
    const controller = new AbortController();
    let finish;
    const cursors = [];
    const reader = createKisMarketReaders(
      async (_path, { params }) => {
        cursors.push(params.BYMD ?? params.FID_INPUT_DATE_2);
        if (cursors.length === 1)
          return new Promise((resolve) => {
            finish = () => resolve(dailyPage(params, market));
          });
        return dailyPage(params, market);
      },
      () => Date.parse('2026-10-14T02:05:00Z'),
    );
    const input =
      market === 'US'
        ? { symbol: 'AAPL', exchange: 'NASD' }
        : { symbol: '005930.KS' };
    const read = (options) =>
      market === 'US'
        ? reader.getUsDailyBars(options)
        : reader.getDomesticDailyBars(options);
    const pending = read({ ...input, signal: controller.signal });
    controller.abort(new Error('abandoned page'));
    finish();
    await assert.rejects(pending, /abandoned page/);
    const bars = await read(input);
    assert.equal(
      cursors[1],
      cursors[0],
      'abandoned page is fetched again instead of reused',
    );
    assert.equal(bars.length, 252);
  });
}
