import test from 'node:test';
import assert from 'node:assert/strict';
import { marketFeatures } from '../src/trading/features.mjs';

test('the literature factors are computed on the definitions they were published with', () => {
  // 300 sessions rising 0.1% a day, so every horizon has a known answer.
  const bars = Array.from({ length: 300 }, (_, i) => {
    const close = 1000 * 1.001 ** i;
    return {
      date: `2022-${String((i % 12) + 1).padStart(2, '0')}-01`,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      adjustedClose: close,
      volume: 100_000,
      tradingValue: close * 100_000,
    };
  });
  const price = bars.at(-1).close;
  const f = marketFeatures(bars, price);

  // Twelve months ending one month ago: closes[-252] to closes[-22], 230 steps.
  assert.ok(Math.abs(f.momentum12m1 - (1.001 ** 230 - 1) * 100) < 0.01);
  // The excluded month is a separate number, not folded into the one above.
  assert.ok(Math.abs(f.reversal1m - (1.001 ** 21 - 1) * 100) < 0.01);
  assert.notEqual(f.momentum12m1, f.reversal1m);

  // A series that only rises sits near the top of its yearly range - not at 1,
  // because the range runs to the highest intraday high, which is above today's
  // close.
  assert.ok(f.high252Position > 0.9 && f.high252Position < 1);
  assert.ok(f.low252 < price);

  // A steady series has near-zero volatility on both windows.
  assert.ok(f.realizedVol60 >= 0 && f.realizedVol60 < 1);
  assert.notEqual(f.realizedVol60, f.realizedVol20);
});

test('a series too short for a yearly factor reports null rather than a partial window', () => {
  const bars = Array.from({ length: 80 }, (_, i) => {
    const close = 1000 + i;
    return {
      date: `2022-01-${String((i % 28) + 1).padStart(2, '0')}`,
      open: close,
      high: close,
      low: close,
      close,
      adjustedClose: close,
      volume: 1000,
      tradingValue: close * 1000,
    };
  });
  const f = marketFeatures(bars, bars.at(-1).close);
  assert.equal(f.momentum12m1, null);
  assert.equal(f.high252Position, null);
  assert.equal(f.low252, null);
  // Sixty sessions are available, so this one is not null.
  assert.ok(Number.isFinite(f.realizedVol60));
});

test('every pre-registered candidate is registered, named and cited', async () => {
  const { RESEARCH_CANDIDATES, STRATEGIES } =
    await import('../src/trading/strategies.mjs');
  assert.equal(RESEARCH_CANDIDATES.length, 7);
  for (const candidate of RESEARCH_CANDIDATES) {
    // A candidate with no citation was chosen by taste, which the
    // pre-registration forbids.
    assert.ok(candidate.source && candidate.source.length > 5, candidate.id);
    const registered = STRATEGIES.find((s) => s.id === candidate.id);
    assert.ok(registered, `${candidate.id} 미등록`);
    assert.equal(registered.status, 'research');
  }
  // The control has to be present, or a winner has nothing to beat.
  assert.ok(RESEARCH_CANDIDATES.some((c) => c.id === 'c7-breakout-control'));
});

test('the router cannot pick a research candidate on its own', async () => {
  const { strategyAssessment, RESEARCH_CANDIDATES } =
    await import('../src/trading/strategies.mjs');
  const ids = new Set(RESEARCH_CANDIDATES.map((c) => c.id));
  const bars = Array.from({ length: 300 }, (_, i) => {
    const close = 1000 * 1.002 ** i;
    return {
      date: '2024-01-02',
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      adjustedClose: close,
      volume: 1_000_000,
      tradingValue: close * 1_000_000,
    };
  });
  const features = marketFeatures(bars, bars.at(-1).close);
  const instrument = {
    symbol: 'TEST.KS',
    currency: 'KRW',
    price: bars.at(-1).close,
    benchmark: '^KS11',
    features,
    indicators: { sma20: features.sma20, volumeRatio: 2 },
  };
  const benchmark = {
    symbol: '^KS11',
    state: 'ready',
    price: 2600,
    features: {
      ...features,
      sma20: 2500,
      sma60: 2400,
      sma200: 2300,
      return20: 1,
    },
  };
  const result = strategyAssessment(instrument, {}, [benchmark], Date.now());
  // Every candidate is offered for inspection...
  for (const id of ids)
    assert.ok(
      result.candidates.some((c) => c.id === id),
      id,
    );
  // ...but the router only ever selects from the live pair.
  assert.ok(result.strategyId === null || !ids.has(result.strategyId));
});

test('ranks are fractional, tie at the midpoint, and skip instruments without the measure', async () => {
  const { crossSectionRanks, withCrossSectionRanks } =
    await import('../src/trading/features.mjs');
  const mk = (symbol, value) => ({ symbol, features: { momentum12m1: value } });
  const ranks = crossSectionRanks(
    [mk('A', 10), mk('B', 20), mk('C', 30), mk('D', 20), mk('E', null)],
    ['momentum12m1'],
  );
  assert.equal(ranks.get('A').momentum12m1, 0);
  assert.equal(ranks.get('C').momentum12m1, 1);
  // A tie shares the midpoint rather than being decided by sort order.
  assert.equal(ranks.get('B').momentum12m1, ranks.get('D').momentum12m1);
  assert.equal(ranks.get('B').momentum12m1, 0.5);
  assert.equal(ranks.get('E').momentum12m1, undefined);

  // A single instrument has no cross-section, so it gets no rank at all rather
  // than a fabricated 0 or 1.
  assert.deepEqual(
    crossSectionRanks([mk('A', 10)], ['momentum12m1']).get('A'),
    {},
  );

  const attached = withCrossSectionRanks([mk('A', 10), mk('B', 20)]);
  assert.equal(attached[1].features.ranks.momentum12m1, 1);
  assert.equal(attached[1].features.momentum12m1, 20);
});

test('a candidate without a rank fails closed instead of falling back to a threshold', async () => {
  const { strategyAssessment } = await import('../src/trading/strategies.mjs');
  const bars = Array.from({ length: 300 }, (_, i) => {
    const close = 1000 * 1.002 ** i;
    return {
      date: '2024-01-02',
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      adjustedClose: close,
      volume: 1_000_000,
      tradingValue: close * 1_000_000,
    };
  });
  const features = marketFeatures(bars, bars.at(-1).close);
  const benchmark = {
    symbol: '^KS11',
    state: 'ready',
    price: 2600,
    features: {
      ...features,
      sma20: 2500,
      sma60: 2400,
      sma200: 2300,
      return20: 1,
    },
  };
  const base = {
    symbol: 'TEST.KS',
    currency: 'KRW',
    price: bars.at(-1).close,
    benchmark: '^KS11',
    indicators: { sma20: features.sma20, volumeRatio: 2 },
  };

  // A strongly rising series: the absolute form would pass, the ranked form
  // cannot, because no cross-section was supplied.
  assert.ok(features.momentum12m1 > 0);
  const unranked = strategyAssessment(
    { ...base, features },
    {},
    [benchmark],
    Date.now(),
  );
  const c1 = unranked.candidates.find((c) => c.id === 'c1-momentum-12-1');
  assert.equal(c1.eligible, false);
  assert.ok(c1.checks.some((c) => !c.passed && c.value === '순위 없음'));

  // Given a top-quintile rank, the same instrument clears that check.
  const ranked = strategyAssessment(
    { ...base, features: { ...features, ranks: { momentum12m1: 0.95 } } },
    {},
    [benchmark],
    Date.now(),
  );
  const c1Ranked = ranked.candidates.find((c) => c.id === 'c1-momentum-12-1');
  assert.ok(
    c1Ranked.checks.find((c) => c.label.includes('12-1 모멘텀')).passed,
  );
});

test('inverse-volatility sizing is what separates C5 from C1', async () => {
  const { planRisk } = await import('../src/trading/strategies.mjs');
  const instrument = {
    symbol: 'TEST.KS',
    currency: 'KRW',
    price: 10_000,
    features: { atr14: 300, realizedVol60: 15, averageTradingValue20: 5e9 },
  };
  const assessment = {
    strategyId: 'c5-vol-scaled',
    regime: { code: 'TREND_UP' },
  };
  const config = {
    atrStopMultiple: 2,
    riskPerTradePct: 0.35,
    maxPortfolioRiskPct: 1.2,
    rewardRiskMultiple: 2,
    feeBps: 1.5,
    slippageBps: 15,
    sellTaxBps: 15,
  };
  const plain = planRisk(instrument, assessment, config, 10_000_000);
  const scaled = planRisk(
    instrument,
    assessment,
    { ...config, volatilityScaled: 1, volatilityTarget: 30 },
    10_000_000,
  );
  assert.equal(plain.volatilityRiskMultiple, 1);
  // Half the target volatility, so twice the budget - up to the cap.
  assert.equal(scaled.volatilityRiskMultiple, 2);
  assert.ok(scaled.tradeBudget > plain.tradeBudget);

  // A wild name is cut, and the floor stops it going to nothing.
  const wild = planRisk(
    { ...instrument, features: { ...instrument.features, realizedVol60: 300 } },
    assessment,
    { ...config, volatilityScaled: 1, volatilityTarget: 30 },
    10_000_000,
  );
  assert.equal(wild.volatilityRiskMultiple, 0.5);
});

test('C5 is given the sizing flag that separates it from C1', async () => {
  // The rule exists in planRisk, but a flag nothing sets is a rule nothing runs.
  // Both candidates returned identical ledgers in the design period until this
  // was wired, which is the only way that bug ever shows itself: two strategies
  // that are supposed to differ produce the same number and nothing errors.
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(
    new URL('../src/trading/backtest.mjs', import.meta.url),
    'utf8',
  );
  assert.match(source, /c5-vol-scaled.*volatilityScaled/s);
});
