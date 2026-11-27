import test from 'node:test';
import assert from 'node:assert/strict';
import {
  krxTickSize,
  krxPriceLimits,
  priceLimitState,
  boundToPriceLimits,
  brokerPaperLimitPrice,
} from '../src/trading/price-limits.mjs';
import { parseMarketData, WATCHLIST } from '../src/trading/market-data.mjs';
import { buildSessionFrames } from '../src/trading/backtest.mjs';

test('broker limits normalize off-tick marks without raising buys and retain the actual quote', () => {
  const quote = { market: 'KR', price: 275250, tickSize: 500 };
  assert.equal(brokerPaperLimitPrice(quote), 275000);
  assert.equal(quote.price, 275250);
  assert.equal(brokerPaperLimitPrice({ market: 'KR', price: 275250 }), 275000);
  assert.equal(
    brokerPaperLimitPrice({ market: 'KR', price: 25825, tickSize: 5 }),
    25825,
  );
  assert.equal(brokerPaperLimitPrice({ market: 'US', price: 143.25 }), 143.25);
});

test('the KRX band truncates 30% of the reference to the reference tick', () => {
  // 265740.KQ on 2026-09-18: closed 6,350 the day before and locked at 8,250.
  assert.deepEqual(krxPriceLimits(6_350), {
    referencePrice: 6_350,
    upper: 8_250,
    lower: 4_450,
    tick: 10,
  });
  assert.equal(krxTickSize(1_999), 1);
  assert.equal(krxTickSize(2_000), 5);
  assert.equal(krxTickSize(49_950), 50);
  assert.equal(krxTickSize(500_000), 1_000);
  assert.equal(krxPriceLimits(1_999).upper, 2_598);
  assert.equal(krxPriceLimits(10_000).upper, 13_000);
  assert.equal(krxPriceLimits(10_000).lower, 7_000);
  assert.equal(krxPriceLimits(499_000).upper, 648_500);
  assert.equal(krxPriceLimits(0), null);
  assert.equal(krxPriceLimits(Number.NaN), null);
});

test('a price outside its own band voids the band instead of trusting it', () => {
  assert.ok(krxPriceLimits(6_350, 8_250));
  assert.ok(krxPriceLimits(6_350, 4_450));
  // A 5:1 split or a missing bar leaves the reference wrong, not the exchange.
  assert.equal(krxPriceLimits(6_350, 1_270), null);
  assert.equal(krxPriceLimits(6_350, 9_000), null);
});

test('limit state and fill bounds read only the band the quote carries', () => {
  const priceLimits = krxPriceLimits(6_350);
  assert.equal(priceLimitState({ price: 8_250, priceLimits }), 'upper');
  assert.equal(priceLimitState({ price: 4_450, priceLimits }), 'lower');
  assert.equal(priceLimitState({ price: 8_240, priceLimits }), null);
  assert.equal(priceLimitState({ price: 8_250 }), null);
  assert.equal(boundToPriceLimits({ priceLimits }, 8_281), 8_250);
  assert.equal(boundToPriceLimits({ priceLimits }, 4_430), 4_450);
  assert.equal(boundToPriceLimits({ priceLimits }, 7_000), 7_000);
  assert.equal(boundToPriceLimits({}, 8_281), 8_281);
});

function krwPayloads({ price, minuteVolume }) {
  const asset = WATCHLIST.find((item) => item.currency === 'KRW');
  const now = Date.parse('2026-09-18T04:10:00Z'); // 13:10 KST
  const days = Array.from({ length: 70 }, (_, i) =>
    Math.floor(
      (Date.parse('2026-09-17T00:00:00Z') - (69 - i) * 86_400_000) / 1000,
    ),
  );
  const closes = days.map((_, i) => (i === 69 ? 6_350 : 6_000 + i));
  const meta = {
    symbol: asset.symbol,
    currency: 'KRW',
    exchangeName: (asset.exchangeCodes ?? [asset.exchange])[0],
    exchangeTimezoneName: 'Asia/Seoul',
    regularMarketPrice: price,
    regularMarketTime: Math.floor(now / 1000) - 1,
    currentTradingPeriod: {
      regular: {
        start: Date.parse('2026-09-18T00:00:00Z') / 1000,
        end: Date.parse('2026-09-18T06:30:00Z') / 1000,
      },
    },
  };
  const daily = {
    chart: {
      result: [
        {
          meta,
          timestamp: days,
          indicators: {
            quote: [{ close: closes, volume: days.map(() => 300_000) }],
            adjclose: [{ adjclose: closes }],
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
          timestamp: [Math.floor(now / 1000) - 120],
          indicators: { quote: [{ volume: [minuteVolume] }] },
        },
      ],
    },
  };
  return { daily, quote, asset, now };
}

test('a KRW quote carries its band, and a locked upper limit stays sellable on thin prints', () => {
  const locked = krwPayloads({ price: 8_250, minuteVolume: 50 });
  const atLimit = parseMarketData(
    locked.daily,
    locked.quote,
    locked.asset,
    locked.now,
  );
  assert.equal(atLimit.priceLimits.upper, 8_250);
  assert.equal(atLimit.priceLimits.lower, 4_450);
  assert.equal(atLimit.state, 'ready');
  assert.equal(atLimit.availableQuantity, 0);
  assert.equal(atLimit.tradable, true);
  assert.match(atLimit.detail, /상한가/);

  const open = krwPayloads({ price: 8_000, minuteVolume: 50 });
  const below = parseMarketData(open.daily, open.quote, open.asset, open.now);
  assert.equal(below.priceLimits.upper, 8_250);
  assert.equal(below.tradable, false, 'thin volume below the limit is thin');
});

test('replay frames band each price by the raw close of the session before it', () => {
  const dates = Array.from({ length: 80 }, (_, i) =>
    new Date(Date.parse('2026-01-05T00:00:00Z') + i * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );
  const barsFor = (fillOpen) =>
    dates.map((date, i) => {
      const close = i === 70 ? 6_350 : 6_000 + i;
      const open = i === 71 ? fillOpen : close;
      return {
        date,
        at: `${date}T00:00:00.000Z`,
        open,
        high: Math.max(open, close) + 10,
        low: Math.min(open, close) - 10,
        close,
        adjustedClose: close,
        volume: 300_000,
      };
    });
  const registry = new Map([
    [
      '265740.KQ',
      {
        symbol: '265740.KQ',
        currency: 'KRW',
        market: '한국',
        name: '엔에프씨',
        sector: '미확인',
        benchmark: '^KQ11',
      },
    ],
  ]);
  const framesOn = (sessionIndex, fillOpen) =>
    buildSessionFrames({
      sessionDate: dates[sessionIndex],
      registry,
      barsBySymbol: new Map([['265740.KQ', barsFor(fillOpen)]]),
    });

  const [, decisionClose] = framesOn(70, 8_250);
  const [fillOpenFrame] = framesOn(71, 8_250);
  const decided = decisionClose.frame.instruments[0];
  const filled = fillOpenFrame.frame.instruments[0];
  assert.equal(decided.priceLimits.referencePrice, 6_069);
  assert.equal(filled.priceLimits.referencePrice, 6_350);
  assert.equal(filled.priceLimits.upper, 8_250);
  assert.equal(priceLimitState(filled), 'upper');

  const [splitOpen] = framesOn(71, 1_270);
  assert.equal(splitOpen.frame.instruments[0].priceLimits, null);

  const usd = buildSessionFrames({
    sessionDate: dates[71],
    registry: new Map([
      [
        'AAPL',
        { ...registry.get('265740.KQ'), symbol: 'AAPL', currency: 'USD' },
      ],
    ]),
    barsBySymbol: new Map([['AAPL', barsFor(8_250)]]),
  });
  assert.equal(usd[0].frame.instruments[0].priceLimits, null);
});
