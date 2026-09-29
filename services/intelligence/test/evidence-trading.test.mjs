import test from 'node:test';
import assert from 'node:assert/strict';
import {
  marketFeatures,
  classifyRegime,
  costModel,
  returnCorrelation,
} from '../src/trading/features.mjs';
import {
  strategyAssessment,
  planRisk,
  OBSERVATION_STRATEGY,
  SWING_STRATEGY,
} from '../src/trading/strategies.mjs';
import {
  createMarketState,
  upgradeEvidenceState,
  updateMarketState,
  marketCommand,
  MARKET_CONFIG,
  OBSERVATION_CONFIG,
  SWING_CONFIG,
  B2_SIGNALS_CONFIG,
  TOSS_REHEARSAL_CONFIG,
  planSizing,
} from '../src/trading/market-engine.mjs';
const at = Date.parse('2026-09-11T15:00:00Z');
const iso = (time) => new Date(time).toISOString();
function benchmark(time, patch = {}) {
  return {
    symbol: '^GSPC',
    name: 'S&P 500',
    price: 105,
    state: 'ready',
    synthetic: false,
    at: iso(time - 1000),
    receivedAt: iso(time),
    maxAgeSeconds: 180,
    sessionEnd: '2026-09-11T20:00:00Z',
    features: {
      asOf: '2026-09-10',
      sma20: 100,
      sma60: 95,
      return20: 2,
      dayChangePct: 1,
      realizedVol20: 15,
    },
    ...patch,
  };
}
function instrument(time, patch = {}) {
  return {
    symbol: 'AAPL',
    name: 'Apple',
    currency: 'USD',
    benchmark: '^GSPC',
    sector: '정보기술',
    price: 105,
    synthetic: false,
    state: 'ready',
    tradable: true,
    at: iso(time - 1000),
    receivedAt: iso(time),
    maxAgeSeconds: 180,
    sessionStart: '2026-09-11T13:30:00Z',
    sessionEnd: '2026-09-11T20:00:00Z',
    sessionDate: '2026-09-11',
    availableQuantity: 1000,
    indicators: {
      asOf: '2026-09-10',
      sma20: 100,
      sma60: 95,
      volumeRatio: 1.8,
      lastClose: 104,
    },
    features: {
      asOf: '2026-09-10',
      atr14: 2,
      sma20: 100,
      sma60: 95,
      return20: 5,
      return60: 10,
      averageTradingValue20: 1e8,
      extensionAtr: 2.5,
      high20: 104,
    },
    ...patch,
  };
}
const frame = (time, stock = instrument(time), index = benchmark(time)) => ({
  collectedAt: iso(time),
  instruments: [stock],
  benchmarks: [index],
});
const start = () =>
  marketCommand(
    upgradeEvidenceState(createMarketState(at), at),
    { action: 'start' },
    at,
  );
const enter = () =>
  updateMarketState(
    updateMarketState(start(), frame(at), at),
    frame(at + 60000),
    at + 60000,
  );

test('features use true range across gaps, expose missing OHLC, and require a full 252 bars for annual high', () => {
  const bars = Array.from({ length: 65 }, (_, i) => ({
    date: String(i),
    close: 100,
    adjustedClose: 100,
    high: 102,
    low: 98,
    volume: 1000,
  }));
  assert.equal(marketFeatures(bars, 100).atr14, 4);
  assert.equal(marketFeatures(bars, 100).high252, null);
  bars[64] = {
    ...bars[64],
    close: 110,
    adjustedClose: 110,
    high: 112,
    low: 108,
  };
  assert.ok(
    Math.abs(marketFeatures(bars, 110).atr14 - (4 * 13 + 12) / 14) < 1e-8,
  );
  bars[20].high = undefined;
  assert.equal(marketFeatures(bars, 110).atr14, null);
});
test('a strong stock cannot bypass down, panic, stale or mismatched benchmark information', () => {
  const base = benchmark(at);
  for (const b of [
    benchmark(at, { state: 'error' }),
    benchmark(at, { receivedAt: iso(at + 1000) }),
    benchmark(at - 600000),
    benchmark(at, { features: { ...base.features, dayChangePct: -4 } }),
    benchmark(at, { features: { ...base.features, realizedVol20: 50 } }),
    benchmark(at, { features: { ...base.features, asOf: '2026-09-09' } }),
  ]) {
    assert.equal(
      strategyAssessment(instrument(at), MARKET_CONFIG, [b], at).eligible,
      false,
    );
  }
  assert.equal(classifyRegime(base, at).code, 'TREND_UP');
});
test('router selects one distinct setup while strategy comparisons retain independent decisions', () => {
  const assessment = strategyAssessment(
    instrument(at),
    MARKET_CONFIG,
    [benchmark(at)],
    at,
  );
  assert.equal(assessment.strategyId, 'breakout');
  assert.equal(
    assessment.candidates.find((s) => s.id === 'momentum').eligible,
    true,
  );
  assert.equal(assessment.confidence, null);
  const bought = enter();
  assert.equal(bought.orderCount, 1);
  assert.equal(bought.positions[0].risk.strategyId, 'breakout');
  assert.equal(bought.comparisons.momentum.orderCount, 1);
  assert.equal(bought.comparisons.breakout.orderCount, 1);
  assert.equal(bought.comparisons['mean-reversion'].orderCount, 0);
  assert.equal(bought.orders[0].evidence.strategyVersion, 'evidence-router-v2');
  const ids = [bought, ...Object.values(bought.comparisons)].flatMap((s) =>
    s.orders.map((o) => o.id),
  );
  assert.equal(new Set(ids).size, ids.length);
});

test('an eligible stock retained for another portfolio reports candidate exclusion instead of a full account', () => {
  const updated = updateMarketState(
    start(),
    frame(at, instrument(at, { entryUniverseAllowed: false })),
    at,
  );
  for (const account of [updated, updated.comparisons[SWING_STRATEGY]]) {
    assert.equal(account.instruments[0].assessment.eligible, true);
    assert.equal(account.positions.length, 0);
    assert.equal(account.pending.length, 0);
    assert.equal(account.orderCount, 0);
    assert.match(account.events[0].reason, /전체 시장 후보에서 제외/);
    assert.doesNotMatch(account.events[0].reason, /한도 도달/);
  }
});
test('breakout and trend entries skip a name whose ATR is over a tenth of its price', () => {
  const calm = instrument(at);
  // ATR 12 on a 105 price: an 11.4% daily range, a 17% stop at 1.5 ATR.
  const wild = instrument(at, { features: { ...calm.features, atr14: 12 } });
  const assess = (stock, config = MARKET_CONFIG, selection) =>
    strategyAssessment(stock, config, [benchmark(at)], at, selection);
  assert.equal(assess(calm).eligible, true);
  const blocked = assess(wild);
  assert.equal(blocked.eligible, false);
  for (const id of ['breakout', 'momentum']) {
    const candidate = blocked.candidates.find((item) => item.id === id);
    assert.deepEqual(
      candidate.checks.filter((item) => !item.passed).map((item) => item.label),
      ['일간 변동폭(ATR)이 가격의 10% 이하'],
    );
  }
  // Frozen B2 and swing rules never read the cap.
  for (const [config, selection] of [
    [SWING_CONFIG, SWING_STRATEGY],
    [B2_SIGNALS_CONFIG, SWING_STRATEGY],
  ])
    assert.equal(
      assess(wild, config, selection).eligible,
      assess(calm, config, selection).eligible,
    );
  // A research replay without the key keeps the old, uncapped rule.
  const { maxAtrPct, ...uncapped } = MARKET_CONFIG;
  assert.equal(maxAtrPct, 10);
  assert.equal(assess(wild, uncapped).eligible, true);
});

test('ATR sizing shrinks with volatility and respects total risk and sector exposure', () => {
  const stock = instrument(at),
    assessment = strategyAssessment(stock, MARKET_CONFIG, [benchmark(at)], at);
  const first = planRisk(stock, assessment, MARKET_CONFIG, 10000);
  const volatile = planRisk(
    { ...stock, features: { ...stock.features, atr14: 8 } },
    assessment,
    MARKET_CONFIG,
    10000,
  );
  assert.ok(volatile.maxQuantity < first.maxQuantity);
  assert.ok(first.riskPerShare * first.maxQuantity <= 50);
  const full = planRisk(stock, assessment, MARKET_CONFIG, 10000, [
    { currency: 'USD', quantity: 100, risk: { riskPerShare: 2 } },
  ]);
  assert.equal(full.maxQuantity, 0);
  const state = start();
  state.config.maxSectorPct = 5;
  const bought = updateMarketState(
    updateMarketState(state, frame(at), at),
    frame(at + 60000),
    at + 60000,
  );
  assert.ok(bought.positions[0].costBasis <= 500);
});
const closeBar = (date, close) => ({
  date,
  at: `${date}T20:00:00.000Z`,
  close,
  adjustedClose: close,
  volume: 1e6,
});
test('the trail waits for a confirmed close past +1R and then never loosens', () => {
  const bought = enter(),
    risk = bought.positions[0].risk,
    initial = risk.stopPrice;
  assert.equal(risk.trailActive, false);
  assert.ok(risk.trailActivatePrice > risk.entryPrice);
  assert.ok(risk.trailActivatePrice < risk.targetPrice);
  // An intraday print above the activation price is not a confirmed close.
  const intraday = updateMarketState(
    bought,
    frame(at + 120000, instrument(at + 120000, { price: 109 })),
    at + 120000,
  );
  assert.equal(intraday.positions[0].risk.stopPrice, initial);
  assert.equal(intraday.positions[0].risk.trailActive, false);
  // A close below the activation price still leaves the initial stop alone.
  const early = updateMarketState(
    intraday,
    frame(
      at + 180000,
      instrument(at + 180000, {
        price: 107,
        bars: [closeBar('2026-09-12', 107)],
      }),
    ),
    at + 180000,
  );
  assert.equal(early.positions[0].risk.stopPrice, initial);
  assert.equal(early.positions[0].risk.trailActive, false);
  const trailed = updateMarketState(
    early,
    frame(
      at + 240000,
      instrument(at + 240000, {
        price: 109,
        bars: [closeBar('2026-09-12', 107), closeBar('2026-09-15', 109)],
      }),
    ),
    at + 240000,
  );
  const active = trailed.positions[0].risk;
  assert.equal(active.trailActive, true);
  assert.equal(active.peakClose, 109);
  assert.ok(
    Math.abs(active.stopPrice - (109 - active.atrAtEntry * 2)) < 1e-9,
    'trail rides the highest confirmed close minus 2 ATR',
  );
  // A lower close afterwards must not walk the stop back down.
  const held = updateMarketState(
    trailed,
    frame(
      at + 300000,
      instrument(at + 300000, {
        price: 106,
        bars: [closeBar('2026-09-15', 109), closeBar('2026-09-16', 106)],
      }),
    ),
    at + 300000,
  );
  assert.equal(held.positions[0].risk.stopPrice, active.stopPrice);
  const lower = updateMarketState(
    held,
    frame(at + 360000, instrument(at + 360000, { price: 104 })),
    at + 360000,
  );
  assert.equal(lower.pending[0].side, 'sell');
  assert.match(lower.pending[0].reason, /추적 손절/);
  const sold = updateMarketState(
    lower,
    frame(at + 420000, instrument(at + 420000, { price: 103 })),
    at + 420000,
  );
  assert.equal(sold.positions.length, 0);
  assert.equal(sold.orders[0].side, 'sell');
});
test('the reward target scales out once and hands the remainder to the trail', () => {
  const bought = enter(),
    opened = bought.positions[0],
    risk = opened.risk;
  assert.ok(opened.quantity >= 2);
  assert.equal(risk.partialExitDone, false);
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, { price: risk.targetPrice + 1 }),
    ),
    at + 120000,
  );
  const order = queued.pending[0];
  assert.equal(order.side, 'sell');
  assert.equal(order.exitKind, 'partial');
  assert.equal(order.exitQuantity, Math.floor(opened.quantity / 2));
  assert.match(order.reason, /부분 익절/);
  const scaled = updateMarketState(
    queued,
    frame(
      at + 180000,
      instrument(at + 180000, { price: risk.targetPrice + 1 }),
    ),
    at + 180000,
  );
  const held = scaled.positions[0];
  assert.equal(held.quantity, opened.quantity - order.exitQuantity);
  assert.equal(held.risk.partialExitDone, true);
  assert.equal(scaled.orders[0].side, 'sell');
  assert.equal(scaled.orders[0].quantity, order.exitQuantity);
  assert.ok(scaled.accounts.USD.realizedPnl > 0);
  // The retired cost basis leaves the runner's basis proportional, not whole.
  assert.ok(
    Math.abs(
      held.costBasis / held.quantity - opened.costBasis / opened.quantity,
    ) < 0.01,
  );
  // A second touch of the target must not queue another exit.
  const again = updateMarketState(
    scaled,
    frame(
      at + 240000,
      instrument(at + 240000, { price: risk.targetPrice + 2 }),
    ),
    at + 240000,
  );
  assert.equal(again.pending.length, 0);
  assert.equal(again.positions[0].quantity, held.quantity);
});
test('a partial exit waits for its full intended size instead of silently shrinking', () => {
  const bought = enter();
  const opened = bought.positions[0];
  const target = opened.risk.targetPrice + 1;
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, { price: target, availableQuantity: 1 }),
    ),
    at + 120000,
  );
  const intended = Math.floor(opened.quantity / 2);
  assert.ok(intended > 1);
  assert.equal(queued.pending[0].exitQuantity, intended);

  const waiting = updateMarketState(
    queued,
    frame(
      at + 180000,
      instrument(at + 180000, { price: target, availableQuantity: 1 }),
    ),
    at + 180000,
  );
  assert.equal(waiting.orderCount, bought.orderCount);
  assert.equal(waiting.positions[0].quantity, opened.quantity);
  assert.equal(waiting.positions[0].risk.partialExitDone, false);
  assert.equal(waiting.pending[0].exitQuantity, intended);

  const filled = updateMarketState(
    waiting,
    frame(
      at + 240000,
      instrument(at + 240000, {
        price: target,
        availableQuantity: intended,
      }),
    ),
    at + 240000,
  );
  assert.equal(filled.orders[0].quantity, intended);
  assert.equal(filled.positions[0].quantity, opened.quantity - intended);
  assert.equal(filled.positions[0].risk.partialExitDone, true);
});
test('a queued partial exit is replaced immediately when the stop takes priority', () => {
  const bought = enter();
  const opened = bought.positions[0];
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, { price: opened.risk.targetPrice + 1 }),
    ),
    at + 120000,
  );
  assert.equal(queued.pending[0].exitKind, 'partial');

  const stopped = updateMarketState(
    queued,
    frame(
      at + 180000,
      instrument(at + 180000, {
        price: opened.risk.stopPrice - 1,
        availableQuantity: opened.quantity,
      }),
    ),
    at + 180000,
  );
  assert.equal(stopped.positions.length, 0);
  assert.equal(stopped.pending.length, 0);
  assert.equal(stopped.orders[0].quantity, opened.quantity);
  assert.match(stopped.orders[0].reason, /손절/);
  assert.match(stopped.orders[0].evidence.supersededExitReason, /부분 익절/);
});
test('a queued partial exit is cancelled when the target no longer holds', () => {
  const bought = enter();
  const opened = bought.positions[0];
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, { price: opened.risk.targetPrice + 1 }),
    ),
    at + 120000,
  );
  const retreated = updateMarketState(
    queued,
    frame(at + 180000, instrument(at + 180000, { price: 107 })),
    at + 180000,
  );
  assert.equal(retreated.orderCount, bought.orderCount);
  assert.equal(retreated.pending.length, 0);
  assert.equal(retreated.positions[0].quantity, opened.quantity);
  assert.match(retreated.events[0].reason, /부분 익절 조건 이탈/);
});
test('a safety exit survives expiry and a session boundary until a usable quote arrives', () => {
  const bought = enter();
  const opened = bought.positions[0];
  const stopPrice = opened.risk.stopPrice - 1;
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, {
        price: stopPrice,
        availableQuantity: opened.quantity,
      }),
    ),
    at + 120000,
  );
  assert.equal(queued.pending[0].side, 'sell');

  const nextSession = at + 2 * 60 * 60_000;
  const waiting = updateMarketState(
    queued,
    frame(
      nextSession,
      instrument(nextSession, {
        price: stopPrice,
        state: 'stale',
        sessionDate: '2026-09-12',
      }),
    ),
    nextSession,
  );
  assert.equal(waiting.pending.length, 1);
  assert.equal(waiting.positions.length, 1);

  const filled = updateMarketState(
    waiting,
    frame(
      nextSession + 60000,
      instrument(nextSession + 60000, {
        price: stopPrice,
        availableQuantity: opened.quantity,
        sessionDate: '2026-09-12',
      }),
    ),
    nextSession + 60000,
  );
  assert.equal(
    filled.pending.filter((pending) => pending.side === 'sell').length,
    0,
  );
  assert.equal(filled.positions.length, 0);
  assert.equal(filled.orders[0].quantity, opened.quantity);
});
test('order size is decided rung by rung and names the limit that bound it', () => {
  const capped = enter().orders[0].evidence.fillSizing;
  assert.equal(capped.boundBy, 'cap');
  assert.ok(capped.quantity < capped.riskQuantity);
  assert.ok(capped.weightPct <= MARKET_CONFIG.allocationPct + 1e-9);
  assert.equal(
    capped.quantity,
    Math.min(capped.capQuantity, capped.riskQuantity),
  );
  assert.ok(capped.stopDistancePct > 0);
  // A wider stop buys fewer shares for the same 0.5% budget, so risk binds first.
  const wide = instrument(at, {
    features: { ...instrument(at).features, atr14: 8 },
  });
  const volatile = updateMarketState(
    updateMarketState(start(), frame(at, wide), at),
    frame(
      at + 60000,
      instrument(at + 60000, {
        features: { ...instrument(at).features, atr14: 8 },
      }),
    ),
    at + 60000,
  ).orders[0].evidence.fillSizing;
  assert.equal(volatile.boundBy, 'risk');
  assert.ok(volatile.quantity < capped.quantity);
  assert.ok(volatile.stopDistancePct > capped.stopDistancePct);
  // Planned loss stays inside the per-trade budget on both paths.
  for (const sizing of [capped, volatile])
    assert.ok(sizing.quantity * sizing.riskPerShare <= sizing.riskBudget);
});
test('a ledger written before a setting existed gains its default on load', () => {
  const state = upgradeEvidenceState(createMarketState(at), at);
  const legacy = structuredClone(state);
  for (const config of [
    legacy.config,
    ...Object.values(legacy.comparisons).map((child) => child.config),
  ]) {
    delete config.trailActivateR;
    delete config.partialExitPct;
  }
  const loaded = upgradeEvidenceState(legacy, at);
  assert.equal(loaded.config.trailActivateR, MARKET_CONFIG.trailActivateR);
  assert.equal(loaded.config.partialExitPct, MARKET_CONFIG.partialExitPct);
  for (const child of Object.values(loaded.comparisons))
    assert.ok(Number.isFinite(child.config.trailActivateR));
  // The intraday comparison exits on its own clock, so it keeps scaling out off.
  assert.equal(
    loaded.comparisons[OBSERVATION_STRATEGY].config.partialExitPct,
    OBSERVATION_CONFIG.partialExitPct,
  );
  // Values the operator already chose are never overwritten by the preset.
  const tuned = structuredClone(loaded);
  tuned.config.atrTrailMultiple = 3;
  delete tuned.config.partialExitPct;
  assert.equal(upgradeEvidenceState(tuned, at).config.atrTrailMultiple, 3);
});
test('trading cost scales with thinness and volatility instead of one flat rate', () => {
  const model = (patch) =>
    costModel({ currency: 'USD', features: patch }, MARKET_CONFIG);
  const large = model({ averageTradingValue20: 2e9, atrPct: 2 });
  const thin = model({ averageTradingValue20: 2e7, atrPct: 2 });
  const wild = model({ averageTradingValue20: 2e9, atrPct: 12 });
  // A large, calm name pays exactly the configured baseline.
  assert.equal(large.slippageBps, MARKET_CONFIG.slippageBps);
  assert.equal(large.multiple, 1);
  assert.ok(thin.slippageBps > large.slippageBps);
  assert.equal(thin.basis, 'liquidity');
  assert.ok(wild.slippageBps > large.slippageBps);
  assert.equal(wild.basis, 'volatility');
  // The two axes take the worse case, they do not compound past the ceiling.
  const both = model({ averageTradingValue20: 2e7, atrPct: 12 });
  assert.equal(
    both.slippageBps,
    MARKET_CONFIG.slippageBps * MARKET_CONFIG.slippageIlliquidMultiple,
  );
  // Missing inputs cost the most, never the least.
  assert.equal(model({}).multiple, MARKET_CONFIG.slippageIlliquidMultiple);
  // A config without the setting keeps the old flat behaviour.
  assert.equal(
    costModel({ currency: 'USD', features: {} }, { feeBps: 5, slippageBps: 15 })
      .slippageBps,
    15,
  );
});
test('a wider assumed cost raises the per-share risk and shrinks the order', () => {
  const base = instrument(at);
  const liquid = {
    ...base,
    features: { ...base.features, averageTradingValue20: 2e9, atrPct: 2 },
  };
  const thin = {
    ...base,
    features: { ...base.features, averageTradingValue20: 2e7, atrPct: 12 },
  };
  const assessment = strategyAssessment(
    base,
    MARKET_CONFIG,
    [benchmark(at)],
    at,
  );
  const cheap = planRisk(liquid, assessment, MARKET_CONFIG, 10000);
  const dear = planRisk(thin, assessment, MARKET_CONFIG, 10000);
  assert.ok(dear.riskPerShare > cheap.riskPerShare);
  assert.ok(dear.maxQuantity < cheap.maxQuantity);
  assert.ok(dear.cost.slippageBps > cheap.cost.slippageBps);
  // The stop distance in ATR terms is unchanged; only the assumed cost moved.
  assert.ok(
    Math.abs(dear.stopDistancePct - cheap.stopDistancePct) <
      cheap.stopDistancePct * 0.01,
  );
});
test('return correlation measures the pair and reports an unusable overlap', () => {
  const series = (fn) =>
    Array.from({ length: 80 }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(3, '0')}`,
      close: fn(i),
      adjustedClose: fn(i),
    }));
  const wave = (i) => 100 + Math.sin(i / 3) * 5;
  assert.ok(returnCorrelation(series(wave), series(wave)) > 0.999);
  assert.ok(
    returnCorrelation(
      series(wave),
      series((i) => 200 - wave(i) * 1.5),
    ) < -0.9,
  );
  const drift = returnCorrelation(
    series(wave),
    series((i) => 100 + Math.cos(i / 7) * 4),
  );
  assert.ok(drift !== null && Math.abs(drift) < 0.9);
  // Too little shared history is unknown, never zero.
  assert.equal(
    returnCorrelation(series(wave).slice(0, 10), series(wave)),
    null,
  );
  assert.equal(returnCorrelation(series(wave), undefined), null);
});
const sizeFor = (state, target) => {
  const accountEquity =
    state.accounts.USD.cash +
    state.positions
      .filter((p) => p.currency === 'USD')
      .reduce((sum, p) => sum + p.quantity * p.lastPrice, 0);
  const assessment = strategyAssessment(
    target,
    state.config,
    [benchmark(at)],
    at,
  );
  return planSizing(
    state,
    target,
    'USD',
    accountEquity,
    planRisk(target, assessment, state.config, accountEquity, state.positions),
  );
};
test('a correlated cluster limits exposure that sector codes would miss', () => {
  // Two names in different sectors whose daily returns move together.
  const path = Array.from({ length: 80 }, (_, i) => 100 + Math.sin(i / 3) * 5);
  const bars = (scale) =>
    path.map((close, i) => ({
      date: `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}`,
      at: new Date(at - (80 - i) * 86_400_000).toISOString(),
      close: close * scale,
      adjustedClose: close * scale,
      high: close * scale * 1.02,
      low: close * scale * 0.98,
      volume: 1e6,
    }));
  const twin = instrument(at, {
    symbol: 'TWIN',
    name: 'Twin',
    sector: '통신서비스',
    bars: bars(1),
  });
  const held = instrument(at, { symbol: 'AAPL', bars: bars(2) });
  const state = start();
  state.instruments = [held, twin];
  state.positions = [
    {
      id: 'held-1',
      symbol: 'AAPL',
      name: 'Apple',
      currency: 'USD',
      quantity: 30,
      entryPrice: 100,
      lastPrice: 100,
      costBasis: 3000,
      openedAt: new Date(at).toISOString(),
      risk: { riskPerShare: 1, sector: '정보기술' },
    },
  ];
  const sizing = sizeFor(state, twin);
  // Different sector, so the sector rung sees nothing; the cluster does.
  assert.equal(sizing.sectorExposure, 0);
  assert.equal(sizing.clusterExposure, 3000);
  assert.equal(sizing.clusterMembers[0].symbol, 'AAPL');
  assert.ok(
    sizing.clusterMembers[0].correlation > MARKET_CONFIG.correlationThreshold,
  );
  assert.equal(sizing.boundBy, 'cluster');
  // An uncorrelated name is not pulled into the cluster.
  const other = instrument(at, {
    symbol: 'OTHR',
    sector: '통신서비스',
    bars: bars(1).map((bar, i) => ({
      ...bar,
      close: 100 + Math.cos(i / 11) * 6,
      adjustedClose: 100 + Math.cos(i / 11) * 6,
    })),
  });
  state.instruments = [held, other];
  const free = sizeFor(state, other);
  assert.equal(free.clusterExposure, 0);
  assert.notEqual(free.boundBy, 'cluster');
});
test('mean reversion is comparison-only and cannot be mixed into the active trend strategy', () => {
  const stock = instrument(at);
  stock.features = { ...stock.features, zScore20: -2, return5: -4 };
  const index = benchmark(at);
  index.features.return20 = -1;
  assert.equal(
    strategyAssessment(stock, MARKET_CONFIG, [index], at).eligible,
    false,
  );
  assert.equal(
    strategyAssessment(stock, MARKET_CONFIG, [index], at, 'mean-reversion')
      .eligible,
    true,
  );
});
test('pause cancels comparison pending orders and settings changes preserve fixed research settings', () => {
  const queued = updateMarketState(start(), frame(at), at);
  const paused = marketCommand(queued, { action: 'pause' }, at + 1000);
  assert.ok(
    Object.values(paused.comparisons).every(
      (s) => s.status === 'paused' && s.pending.length === 0,
    ),
  );
  const configured = marketCommand(
    paused,
    { action: 'configure', config: { ...paused.config, riskPerTradePct: 1 } },
    at + 2000,
  );
  assert.equal(configured.config.riskPerTradePct, 1);
  assert.equal(configured.comparisons.momentum.config.riskPerTradePct, 0.5);
});

function observationFrame(
  time,
  { stockPatch = {}, indexPatch = {}, list } = {},
) {
  const index = benchmark(time);
  index.features.return20 = -1; // SIDEWAYS; the main research router must wait.
  Object.assign(index, indexPatch);
  return {
    collectedAt: iso(time),
    instruments: list ?? [
      instrument(time, { entryUniverseAllowed: true, ...stockPatch }),
    ],
    benchmarks: [index],
  };
}
const observationAccount = (state) => state.comparisons[OBSERVATION_STRATEGY];
function observationEntered() {
  return updateMarketState(
    updateMarketState(start(), observationFrame(at), at),
    observationFrame(at + 60_000),
    at + 60_000,
  );
}
function populatedObservation() {
  let state = start();
  for (let cycle = 0; cycle < 4; cycle += 1) {
    const opened = at + cycle * 33 * 60_000;
    const makeFrame = (time) =>
      observationFrame(time, {
        list: ['A', 'B'].map((suffix) =>
          instrument(time, {
            symbol: `OBS-${cycle}-${suffix}`,
            entryUniverseAllowed: true,
          }),
        ),
      });
    for (const minute of cycle < 3 ? [0, 1, 31, 32] : [0, 1]) {
      const time = opened + minute * 60_000;
      state = updateMarketState(state, makeFrame(time), time);
    }
  }
  assert.equal(observationAccount(state).orderCount, 14);
  assert.equal(observationAccount(state).positions.length, 2);
  return state;
}
const swingAccount = (state) => state.comparisons[SWING_STRATEGY];
function swingFrame(time, { stockPatch = {}, indexPatch = {} } = {}) {
  const stock = instrument(time, {
    entryUniverseAllowed: true,
    features: {
      ...instrument(time).features,
      sma60: 110,
      return60: -2,
    },
    indicators: {
      ...instrument(time).indicators,
      volumeRatio: 0.8,
    },
    ...stockPatch,
  });
  const index = benchmark(time, {
    features: { ...benchmark(time).features, return20: -1 },
    ...indexPatch,
  });
  return frame(time, stock, index);
}
function swingEntered() {
  return updateMarketState(
    updateMarketState(start(), swingFrame(at), at),
    swingFrame(at + 60_000),
    at + 60_000,
  );
}

test('observation migration is additive, preserves every existing account and is idempotent', () => {
  const existing = enter();
  delete existing.comparisons[OBSERVATION_STRATEGY];
  existing.strategies = existing.strategies.filter(
    (s) => s.id !== OBSERVATION_STRATEGY,
  );
  const before = structuredClone(existing);
  const upgraded = upgradeEvidenceState(existing, at + 120_000);
  assert.deepEqual(existing, before, 'migration does not mutate its input');
  for (const key of [
    'accounts',
    'orders',
    'pending',
    'positions',
    'config',
    'strategySelection',
    'startedResearchAt',
  ])
    assert.deepEqual(upgraded[key], before[key], key);
  for (const id of ['momentum', 'breakout', 'mean-reversion'])
    assert.deepEqual(upgraded.comparisons[id], before.comparisons[id]);
  const child = observationAccount(upgraded);
  assert.equal(child.status, 'running');
  assert.equal(child.orderCount, 0);
  assert.equal(child.accounts.USD.cash, 10000);
  assert.deepEqual(child.config, OBSERVATION_CONFIG);
  assert.equal(child.portfolioId, 'short-term');
  assert.equal(child.horizon, 'intraday');
  assert.deepEqual(upgraded.comparisons[SWING_STRATEGY].config, SWING_CONFIG);
  assert.equal(upgradeEvidenceState(upgraded, at + 180_000), upgraded);
});

test('horizon migration preserves the populated observation ledger and only adds its metadata', () => {
  const deployed = populatedObservation();
  delete deployed.comparisons[SWING_STRATEGY];
  deployed.strategies = deployed.strategies.filter(
    (item) => item.id !== SWING_STRATEGY,
  );
  delete deployed.comparisons[OBSERVATION_STRATEGY].portfolioId;
  delete deployed.comparisons[OBSERVATION_STRATEGY].horizon;
  const input = structuredClone(deployed);
  const existingObservation = structuredClone(
    deployed.comparisons[OBSERVATION_STRATEGY],
  );
  const upgraded = upgradeEvidenceState(deployed, at + 120_000);

  assert.deepEqual(
    deployed,
    input,
    'migration does not mutate persisted state',
  );
  assert.deepEqual(upgraded.accounts, input.accounts);
  assert.deepEqual(upgraded.orders, input.orders);
  assert.deepEqual(upgraded.positions, input.positions);
  for (const id of ['momentum', 'breakout', 'mean-reversion'])
    assert.deepEqual(upgraded.comparisons[id], input.comparisons[id]);
  assert.deepEqual(upgraded.comparisons[OBSERVATION_STRATEGY], {
    ...existingObservation,
    portfolioId: 'short-term',
    horizon: 'intraday',
  });
  assert.equal(
    upgraded.comparisons[OBSERVATION_STRATEGY].id,
    'market-v1-compare-observation-baseline',
  );
  assert.equal(upgraded.comparisons[OBSERVATION_STRATEGY].orderCount, 14);
  assert.equal(upgraded.comparisons[OBSERVATION_STRATEGY].positions.length, 2);

  const swing = upgraded.comparisons[SWING_STRATEGY];
  assert.equal(swing.id, 'market-v1-compare-swing-position');
  assert.equal(swing.portfolioId, 'long-term');
  assert.equal(swing.horizon, 'swing');
  assert.equal(swing.status, 'running');
  assert.equal(swing.orderCount, 0);
  assert.deepEqual(swing.config, SWING_CONFIG);
  assert.equal(upgradeEvidenceState(upgraded, at + 180_000), upgraded);
});

test('horizon migration repairs existing swing metadata without resetting its ledger', () => {
  const deployed = swingEntered();
  delete swingAccount(deployed).portfolioId;
  delete swingAccount(deployed).horizon;
  const before = structuredClone(swingAccount(deployed));
  const upgraded = upgradeEvidenceState(deployed, at + 120_000);
  assert.deepEqual(swingAccount(upgraded), {
    ...before,
    portfolioId: 'long-term',
    horizon: 'swing',
  });
  assert.deepEqual(swingAccount(deployed), before);
  assert.equal(upgradeEvidenceState(upgraded, at + 180_000), upgraded);
});

test('short-term and swing balances, daily loss stops and settings remain independent', () => {
  const state = start();
  observationAccount(state).accounts.USD.cash = 9800;
  const queued = updateMarketState(state, observationFrame(at), at);
  assert.equal(observationAccount(queued).accounts.USD.blocked, true);
  assert.equal(observationAccount(queued).pending.length, 0);
  assert.equal(swingAccount(queued).accounts.USD.blocked, false);
  assert.equal(swingAccount(queued).pending.length, 1);
  const bought = updateMarketState(
    queued,
    observationFrame(at + 60_000),
    at + 60_000,
  );
  assert.equal(observationAccount(bought).accounts.USD.cash, 9800);
  assert.equal(observationAccount(bought).orderCount, 0);
  assert.equal(swingAccount(bought).orderCount, 1);
  assert.equal(bought.accounts.USD.cash, 10000);
  const paused = marketCommand(bought, { action: 'pause' }, at + 120_000);
  const configured = marketCommand(
    paused,
    {
      action: 'configure',
      config: { ...paused.config, allocationPct: 25, dailyLossPct: 10 },
    },
    at + 180_000,
  );
  assert.deepEqual(observationAccount(configured).config, OBSERVATION_CONFIG);
  assert.deepEqual(swingAccount(configured).config, SWING_CONFIG);
});

test('swing account enters SIDEWAYS with exactly three of five trend signals and isolated risk settings', () => {
  const assessment = strategyAssessment(
    swingFrame(at).instruments[0],
    SWING_CONFIG,
    swingFrame(at).benchmarks,
    at,
    SWING_STRATEGY,
  );
  assert.equal(assessment.regime.code, 'SIDEWAYS');
  assert.equal(assessment.eligible, true);
  assert.equal(
    assessment.candidates.find((item) => item.id === SWING_STRATEGY)
      .signalScore,
    3,
  );

  const queued = updateMarketState(start(), swingFrame(at), at);
  assert.equal(queued.pending.length, 0, 'main router remains unchanged');
  assert.equal(swingAccount(queued).pending.length, 1);
  const bought = updateMarketState(
    queued,
    swingFrame(at + 60_000),
    at + 60_000,
  );
  const child = swingAccount(bought);
  assert.equal(child.orderCount, 1);
  assert.equal(child.positions.length, 1);
  assert.equal(child.positions[0].risk.strategyId, SWING_STRATEGY);
  assert.equal(child.orders[0].evidence.strategyId, SWING_STRATEGY);
  assert.ok(child.positions[0].costBasis <= 800);
  assert.ok(
    child.positions[0].risk.riskPerShare * child.positions[0].quantity <= 35,
  );
  assert.deepEqual(child.config, SWING_CONFIG);
  assert.equal(child.marketData.realOrders, false);

  const priceBelowSmaButThreeOthersPass = swingFrame(at, {
    stockPatch: {
      price: 99,
      features: {
        ...instrument(at).features,
        sma60: 90,
        return60: 2,
      },
      indicators: {
        ...instrument(at).indicators,
        volumeRatio: 0.5,
      },
    },
  });
  const scoreOnlyAssessment = strategyAssessment(
    priceBelowSmaButThreeOthersPass.instruments[0],
    SWING_CONFIG,
    priceBelowSmaButThreeOthersPass.benchmarks,
    at,
    SWING_STRATEGY,
  );
  assert.equal(
    scoreOnlyAssessment.candidates.find((item) => item.id === SWING_STRATEGY)
      .signalScore,
    3,
  );
  assert.equal(
    scoreOnlyAssessment.eligible,
    true,
    'the five signals are equal votes; price above SMA20 is not a hidden mandatory gate',
  );
});

test('swing account rejects fewer than three signals, high volatility, downtrends and invalid benchmarks', () => {
  const twoSignals = swingFrame(at, {
    stockPatch: {
      features: {
        ...instrument(at).features,
        sma60: 110,
        return20: -2,
        return60: -2,
      },
    },
  });
  let after = updateMarketState(start(), twoSignals, at);
  assert.equal(swingAccount(after).pending.length, 0);
  assert.equal(
    swingAccount(after).instruments[0].assessment.candidates.find(
      (item) => item.id === SWING_STRATEGY,
    ).signalScore,
    2,
  );

  for (const indexPatch of [
    {
      features: {
        ...benchmark(at).features,
        return20: -1,
        realizedVol20: 50,
      },
    },
    {
      price: 90,
      features: {
        ...benchmark(at).features,
        return20: -1,
        sma20: 95,
        sma60: 100,
      },
    },
    { state: 'closed' },
    {
      features: {
        ...benchmark(at).features,
        return20: -1,
        realizedVol20: NaN,
      },
    },
  ]) {
    after = updateMarketState(start(), swingFrame(at, { indexPatch }), at);
    assert.equal(
      swingAccount(after).pending.length,
      0,
      JSON.stringify(indexPatch),
    );
  }
});

test('swing account queues ATR, market, SMA60 and 30-day exits without a real-order route', async (t) => {
  await t.test('ATR stop', () => {
    const bought = swingEntered();
    const after = updateMarketState(
      bought,
      swingFrame(at + 120_000, { stockPatch: { price: 100 } }),
      at + 120_000,
    );
    assert.match(swingAccount(after).pending[0].reason, /ATR/);
    assert.equal(swingAccount(after).pending[0].strategyId, SWING_STRATEGY);
  });

  await t.test('panic regime', () => {
    const bought = swingEntered();
    const after = updateMarketState(
      bought,
      swingFrame(at + 120_000, {
        indexPatch: {
          features: {
            ...benchmark(at + 120_000).features,
            return20: -1,
            dayChangePct: -4,
          },
        },
      }),
      at + 120_000,
    );
    assert.match(swingAccount(after).pending[0].reason, /시장 상태 악화/);
  });

  await t.test(
    'high volatility alone holds but an underlying downtrend exits',
    () => {
      const bought = swingEntered();
      for (const downtrend of [false, true]) {
        const after = updateMarketState(
          bought,
          swingFrame(at + 120_000, {
            indexPatch: {
              price: downtrend ? 90 : 105,
              features: {
                ...benchmark(at + 120_000).features,
                sma20: downtrend ? 95 : 100,
                sma60: downtrend ? 100 : 95,
                realizedVol20: 50,
              },
            },
          }),
          at + 120_000,
        );
        if (downtrend)
          assert.match(swingAccount(after).pending[0].reason, /시장 상태 악화/);
        else assert.equal(swingAccount(after).pending.length, 0);
      }
    },
  );

  await t.test('SMA60 break', () => {
    const bought = swingEntered();
    const after = updateMarketState(
      bought,
      swingFrame(at + 120_000, {
        stockPatch: {
          price: 103,
          indicators: {
            ...instrument(at + 120_000).indicators,
            volumeRatio: 0.8,
            sma60: 104,
          },
        },
      }),
      at + 120_000,
    );
    assert.match(swingAccount(after).pending[0].reason, /60일 평균/);
  });

  await t.test('30-day maximum holding period', () => {
    const bought = swingEntered();
    swingAccount(bought).positions[0].openedAt = iso(at - 31 * 86_400_000);
    const after = updateMarketState(
      bought,
      swingFrame(at + 120_000),
      at + 120_000,
    );
    assert.match(swingAccount(after).pending[0].reason, /최대 보유 일수/);
  });
});

test('observation baseline can enter SIDEWAYS and HIGH_VOLATILITY without changing the research router', () => {
  for (const volatility of [15, 50]) {
    const makeFrame = (time) =>
      observationFrame(time, {
        indexPatch: {
          features: {
            ...benchmark(time).features,
            return20: -1,
            realizedVol20: volatility,
          },
        },
        stockPatch: {
          indicators: { ...instrument(time).indicators, volumeRatio: 0.2 },
        },
      });
    const queued = updateMarketState(start(), makeFrame(at), at);
    assert.equal(queued.pending.length, 0);
    assert.equal(observationAccount(queued).pending.length, 1);
    assert.equal(observationAccount(queued).orders.length, 0);
    const repeated = updateMarketState(queued, makeFrame(at), at + 10_000);
    assert.equal(observationAccount(repeated).orders.length, 0);
    const bought = updateMarketState(
      repeated,
      makeFrame(at + 60_000),
      at + 60_000,
    );
    const child = observationAccount(bought);
    assert.equal(bought.orderCount, 0);
    assert.equal(child.orderCount, 1);
    assert.equal(
      child.pending.length,
      0,
      'high volatility does not immediately queue an exit',
    );
    assert.equal(child.positions[0].risk.strategyId, OBSERVATION_STRATEGY);
    assert.ok(child.positions[0].costBasis <= 200);
    assert.ok(
      child.positions[0].risk.riskPerShare * child.positions[0].quantity <= 10,
    );
    assert.equal(child.orders[0].evidence.strategyId, OBSERVATION_STRATEGY);
    assert.equal(child.orders[0].synthetic, false);
    assert.ok(child.orders[0].price > 105);
    assert.ok(child.orders[0].fee > 0);
  }
});

test('observation baseline skips unaffordable liquid names and preserves the two-position cap', () => {
  const list = (time) => [
    instrument(time, {
      symbol: 'EXPENSIVE',
      price: 1000,
      entryUniverseAllowed: true,
    }),
    ...['LOW', 'HIGH', 'THIRD'].map((symbol, i) =>
      instrument(time, {
        symbol,
        entryUniverseAllowed: true,
        features: {
          ...instrument(time).features,
          averageTradingValue20: [2e7, 5e7, 1e7][i],
        },
      }),
    ),
  ];
  const queued = updateMarketState(
    start(),
    observationFrame(at, { list: list(at) }),
    at,
  );
  assert.deepEqual(
    observationAccount(queued).pending.map((p) => p.symbol),
    ['HIGH', 'LOW'],
  );
  const next = list(at + 60_000).reverse();
  next.forEach((stock) => {
    stock.selectionReason = 'changed ranking';
  });
  const bought = updateMarketState(
    queued,
    observationFrame(at + 60_000, { list: next }),
    at + 60_000,
  );
  assert.equal(observationAccount(bought).orderCount, 2);
  assert.equal(observationAccount(bought).positions.length, 2);
  assert.equal(observationAccount(bought).pending.length, 0);
});

test('observation baseline cannot bypass panic, downtrend, stale, closed or invalid benchmark data', () => {
  const patches = [
    { state: 'closed' },
    { state: 'stale' },
    { synthetic: true },
    { at: iso(at - 600_000) },
    { receivedAt: iso(at + 1000) },
    { features: { ...benchmark(at).features, dayChangePct: -4 } },
    {
      price: 90,
      features: { ...benchmark(at).features, sma20: 95, sma60: 100 },
    },
    {
      price: 90,
      features: {
        ...benchmark(at).features,
        sma20: 95,
        sma60: 100,
        realizedVol20: 50,
      },
    },
    { features: { ...benchmark(at).features, asOf: '2026-09-09' } },
  ];
  for (const indexPatch of patches) {
    const after = updateMarketState(
      start(),
      observationFrame(at, { indexPatch }),
      at,
    );
    assert.equal(
      observationAccount(after).pending.length,
      0,
      JSON.stringify(indexPatch),
    );
    assert.equal(observationAccount(after).orderCount, 0);
  }
});

test('observation baseline preserves quote validity, universe membership, liquidity and risk guards', () => {
  for (const stockPatch of [
    { state: 'closed' },
    { state: 'stale' },
    { synthetic: true },
    { at: iso(at - 600_000) },
    { receivedAt: iso(at + 1000) },
    { availableQuantity: 0 },
    { tradable: false },
    { price: NaN },
    { entryUniverseAllowed: false },
    { entryUniverseAllowed: undefined },
    { excludedReason: 'ETF 제외' },
    { features: { ...instrument(at).features, averageTradingValue20: 1000 } },
    { features: { ...instrument(at).features, atr14: 100 } },
  ]) {
    const after = updateMarketState(
      start(),
      observationFrame(at, { stockPatch }),
      at,
    );
    assert.equal(
      observationAccount(after).pending.length,
      0,
      JSON.stringify(stockPatch),
    );
  }
  const blocked = start();
  observationAccount(blocked).accounts.USD.blocked = true;
  assert.equal(
    observationAccount(updateMarketState(blocked, observationFrame(at), at))
      .pending.length,
    0,
  );
  const queued = updateMarketState(start(), observationFrame(at), at);
  const cancelled = updateMarketState(
    queued,
    observationFrame(at + 60_000, {
      stockPatch: { entryUniverseAllowed: false },
    }),
    at + 60_000,
  );
  assert.equal(observationAccount(cancelled).orderCount, 0);
  assert.equal(observationAccount(cancelled).pending.length, 0);
  const panic = updateMarketState(
    queued,
    observationFrame(at + 60_000, {
      indexPatch: { features: { ...benchmark(at).features, dayChangePct: -4 } },
    }),
    at + 60_000,
  );
  assert.equal(observationAccount(panic).orderCount, 0);
  assert.equal(observationAccount(panic).pending.length, 0);
});

test('observation baseline records a costed round trip after 30 minutes with a later real quote', () => {
  const bought = observationEntered();
  const deadline = at + 31 * 60_000;
  const stale = updateMarketState(
    bought,
    observationFrame(deadline, { stockPatch: { state: 'stale' } }),
    deadline,
  );
  assert.equal(observationAccount(stale).pending.length, 0);
  const exit = updateMarketState(stale, observationFrame(deadline), deadline);
  assert.equal(observationAccount(exit).orderCount, 1);
  assert.equal(observationAccount(exit).pending[0].side, 'sell');
  assert.match(observationAccount(exit).pending[0].reason, /30분/);
  const same = updateMarketState(
    exit,
    observationFrame(deadline),
    deadline + 10_000,
  );
  assert.equal(observationAccount(same).orderCount, 1);
  const sold = updateMarketState(
    same,
    observationFrame(deadline + 60_000),
    deadline + 60_000,
  );
  const child = observationAccount(sold);
  assert.equal(child.orderCount, 2);
  assert.equal(child.positions.length, 0);
  assert.equal(
    child.pending.length,
    0,
    'same-symbol same-day reentry remains blocked',
  );
  assert.equal(child.orders[0].side, 'sell');
  assert.equal(child.orders[0].evidence.strategyId, OBSERVATION_STRATEGY);
  assert.ok(child.orders[0].price < 105);
  assert.ok(
    child.accounts.USD.realizedPnl < 0,
    'unchanged market prices still incur real model costs',
  );
  assert.ok(
    Math.abs(child.accounts.USD.cash - 10000 - child.accounts.USD.realizedPnl) <
      0.001,
  );
});

test('observation baseline honors ATR exits, end-of-session entry cutoff and pause cancellation', () => {
  const bought = observationEntered();
  const exit = updateMarketState(
    bought,
    observationFrame(at + 120_000, { stockPatch: { price: 100 } }),
    at + 120_000,
  );
  assert.match(observationAccount(exit).pending[0].reason, /ATR/);
  const closedSoon = observationFrame(at, {
    stockPatch: { sessionEnd: iso(at + 40 * 60_000) },
  });
  assert.equal(
    observationAccount(updateMarketState(start(), closedSoon, at)).pending
      .length,
    0,
  );
  const closing = updateMarketState(
    bought,
    observationFrame(at + 120_000, {
      stockPatch: { sessionEnd: iso(at + 12 * 60_000) },
    }),
    at + 120_000,
  );
  assert.match(observationAccount(closing).pending[0].reason, /장 마감/);
  const paused = marketCommand(closing, { action: 'pause' }, at + 130_000);
  assert.equal(observationAccount(paused).status, 'paused');
  assert.equal(observationAccount(paused).pending.length, 0);
  const observed = updateMarketState(
    paused,
    observationFrame(at + 180_000),
    at + 180_000,
  );
  assert.equal(observationAccount(observed).orderCount, 1);
});

test('opening the sideways regime trades it smaller, not at full size', () => {
  const index = benchmark(at);
  // Price under the 20-day average but the averages still stacked up: neither a
  // clear uptrend nor a downtrend.
  index.price = 99;
  index.features = { ...index.features, sma20: 100, sma60: 95, return20: 1 };
  const stock = instrument(at);
  const closed = strategyAssessment(stock, MARKET_CONFIG, [index], at);
  assert.equal(closed.regime.code, 'SIDEWAYS');
  assert.equal(closed.eligible, false, '기본값은 기존 동작을 유지해야 합니다');
  assert.equal(planRisk(stock, closed, MARKET_CONFIG, 10000), null);

  const opened = { ...MARKET_CONFIG, sidewaysRiskMultiple: 0.5 };
  const open = strategyAssessment(stock, opened, [index], at);
  assert.equal(open.eligible, true);
  assert.match(
    open.checks.find((c) => c.label.includes('시장')).value,
    /위험 50%로 축소/,
  );
  const half = planRisk(stock, open, opened, 10000);
  const full = planRisk(
    stock,
    strategyAssessment(stock, opened, [benchmark(at)], at),
    opened,
    10000,
  );
  assert.equal(half.regimeRiskMultiple, 0.5);
  assert.equal(full.regimeRiskMultiple, 1);
  // Same stock, same stop: only the budget differs, so the size halves.
  assert.ok(Math.abs(half.riskBudget - full.riskBudget / 2) < 1e-9);
  assert.ok(half.maxQuantity < full.maxQuantity);
  assert.equal(half.stopPrice, full.stopPrice);
});

test('the sideways knob does not touch the swing or intraday accounts', () => {
  const index = benchmark(at);
  index.price = 99;
  index.features = { ...index.features, sma20: 100, sma60: 95, return20: 1 };
  const stock = instrument(at);
  for (const strategy of [SWING_STRATEGY, OBSERVATION_STRATEGY]) {
    const config =
      strategy === SWING_STRATEGY ? SWING_CONFIG : OBSERVATION_CONFIG;
    const assessment = strategyAssessment(stock, config, [index], at, strategy);
    if (!assessment.eligible) continue;
    const plan = planRisk(stock, assessment, config, 10000);
    assert.ok(plan, `${strategy}는 자체 규칙으로 진입할 수 있어야 합니다`);
    assert.equal(plan.regimeRiskMultiple, 1);
  }
});

// KRX daily band. Engine rules key on `priceLimits`, which only KRW quotes carry.
const upperBand = { referencePrice: 81, upper: 105, lower: 57, tick: 1 };

test('a buy is refused at a locked upper limit and never fills above the band', () => {
  const locked = updateMarketState(
    updateMarketState(
      start(),
      frame(at, instrument(at, { priceLimits: upperBand })),
      at,
    ),
    frame(at + 60000, instrument(at + 60000, { priceLimits: upperBand })),
    at + 60000,
  );
  assert.equal(locked.positions.length, 0);
  assert.equal(locked.pending.length, 0);
  assert.ok(locked.events.some((event) => /상한가/.test(event.reason)));

  const queued = updateMarketState(start(), frame(at), at);
  assert.equal(queued.pending[0].side, 'buy');
  const cancelled = updateMarketState(
    queued,
    frame(at + 60000, instrument(at + 60000, { priceLimits: upperBand })),
    at + 60000,
  );
  assert.equal(cancelled.positions.length, 0);
  assert.ok(
    cancelled.events.some((event) =>
      /상한가 .* 대기 매수 취소/.test(event.reason),
    ),
  );

  // Just under the limit the buy fills, but slippage stops at the band.
  const near = { referencePrice: 81, upper: 105.05, lower: 57, tick: 0.01 };
  const bounded = updateMarketState(
    updateMarketState(
      start(),
      frame(at, instrument(at, { priceLimits: near })),
      at,
    ),
    frame(at + 60000, instrument(at + 60000, { priceLimits: near })),
    at + 60000,
  );
  assert.equal(bounded.positions.length, 1);
  assert.equal(bounded.orders[0].price, 105.05);
});

test('a stop exit waits out a locked lower limit and fills once the band opens', () => {
  const bought = enter();
  const opened = bought.positions[0];
  const stopPrice = opened.risk.stopPrice - 1;
  const lowerBand = {
    referencePrice: 150,
    upper: 195,
    lower: stopPrice,
    tick: 0.01,
  };
  const queued = updateMarketState(
    bought,
    frame(
      at + 120000,
      instrument(at + 120000, {
        price: stopPrice,
        availableQuantity: opened.quantity,
      }),
    ),
    at + 120000,
  );
  assert.equal(queued.pending[0].side, 'sell');
  const locked = updateMarketState(
    queued,
    frame(
      at + 180000,
      instrument(at + 180000, {
        price: stopPrice,
        availableQuantity: opened.quantity,
        priceLimits: lowerBand,
      }),
    ),
    at + 180000,
  );
  assert.equal(locked.positions.length, 1);
  assert.equal(locked.pending.filter((item) => item.side === 'sell').length, 1);
  const released = updateMarketState(
    locked,
    frame(
      at + 240000,
      instrument(at + 240000, {
        price: stopPrice + 0.5,
        availableQuantity: opened.quantity,
        priceLimits: lowerBand,
      }),
    ),
    at + 240000,
  );
  assert.equal(released.positions.length, 0);
  assert.equal(released.orders[0].side, 'sell');
  assert.equal(released.orders[0].quantity, opened.quantity);
  assert.ok(released.orders[0].price >= lowerBand.lower);
});

test('a locked upper limit still sells an exit that thin prints would have stranded', () => {
  const bought = observationEntered();
  const held = observationAccount(bought).positions[0];
  const locked = { priceLimits: upperBand, availableQuantity: 0 };
  const deadline = at + 31 * 60_000;
  const exit = updateMarketState(
    bought,
    observationFrame(deadline, { stockPatch: locked }),
    deadline,
  );
  assert.equal(observationAccount(exit).pending[0].side, 'sell');

  const sold = updateMarketState(
    exit,
    observationFrame(deadline + 60_000, { stockPatch: locked }),
    deadline + 60_000,
  );
  const child = observationAccount(sold);
  assert.equal(child.positions.length, 0);
  assert.equal(child.orders[0].side, 'sell');
  assert.equal(child.orders[0].quantity, held.quantity);
  assert.ok(child.orders[0].price <= upperBand.upper);

  // The same thin print without a locked band keeps the exit waiting.
  const thin = updateMarketState(
    exit,
    observationFrame(deadline + 60_000, {
      stockPatch: { availableQuantity: 0 },
    }),
    deadline + 60_000,
  );
  assert.equal(observationAccount(thin).positions.length, 1);
});

test('research switches raise the swing vote count and silence structure exits only when set', () => {
  const stock = swingFrame(at).instruments[0];
  const benchmarks = swingFrame(at).benchmarks;
  const swingOf = (config) =>
    strategyAssessment(
      stock,
      config,
      benchmarks,
      at,
      SWING_STRATEGY,
    ).candidates.find((item) => item.id === SWING_STRATEGY);
  assert.equal(swingOf(SWING_CONFIG).eligible, true);
  const stricter = swingOf({ ...SWING_CONFIG, swingMinSignals: 4 });
  assert.equal(stricter.signalScore, 3);
  assert.equal(stricter.eligible, false);
  assert.ok(stricter.checks.some((item) => /5개 중 4개/.test(item.label)));

  const smaBreak = (time) =>
    swingFrame(time, {
      stockPatch: {
        price: 103,
        indicators: {
          ...instrument(time).indicators,
          volumeRatio: 0.8,
          sma60: 104,
        },
      },
    });
  const bought = swingEntered();
  swingAccount(bought).config = { ...SWING_CONFIG, structureExit: 0 };
  const held = updateMarketState(bought, smaBreak(at + 120_000), at + 120_000);
  assert.equal(swingAccount(held).pending.length, 0);
  // Stops still fire with the switch off.
  const stopped = updateMarketState(
    bought,
    swingFrame(at + 120_000, { stockPatch: { price: 100 } }),
    at + 120_000,
  );
  assert.match(swingAccount(stopped).pending[0].reason, /ATR/);
});

test('round-two swing gates: trend-only market and the index 200-day average', () => {
  const swingOf = (frameValue, config) =>
    strategyAssessment(
      frameValue.instruments[0],
      config,
      frameValue.benchmarks,
      at,
      SWING_STRATEGY,
    ).candidates.find((item) => item.id === SWING_STRATEGY);
  // The fixture market is SIDEWAYS.
  const sideways = swingFrame(at);
  assert.equal(swingOf(sideways, SWING_CONFIG).eligible, true);
  assert.equal(
    swingOf(sideways, { ...SWING_CONFIG, swingTrendOnly: 1 }).eligible,
    false,
  );
  const trending = swingFrame(at, {
    indexPatch: {
      features: { ...benchmark(at).features, return20: 2 },
    },
  });
  assert.equal(
    swingOf(trending, { ...SWING_CONFIG, swingTrendOnly: 1 }).eligible,
    true,
  );

  const gated = { ...SWING_CONFIG, swingIndexSma200: 1 };
  const withSma200 = (sma200) =>
    swingFrame(at, {
      indexPatch: {
        features: { ...benchmark(at).features, return20: -1, sma200 },
      },
    });
  assert.equal(swingOf(withSma200(100), gated).eligible, true);
  assert.equal(swingOf(withSma200(110), gated).eligible, false);
  assert.equal(
    swingOf(withSma200(null), gated).eligible,
    false,
    'an unknown long average blocks entry',
  );
  assert.equal(swingOf(withSma200(110), SWING_CONFIG).eligible, true);
});

// Frame where the frozen B2 rules pass: four of five swing signals and the
// index above its 200-day average in a SIDEWAYS market.
function b2Frame(time, symbols = ['AAPL'], stockPatch = {}) {
  const index = benchmark(time, {
    features: { ...benchmark(time).features, return20: -1, sma200: 100 },
  });
  return {
    collectedAt: iso(time),
    instruments: symbols.map((symbol) =>
      instrument(time, {
        symbol,
        entryUniverseAllowed: true,
        features: { ...instrument(time).features, sma60: 95, return60: -2 },
        indicators: { ...instrument(time).indicators, volumeRatio: 0.8 },
        ...stockPatch,
      }),
    ),
    benchmarks: [index],
  };
}
const b2Account = (state) => state.comparisons['b2-signals'];
const tossAccount = (state) => state.comparisons['toss-rehearsal'];

test('featured accounts are added to an existing ledger without touching it, once', () => {
  const existing = enter();
  delete existing.comparisons['b2-signals'];
  delete existing.comparisons['toss-rehearsal'];
  const before = structuredClone(existing);
  const upgraded = upgradeEvidenceState(existing, at + 120_000);
  assert.deepEqual(existing, before, 'migration does not mutate its input');
  for (const id of Object.keys(before.comparisons))
    assert.deepEqual(upgraded.comparisons[id], before.comparisons[id], id);
  for (const key of ['accounts', 'orders', 'positions', 'config'])
    assert.deepEqual(upgraded[key], before[key], key);
  const b2 = b2Account(upgraded);
  const toss = tossAccount(upgraded);
  assert.deepEqual(b2.config, B2_SIGNALS_CONFIG);
  assert.deepEqual(toss.config, TOSS_REHEARSAL_CONFIG);
  assert.equal(b2.accounts.KRW.initialCash, 50_000_000);
  assert.equal(b2.accounts.USD.cash, 50_000);
  assert.equal(toss.accounts.KRW.cash, 500_000);
  assert.equal(toss.accounts.USD.initialCash, 360);
  assert.equal(toss.accounts.USD.dayStartEquity, 360);
  assert.equal(b2.displayName, 'B2 전체 신호');
  assert.equal(toss.featured, true);
  assert.equal(b2.status, 'running');
  assert.equal(upgradeEvidenceState(upgraded, at + 180_000), upgraded);
});

test('the B2 signal account takes every signal instead of stopping at four names', () => {
  const symbols = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
  const filled = updateMarketState(
    updateMarketState(start(), b2Frame(at, symbols), at),
    b2Frame(at + 60_000, symbols),
    at + 60_000,
  );
  assert.equal(b2Account(filled).positions.length, 6);
  // The original swing account keeps its four-name cap on the same signals.
  assert.ok(swingAccount(filled).positions.length <= 4);
  for (const position of b2Account(filled).positions)
    assert.equal(position.risk.strategyId, SWING_STRATEGY);
});

test('the Toss rehearsal buys fractional US shares and scales out a fraction', () => {
  const bought = updateMarketState(
    updateMarketState(start(), b2Frame(at), at),
    b2Frame(at + 60_000),
    at + 60_000,
  );
  const toss = tossAccount(bought);
  assert.equal(toss.positions.length, 1);
  const held = toss.positions[0];
  assert.ok(held.quantity > 0 && held.quantity < 1, `${held.quantity}`);
  assert.equal(Number(held.quantity.toFixed(4)), held.quantity);
  // One percent of $360 at risk, within the 25% cap.
  assert.ok(held.risk.riskPerShare * held.quantity <= 3.6 + 1e-9);
  assert.ok(held.quantity * held.entryPrice <= 90 + 1e-9);
  assert.ok(toss.accounts.USD.cash < 360);

  // At the reward target half of the fractional position is sold.
  const target = held.risk.targetPrice + 0.5;
  const queued = updateMarketState(
    bought,
    b2Frame(at + 120_000, ['AAPL'], { price: target }),
    at + 120_000,
  );
  assert.equal(tossAccount(queued).pending[0].exitKind, 'partial');
  const scaled = updateMarketState(
    queued,
    b2Frame(at + 180_000, ['AAPL'], { price: target }),
    at + 180_000,
  );
  const after = tossAccount(scaled);
  assert.equal(after.orders[0].side, 'sell');
  assert.ok(after.orders[0].quantity > 0 && after.orders[0].quantity < 1);
  assert.ok(
    Math.abs(
      after.positions[0].quantity + after.orders[0].quantity - held.quantity,
    ) < 1e-9,
  );
  assert.equal(after.positions[0].risk.partialExitDone, true);
});

test('whole-share accounts never size a fraction', () => {
  const filled = updateMarketState(
    updateMarketState(start(), b2Frame(at), at),
    b2Frame(at + 60_000),
    at + 60_000,
  );
  for (const account of [b2Account(filled), swingAccount(filled)])
    for (const position of account.positions)
      assert.ok(Number.isInteger(position.quantity));
});

test('broker costs are charged by market and a Korean sale also pays its tax', async () => {
  const { costModel } = await import('../src/trading/features.mjs');
  const config = {
    ...SWING_CONFIG,
    krwFeeBps: 1.5,
    usdFeeBps: 10,
    sellTaxBps: 15,
  };
  const usd = costModel({ currency: 'USD', features: {} }, config);
  const krw = costModel({ currency: 'KRW', features: {} }, config);
  assert.equal(usd.feeBps, 10);
  assert.equal(usd.sellTaxBps, 0, 'no transaction tax on US shares');
  assert.equal(krw.feeBps, 1.5);
  assert.equal(krw.sellTaxBps, 15);
  assert.equal(krw.roundTripCostBps, 18);
  // A config without the per-market keys keeps the single flat rate.
  const flat = costModel({ currency: 'KRW', features: {} }, SWING_CONFIG);
  assert.equal(flat.feeBps, SWING_CONFIG.feeBps);
  assert.equal(flat.sellTaxBps, 0);
});

test('the Toss accounts trade on the broker cost model, tax included on sells', () => {
  const bought = updateMarketState(
    updateMarketState(start(), b2Frame(at), at),
    b2Frame(at + 60_000),
    at + 60_000,
  );
  const toss = tossAccount(bought);
  assert.equal(toss.config.krwFeeBps, 1.5);
  assert.equal(toss.config.usdFeeBps, 10);
  assert.equal(toss.config.sellTaxBps, 15);
  const buy = toss.orders[0];
  // 0.1% of the traded value on a US buy, no tax.
  assert.ok(
    Math.abs(buy.fee - (buy.price * buy.quantity * 10) / 10_000) < 0.005,
    `${buy.fee}`,
  );
  assert.equal(buy.cost.sellTaxBps, 0);
  // The planned risk per share now carries both sides' costs.
  const position = toss.positions[0];
  assert.ok(
    position.risk.riskPerShare >
      position.entryPrice - position.risk.initialStop,
  );
});

test('a featured account created before the broker costs existed gains them', () => {
  const state = enter();
  const toss = tossAccount(state);
  const orderCount = toss.orderCount;
  for (const key of ['krwFeeBps', 'usdFeeBps', 'sellTaxBps'])
    delete toss.config[key];
  const upgraded = upgradeEvidenceState(state, at + 120_000);
  const fixed = tossAccount(upgraded);
  assert.equal(fixed.config.krwFeeBps, 1.5);
  assert.equal(fixed.config.usdFeeBps, 10);
  assert.equal(fixed.config.sellTaxBps, 15);
  // Only the missing keys are filled; the rest of the ledger is untouched.
  assert.equal(
    fixed.config.riskPerTradePct,
    TOSS_REHEARSAL_CONFIG.riskPerTradePct,
  );
  assert.equal(fixed.orderCount, orderCount);
  assert.deepEqual(fixed.positions, toss.positions);
});

test('a book with an unpriced holding stops buying until the mark is fresh', () => {
  const bought = enter();
  assert.equal(bought.positions.length, 1);
  const twoNames = (time, { stale }) => ({
    collectedAt: iso(time),
    instruments: [
      instrument(time, { state: stale ? 'stale' : 'ready' }),
      instrument(time, { symbol: 'MSFT', name: 'Microsoft' }),
    ],
    benchmarks: [benchmark(time)],
  });
  const blocked = updateMarketState(
    bought,
    twoNames(at + 120_000, { stale: true }),
    at + 120_000,
  );
  assert.equal(blocked.positions[0].markStale, true);
  assert.equal(
    blocked.pending.filter((order) => order.symbol === 'MSFT').length,
    0,
    'an unknown equity cannot authorise a new position',
  );
  assert.ok(
    blocked.events.some((event) =>
      /보유 종목 시세 확인 필요/.test(event.reason),
    ),
  );

  const allowed = updateMarketState(
    bought,
    twoNames(at + 120_000, { stale: false }),
    at + 120_000,
  );
  assert.equal(
    allowed.pending.filter(
      (order) => order.symbol === 'MSFT' && order.side === 'buy',
    ).length,
    1,
  );
});
