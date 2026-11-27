import { createHash } from 'node:crypto';
import { submissionBlockers } from './broker-paper.mjs';
import { domesticSession } from './kis-domestic-session.mjs';
import { usSession, usSessionDate } from './kis-us-session.mjs';
import { krxTickSize } from './price-limits.mjs';
import { intradayEventBlockers } from './intraday-events.mjs';
import {
  INTRADAY_COMPARISON,
  INTRADAY_EXIT_COMPARISON,
  INTRADAY_OUTCOME_POLICY,
} from './intraday-validation.mjs';
import {
  INTRADAY_STRATEGIES,
  intradayStrategy,
  additionalIntradayHypotheses,
} from './intraday-strategies.mjs';

export const INTRADAY_POLICY = 'dynamic-intraday-multi-v5';
export const INTRADAY_CONFIG = Object.freeze({
  candidateLimit: 60,
  watchLimit: 12,
  rotateMs: 120_000,
  relaxedScore: 45,
  conservativeScore: 65,
  holdingMinutes: 30,
  vwapHoldingMinutes: 20,
  brokerStrategy: 'intraday-vwap-reclaim',
  cooldownMs: 600_000,
  attemptsPerDay: 3,
  brokerEntriesPerDay: 12,
  brokerPositions: 2,
  shadowPositions: 10,
  noEntryMinutes: 30,
  exitMinutes: 15,
  spreadBps: 50,
  brokerMinNetRewardCostMultiple: 3,
  feeBps: 5,
  slippageBps: 10,
  krSellTaxBps: 20,
});
export const INTRADAY_CONFIG_KEY = createHash('sha256')
  .update(
    JSON.stringify({
      policy: INTRADAY_POLICY,
      strategies: INTRADAY_STRATEGIES,
      ...INTRADAY_CONFIG,
    }),
  )
  .digest('hex')
  .slice(0, 24);
const iso = (at) => new Date(at).toISOString();
const time = (at) => Date.parse(at ?? '');
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
};

export function intradaySession(currency, now) {
  if (currency === 'USD') {
    const s = usSession(now);
    return {
      day: usSessionDate(now),
      start: s.start,
      end: s.end,
      open: s.orderAllowed && s.verified,
    };
  }
  const s = domesticSession(now);
  return {
    day: new Date(now + 9 * 3_600_000).toISOString().slice(0, 10),
    start: s.startAt,
    end: s.closeAt,
    open: s.phase === 'continuous',
  };
}

export function intradayDescriptor(asset) {
  if (asset.currency === 'KRW' && /^\d{6}(?:\.(KS|KQ))?$/.test(asset.symbol))
    return {
      ...asset,
      brokerSymbol: asset.symbol.slice(0, 6),
      exchange: 'KRX',
      market: 'KR',
    };
  if (asset.currency !== 'USD' || !/^[A-Z][A-Z0-9]{0,9}$/.test(asset.symbol))
    return null;
  const codes = [
    asset.exchange,
    asset.exchangeLabel,
    ...(asset.exchangeCodes ?? []),
  ].map((x) => String(x).toUpperCase());
  const exchange = codes.some((x) =>
    ['NMS', 'NGM', 'NCM', 'NAS', 'NASD', 'NASDAQ'].includes(x),
  )
    ? 'NASD'
    : codes.some((x) => ['NYQ', 'NYS', 'NYSE'].includes(x))
      ? 'NYSE'
      : codes.some((x) => ['ASE', 'AMS', 'AMEX', 'NYSE AMERICAN'].includes(x))
        ? 'AMEX'
        : null;
  return exchange
    ? { ...asset, exchange, market: 'US', brokerSymbol: asset.symbol }
    : null;
}

export function ensureIntraday(state, now = Date.now()) {
  state.intraday ??= {
    enabled: true,
    policyVersion: INTRADAY_POLICY,
    configurationKey: INTRADAY_CONFIG_KEY,
    startedAt: iso(now),
    config: { ...INTRADAY_CONFIG },
    watch: [],
    candidates: [],
    rotatedAt: null,
    observations: [],
    counts: { signals: 0, accepted: 0, rejected: 0, closed: 0, gaps: 0 },
    quotes: {},
    lastEvaluated: {},
    cooldowns: {},
    attempts: {},
    feed: { state: 'waiting' },
  };
  const run = state.intraday;
  if (
    run.comparisonStudy?.version !== INTRADAY_COMPARISON ||
    run.comparisonStudy.configurationKey !== INTRADAY_CONFIG_KEY
  )
    run.comparisonStudy = {
      version: INTRADAY_COMPARISON,
      configurationKey: INTRADAY_CONFIG_KEY,
      registeredAt: iso(now),
      control: 'relaxed',
      candidate: 'conservative',
      relaxedScore: INTRADAY_CONFIG.relaxedScore,
      conservativeScore: INTRADAY_CONFIG.conservativeScore,
      outcomePolicy: INTRADAY_OUTCOME_POLICY,
      automaticPromotion: false,
    };
  if (run.configurationKey !== INTRADAY_CONFIG_KEY) {
    run.policyChanges = [
      ...(run.policyChanges ?? []),
      { from: run.configurationKey, to: INTRADAY_CONFIG_KEY, at: iso(now) },
    ];
    run.policyVersion = INTRADAY_POLICY;
    run.configurationKey = INTRADAY_CONFIG_KEY;
    run.config = { ...INTRADAY_CONFIG };
    run.lastEvaluated = {};
  }
  return run;
}

// No market-cap floor. Liquidity/mover rankings are recorded at selection time;
// the previous daily swing universe and its accounts remain independent.
export function selectIntradayCandidates(universe) {
  const result = [];
  for (const currency of ['KRW', 'USD']) {
    const rows = (universe?.rows ?? []).filter(
      (r) =>
        r.currency === currency &&
        !r.excludedReason &&
        r.price >= (currency === 'KRW' ? 500 : 1) &&
        r.tradingValue > 0 &&
        intradayDescriptor(r),
    );
    const liquid = [...rows].sort((a, b) => b.tradingValue - a.tradingValue);
    const movers = [...rows]
      .filter((r) => r.changePct > 0)
      .sort((a, b) => b.changePct - a.changePct);
    const selected = new Map();
    for (
      let i = 0;
      i < rows.length && selected.size < INTRADAY_CONFIG.candidateLimit;
      i++
    ) {
      for (const [row, reason] of [
        [liquid[i], '거래대금'],
        [movers[i], '상승률'],
      ]) {
        if (
          row &&
          selected.size < INTRADAY_CONFIG.candidateLimit &&
          !selected.has(row.symbol)
        )
          selected.set(row.symbol, {
            ...intradayDescriptor(row),
            selectionReason: reason,
          });
      }
    }
    result.push(...selected.values());
  }
  return result;
}

export function rotateIntradayWatch(state, universe, now = Date.now()) {
  const run = ensureIntraday(state, now);
  const fresh =
    now >= time(universe?.checkedAt) &&
    now - time(universe?.checkedAt) <= 30 * 60_000;
  run.candidates = fresh ? selectIntradayCandidates(universe) : [];
  run.universeCheckedAt = universe?.checkedAt ?? null;
  const listed = new Map(
    [...(state.instruments ?? []), ...(universe?.rows ?? []), ...run.watch].map(
      (r) => [r.symbol, r],
    ),
  );
  const pins = new Set();
  const book = state.brokerPaper;
  for (const [accountId, o] of Object.entries(book?.observations ?? {})) {
    for (const p of o.positions ?? []) {
      const currency =
        o.currency ?? (accountId === 'paper-krw' ? 'KRW' : 'USD');
      const known =
        listed.get(p.symbol) ??
        [...listed.values()].find(
          (r) => r.currency === currency && r.symbol.slice(0, 6) === p.symbol,
        );
      const descriptor = intradayDescriptor(known ?? { ...p, currency });
      if (descriptor) {
        listed.set(descriptor.symbol, descriptor);
        pins.add(descriptor.symbol);
      }
    }
  }
  for (const o of book?.orders ?? [])
    if (
      [
        'submitting',
        'accepted',
        'partially_filled',
        'cancel_pending',
        'unknown',
      ].includes(o.state)
    )
      pins.add(o.symbol);
  for (const t of book?.intraday?.trades ?? [])
    if (['open', 'awaiting_entry', 'exiting'].includes(t.status))
      pins.add(t.symbol);
  for (const r of run.observations)
    if (r.outcome.status === 'open') pins.add(r.symbol);
  run.watchOverflow = Math.max(0, pins.size - INTRADAY_CONFIG.watchLimit);
  const watch = new Map();
  for (const symbol of pins) {
    const d = intradayDescriptor(
      listed.get(symbol) ?? {
        symbol,
        currency: symbol.includes('.') ? 'KRW' : 'USD',
      },
    );
    if (d && watch.size < INTRADAY_CONFIG.watchLimit) watch.set(symbol, d);
  }
  if (now - time(run.rotatedAt) < INTRADAY_CONFIG.rotateMs) {
    for (const r of run.watch)
      if (
        watch.size < INTRADAY_CONFIG.watchLimit &&
        (pins.has(r.symbol) ||
          run.candidates.some((c) => c.symbol === r.symbol))
      )
        watch.set(r.symbol, r);
  } else {
    run.rotatedAt = iso(now);
    run.rotation = (run.rotation ?? -1) + 1;
  }
  // Rotate idle slots, while existing positions and incomplete future outcomes
  // keep their subscriptions. An exceptional pin overflow is visible in the UI.
  const open = run.candidates.filter(
    (r) => intradaySession(r.currency, now).open,
  );
  const pool = open.length ? open : run.candidates;
  const offset = (run.rotation ?? 0) * 2;
  const affordable = book?.intraday?.enabled
    ? pool.filter((a) => {
        const baseline =
          book.accountBaselines?.[
            a.currency === 'KRW' ? 'paper-krw' : 'paper-usd'
          ];
        const budget =
          (Number(baseline?.cash ?? 0) *
            Number(book.intraday.config.allocationPct)) /
          100;
        return a.price * (1 + INTRADAY_CONFIG.feeBps / 10_000) <= budget;
      })
    : pool;
  const preferred = affordable.length ? affordable : pool;
  const rotated = preferred.map(
    (_, i) => preferred[(i + offset) % preferred.length],
  );
  const preferredSymbols = new Set(preferred.map((a) => a.symbol));
  const ordered = [
    ...rotated,
    ...pool.filter((a) => !preferredSymbols.has(a.symbol)),
  ];
  run.watchSelectionPolicy = book?.intraday?.enabled
    ? 'paper-affordable-watch-v1'
    : 'ranked-rotation-v1';
  for (
    let i = 0;
    i < ordered.length && watch.size < INTRADAY_CONFIG.watchLimit;
    i++
  ) {
    const r = ordered[i];
    watch.set(r.symbol, r);
  }
  run.watch = [...watch.values()];
  const wanted = new Set(run.watch.map((r) => r.symbol));
  run.quotes = Object.fromEntries(
    Object.entries(run.quotes).filter(([s]) => wanted.has(s)),
  );
  return run.watch;
}

export function intradaySetup(asset, now) {
  const s = intradaySession(asset.currency, now);
  if (now < s.start + 600_000) return null;
  const bars = (asset.bars ?? [])
    .filter((b) => time(b.at) >= s.start && time(b.at) + 60_000 <= now)
    .sort((a, b) => time(a.at) - time(b.at));
  const last = bars.at(-1),
    prev = bars.at(-2);
  if (
    !s.open ||
    !last ||
    !prev ||
    bars.length < 6 ||
    now - time(last.at) >= 120_000
  )
    return null;
  const recent = bars.slice(-6);
  if (recent.some((b, i) => time(b.at) !== time(recent[0].at) + i * 60_000))
    return null;
  // Reclaim uses VWAP observed with each completed bar, never a later VWAP.
  let weighted = 0,
    volume = 0;
  const v = bars.map((b) => {
    weighted += ((b.high + b.low + b.close) / 3) * b.volume;
    volume += b.volume;
    return b.exactVwap ?? (volume > 0 ? weighted / volume : null);
  });
  const exact = last.exactVwap > 0 && prev.exactVwap > 0;
  const reclaim =
    prev.close <= v.at(-2) && last.close > v.at(-1) && last.close > last.open;
  const opening = bars.filter((b) => time(b.at) < s.start + 600_000);
  const openingComplete =
    opening.length === 10 &&
    opening.every((b, i) => time(b.at) === s.start + i * 60_000);
  const rangeHigh = openingComplete
    ? Math.max(...opening.map((b) => b.high))
    : null;
  const breakout =
    rangeHigh &&
    time(last.at) >= s.start + 600_000 &&
    prev.close <= rangeHigh &&
    last.close > rangeHigh;
  if (!reclaim && !breakout) return null;
  const baseline = median(bars.slice(-6, -1).map((b) => b.volume));
  const rvol = baseline > 0 ? last.volume / baseline : null;
  const spread =
    asset.bid > 0 && asset.ask >= asset.bid
      ? ((asset.ask - asset.bid) / ((asset.ask + asset.bid) / 2)) * 10_000
      : null;
  const liquidity =
    Number(asset.tradingValue ?? 0) >= (asset.currency === 'KRW' ? 1e9 : 1e7);
  const score =
    35 +
    (last.close > prev.close ? 10 : 0) +
    (rvol >= 1.2 ? 15 : 0) +
    (last.close > v.at(-1) ? 10 : 0) +
    (spread !== null && spread <= 50 ? 10 : 0) +
    (liquidity ? 10 : 0);
  const reference = asset.price > 0 ? asset.price : last.close;
  const entry = reference * (1 + INTRADAY_CONFIG.slippageBps / 10_000);
  const low = Math.min(...bars.slice(-3).map((b) => b.low));
  const stop = low - (asset.currency === 'KRW' ? krxTickSize(low) : 0.01);
  if (!(stop > 0 && entry > stop)) return null;
  const target = entry + 2 * (entry - stop);
  const cost = {
    feeBps: INTRADAY_CONFIG.feeBps,
    slippageBps: INTRADAY_CONFIG.slippageBps,
    sellTaxBps: asset.currency === 'KRW' ? INTRADAY_CONFIG.krSellTaxBps : 0,
    basis: 'assumed-v1',
  };
  const roundTrip =
    ((2 * cost.feeBps + 2 * cost.slippageBps + cost.sellTaxBps) / 10_000) *
    entry;
  const hard = [];
  if (now >= s.end - INTRADAY_CONFIG.noEntryMinutes * 60_000)
    hard.push('entry_cutoff');
  hard.push(...intradayEventBlockers(asset, now));
  if (
    !(asset.price > 0) ||
    !Number.isFinite(time(asset.at)) ||
    time(asset.at) > now ||
    now - time(asset.at) > 10_000
  )
    hard.push('stale_quote');
  const soft = [];
  if (!liquidity) soft.push('low_liquidity');
  if (spread === null) soft.push('unknown_spread');
  else if (spread > INTRADAY_CONFIG.spreadBps) soft.push('wide_spread');
  if (target - entry - roundTrip <= 3 * roundTrip) soft.push('cost_dominates');
  return {
    signalAt: iso(now),
    barAt: last.at,
    sessionDate: s.day,
    strategyId: reclaim ? 'intraday-vwap-reclaim' : 'intraday-orb',
    openingBreakout: Boolean(breakout),
    features: {
      openingHigh: rangeHigh,
      relativeVolume: rvol,
      previousClose: prev.close,
      completedClose: last.close,
    },
    holdingMinutes: reclaim
      ? INTRADAY_CONFIG.vwapHoldingMinutes
      : INTRADAY_CONFIG.holdingMinutes,
    cohort: `${exact ? 'exact' : 'approx'}-vwap:bootstrap-rvol:assumed-cost-v1`,
    score,
    rvol,
    spreadBps: spread,
    vwap: v.at(-1),
    hard,
    soft,
    plan: {
      entryPrice: entry,
      stopPrice: stop,
      targetPrice: target,
      riskPerShare: entry - stop + roundTrip,
      maxQuantity: 1,
      cost,
    },
    quotePrice: reference,
    feedProvider: asset.provider,
    feedAt: asset.at,
    eventCoverage: asset.eventRisk?.status ?? 'unknown',
  };
}

export function intradaySetups(asset, now) {
  const session = intradaySession(asset.currency, now);
  if (!session.open) return [];
  const first = intradaySetup(asset, now),
    result = first ? [first] : [];
  if (first?.openingBreakout && first.strategyId !== 'intraday-orb')
    result.push({ ...first, strategyId: 'intraday-orb', holdingMinutes: 30 });
  const bars = (asset.bars ?? [])
    .filter((b) => time(b.at) >= session.start && time(b.at) + 60000 <= now)
    .sort((a, b) => time(a.at) - time(b.at));
  if (!bars.length || now - time(bars.at(-1).at) >= 120000) return result;
  for (const hypothesis of additionalIntradayHypotheses(bars)) {
    const strategy = intradayStrategy(hypothesis.strategyId),
      reference = asset.price,
      entry = reference * (1 + INTRADAY_CONFIG.slippageBps / 10000);
    const tick =
      asset.currency === 'KRW' ? krxTickSize(hypothesis.stopPrice) : 0.01;
    const stop = Math.floor(hypothesis.stopPrice / tick) * tick;
    if (!(reference > 0 && stop > 0 && stop < entry)) continue;
    const cost = {
      feeBps: INTRADAY_CONFIG.feeBps,
      slippageBps: INTRADAY_CONFIG.slippageBps,
      sellTaxBps: asset.currency === 'KRW' ? INTRADAY_CONFIG.krSellTaxBps : 0,
      basis: 'assumed-v1',
    };
    const roundTrip =
      ((2 * cost.feeBps + 2 * cost.slippageBps + cost.sellTaxBps) / 10000) *
      entry;
    const hard = [];
    if (
      !Number.isFinite(time(asset.at)) ||
      time(asset.at) > now ||
      now - time(asset.at) > 10000
    )
      hard.push('stale_quote');
    hard.push(...intradayEventBlockers(asset, now));
    if (now >= session.end - INTRADAY_CONFIG.noEntryMinutes * 60000)
      hard.push('entry_cutoff');
    const spread =
      asset.bid > 0 && asset.ask >= asset.bid
        ? ((asset.ask - asset.bid) / asset.bid) * 10000
        : null;
    const soft = [];
    if (spread === null) soft.push('unknown_spread');
    else if (spread > INTRADAY_CONFIG.spreadBps) soft.push('wide_spread');
    if (2 * (entry - stop) - roundTrip <= 3 * roundTrip)
      soft.push('cost_dominates');
    result.push({
      signalAt: iso(now),
      barAt: bars.at(-1).at,
      sessionDate: session.day,
      strategyId: strategy.id,
      holdingMinutes: strategy.holdingMinutes,
      cohort: `${bars.at(-1).exactVwap > 0 ? 'exact' : 'approx'}-vwap:completed-bars:multi-v5:assumed-cost-v1`,
      score: hypothesis.score,
      rvol: hypothesis.features.rvol,
      spreadBps: spread,
      vwap: bars.at(-1).exactVwap ?? null,
      features: structuredClone(hypothesis.features),
      hard,
      soft,
      quotePrice: reference,
      feedProvider: asset.provider,
      feedAt: asset.at,
      eventCoverage: asset.eventRisk?.status ?? 'unknown',
      plan: {
        entryPrice: entry,
        stopPrice: stop,
        targetPrice: entry + 2 * (entry - stop),
        riskPerShare: entry - stop + roundTrip,
        maxQuantity: 1,
        cost,
      },
    });
  }
  return result;
}

function finishObservation(row, asset, now) {
  if (row.outcome.status !== 'open') return;
  const expiry =
    time(row.signalAt) +
    (row.holdingMinutes ?? INTRADAY_CONFIG.holdingMinutes) * 60_000;
  const firstFutureMinute = Math.ceil(time(row.signalAt) / 60_000) * 60_000;
  const session = intradaySession(row.currency, time(row.signalAt));
  const cutoff = Math.min(
    expiry,
    session.end - INTRADAY_CONFIG.exitMinutes * 60_000,
  );
  const revised = row.outcomePolicy === INTRADAY_OUTCOME_POLICY;
  const bars = (asset?.bars ?? [])
    .filter(
      (b) =>
        time(b.at) >= firstFutureMinute &&
        time(b.at) + 60_000 <= now &&
        time(b.at) + 60_000 <= (revised ? cutoff : expiry),
    )
    .sort((a, b) => time(a.at) - time(b.at));
  let exit = null,
    activeStop = row.plan.stopPrice;
  const protection =
    row.comparisonVersion === INTRADAY_EXIT_COMPARISON &&
    row.variant === 'exit-candidate';
  for (const b of bars) {
    if (b.low <= activeStop) {
      exit = {
        price: Math.min(b.open, activeStop),
        reason: activeStop > row.plan.stopPrice ? 'protected_stop' : 'stop',
        at: iso(time(b.at) + 60_000),
      };
      break;
    }
    // The high is known only after this bar completes. A raised stop becomes
    // active on the following minute, never retroactively within this bar.
    if (
      protection &&
      b.high >= row.plan.entryPrice + (row.plan.entryPrice - row.plan.stopPrice)
    )
      activeStop = row.plan.entryPrice;
    if (b.high >= row.plan.targetPrice) {
      exit = {
        price: row.plan.targetPrice,
        reason: 'target',
        at: iso(time(b.at) + 60_000),
      };
      break;
    }
  }
  const last = bars.at(-1);
  if (
    !exit &&
    now >= cutoff &&
    last &&
    time(last.at) + 60_000 >= cutoff - 60_000 &&
    (!revised ||
      (asset.price > 0 &&
        time(asset.at) <= now &&
        now - time(asset.at) <= 10000))
  )
    exit = {
      price: revised ? asset.price : last.close,
      reason: 'time',
      at: revised ? iso(now) : iso(time(last.at) + 60_000),
    };
  if (exit) {
    const observed = bars.filter((b) => time(b.at) + 60_000 <= time(exit.at));
    if (
      observed.some((b, i) => time(b.at) !== firstFutureMinute + i * 60_000)
    ) {
      row.outcome = {
        status: 'data_gap',
        at: iso(now),
        reason: 'incomplete_future_window',
        actualBrokerFill: false,
      };
      return;
    }
    const gross = exit.price - row.plan.entryPrice;
    const c = row.plan.cost;
    const cost =
      (row.plan.entryPrice * c.feeBps) / 10_000 +
      (exit.price * (c.feeBps + c.sellTaxBps + c.slippageBps)) / 10_000;
    const seen = bars.filter((b) => time(b.at) + 60_000 <= time(exit.at));
    row.outcome = {
      status: 'closed',
      exitAt: exit.at,
      exitPrice: exit.price,
      reason: exit.reason,
      grossPnl: gross,
      netPnl: gross - cost,
      netR: (gross - cost) / row.plan.riskPerShare,
      costBasis: 'assumed-v1',
      actualBrokerFill: false,
      mfe: Math.max(0, ...seen.map((b) => b.high - row.plan.entryPrice)),
      mae: Math.min(0, ...seen.map((b) => b.low - row.plan.entryPrice)),
    };
  } else if (now > cutoff + 180_000)
    row.outcome = {
      status: 'data_gap',
      at: iso(now),
      reason: 'missing_future_bars',
      actualBrokerFill: false,
    };
}

// Return changed rows for transactional archiving. Recent JSON is bounded;
// completed/rejected observations and their cohorts remain in PostgreSQL.
export function advanceIntraday(state, assets, now = Date.now()) {
  const run = ensureIntraday(state, now),
    changed = [];
  const current = new Map(assets.map((a) => [a.symbol, a]));
  for (const asset of assets)
    run.quotes[asset.symbol] = {
      ...asset,
      bars: (asset.bars ?? []).slice(-45),
    };
  for (const row of run.observations) {
    const was = row.outcome.status;
    finishObservation(row, current.get(row.symbol), now);
    if (was !== row.outcome.status) {
      if (row.outcome.status === 'closed') run.counts.closed++;
      else run.counts.gaps++;
      if (row.accepted)
        run.cooldowns[`${row.strategyId}:${row.variant}:${row.symbol}`] = now;
      changed.push(row);
    }
  }
  for (const asset of assets)
    for (const setup of intradaySetups(asset, now)) {
      const evaluationKey = `${asset.symbol}:${setup.strategyId}:${setup.barAt}`;
      const evaluationSlot = `${asset.symbol}|${setup.strategyId}`;
      if (run.lastEvaluated[evaluationSlot] === evaluationKey) continue;
      run.lastEvaluated[evaluationSlot] = evaluationKey;
      const pairId = `${INTRADAY_CONFIG_KEY}:${evaluationKey}`;
      for (const variant of ['relaxed', 'conservative']) {
        const reasons = [...setup.hard];
        if (
          setup.score <
          (variant === 'relaxed'
            ? INTRADAY_CONFIG.relaxedScore
            : INTRADAY_CONFIG.conservativeScore)
        )
          reasons.push('score');
        if (variant === 'conservative') reasons.push(...setup.soft);
        const active = run.observations.filter(
          (r) =>
            r.variant === variant &&
            r.strategyId === setup.strategyId &&
            r.currency === asset.currency &&
            r.accepted &&
            r.outcome.status === 'open',
        );
        if (active.some((r) => r.symbol === asset.symbol))
          reasons.push('already_open');
        if (active.length >= INTRADAY_CONFIG.shadowPositions)
          reasons.push('position_limit');
        if (
          now -
            (run.cooldowns[`${setup.strategyId}:${variant}:${asset.symbol}`] ??
              0) <
          INTRADAY_CONFIG.cooldownMs
        )
          reasons.push('cooldown');
        run.attempts ??= {};
        const attemptKey = `${setup.strategyId}:${variant}:${asset.symbol}:${setup.sessionDate}`;
        const attempts = run.attempts[attemptKey] ?? 0;
        if (attempts >= INTRADAY_CONFIG.attemptsPerDay)
          reasons.push('daily_attempts');
        const row = {
          id: `${pairId}:${variant}`,
          pairId,
          policyVersion: INTRADAY_POLICY,
          configurationKey: INTRADAY_CONFIG_KEY,
          outcomePolicy: INTRADAY_OUTCOME_POLICY,
          comparisonVersion: run.comparisonStudy.version,
          comparisonRegisteredAt: run.comparisonStudy.registeredAt,
          watchSelectionPolicy:
            run.watchSelectionPolicy ?? 'ranked-rotation-v1',
          symbol: asset.symbol,
          name: asset.name,
          currency: asset.currency,
          variant,
          ...setup,
          cohort:
            run.watchSelectionPolicy === 'paper-affordable-watch-v1'
              ? `${setup.cohort}:affordable-watch-v1`
              : setup.cohort,
          accepted: reasons.length === 0,
          reasons,
          annotations: setup.soft,
          outcome: { status: 'open', actualBrokerFill: false },
        };
        run.observations.push(row);
        changed.push(row);
        run.counts.signals++;
        run.counts[row.accepted ? 'accepted' : 'rejected']++;
        if (row.accepted) run.attempts[attemptKey] = attempts + 1;
      }
    }
  const unfinished = run.observations.filter(
    (r) => r.outcome.status === 'open',
  );
  const recentClosed = run.observations.filter(
    (r) =>
      r.outcome.status !== 'open' &&
      r.sessionDate === intradaySession(r.currency, now).day,
  );
  run.observations = [
    ...recentClosed.slice(-Math.max(0, 1200 - unfinished.length)),
    ...unfinished,
  ];
  run.lastEvaluated = Object.fromEntries(
    Object.entries(run.lastEvaluated).filter(([s]) =>
      run.watch.some((a) => a.symbol === s.split('|')[0]),
    ),
  );
  run.cooldowns = Object.fromEntries(
    Object.entries(run.cooldowns).filter(([, at]) => now - at < 86_400_000),
  );
  run.attempts = Object.fromEntries(
    Object.entries(run.attempts ?? {}).filter(
      ([key]) =>
        key.slice(-10) >=
        new Date(now - 2 * 86_400_000).toISOString().slice(0, 10),
    ),
  );
  run.updatedAt = iso(now);
  return changed;
}

// This registered exit hypothesis observes the same new entry as its control.
// It never creates a broker candidate or consumes the admission counters.
export function advanceIntradayExitStudies(state, assets, now = Date.now()) {
  const run = ensureIntraday(state, now),
    changed = [];
  if (
    run.exitComparisonStudy?.version !== INTRADAY_EXIT_COMPARISON ||
    run.exitComparisonStudy.configurationKey !== INTRADAY_CONFIG_KEY
  )
    run.exitComparisonStudy = {
      version: INTRADAY_EXIT_COMPARISON,
      configurationKey: INTRADAY_CONFIG_KEY,
      registeredAt: iso(now),
      activationR: 1,
      activation: 'next-completed-minute',
      stop: 'entry-price-before-costs',
      control: 'original stop/target/holding window',
      entryBasis:
        'signal quote with assumed slippage; completed post-signal minutes',
      exitBasis:
        'observation stop/target/time; broker VWAP and account-risk exits are not modelled',
      portfolioCapacityModeled: false,
      actualBrokerFills: false,
      automaticPromotion: false,
    };
  run.exitStudies ??= [];
  const current = new Map(assets.map((a) => [a.symbol, a]));
  for (const row of run.exitStudies) {
    const was = row.outcome.status;
    finishObservation(row, current.get(row.symbol), now);
    if (was !== row.outcome.status) changed.push(row);
  }
  for (const row of run.observations) {
    if (
      row.variant !== 'relaxed' ||
      !row.accepted ||
      row.currency !== 'KRW' ||
      row.policyVersion !== INTRADAY_POLICY ||
      row.configurationKey !== INTRADAY_CONFIG_KEY ||
      intradayStrategy(row.strategyId)?.mode !== 'paper' ||
      row.signalAt !== iso(now) ||
      time(row.signalAt) < time(run.exitComparisonStudy.registeredAt)
    )
      continue;
    const pairId = `${row.pairId}:exit-1r`;
    if (run.exitStudies.some((o) => o.pairId === pairId)) continue;
    for (const variant of ['exit-control', 'exit-candidate']) {
      const observation = {
        ...structuredClone(row),
        id: `${pairId}:${variant}`,
        pairId,
        variant,
        sourceObservationId: row.id,
        comparisonVersion: INTRADAY_EXIT_COMPARISON,
        comparisonRegisteredAt: run.exitComparisonStudy.registeredAt,
        outcomePolicy: INTRADAY_OUTCOME_POLICY,
        outcome: { status: 'open', actualBrokerFill: false },
      };
      run.exitStudies.push(observation);
      changed.push(observation);
    }
  }
  const unfinished = run.exitStudies.filter((o) => o.outcome.status === 'open');
  run.exitStudies = [
    ...run.exitStudies
      .filter((o) => o.outcome.status !== 'open')
      .slice(-Math.max(0, 1200 - unfinished.length)),
    ...unfinished,
  ];
  return changed;
}

export function intradayView(state) {
  const r = state.intraday;
  if (!r) return null;
  const b = state.brokerPaper?.intraday;
  return {
    enabled: r.enabled,
    policyVersion: r.policyVersion,
    startedAt: r.startedAt,
    updatedAt: r.updatedAt ?? null,
    configurationKey: r.configurationKey,
    config: r.config,
    feed: r.feed,
    counts: r.counts,
    candidates: r.candidates.length,
    watched: r.watch.length,
    watchOverflow: r.watchOverflow ?? 0,
    rankingRefreshSeconds: 300,
    universeCheckedAt: r.universeCheckedAt,
    watch: r.watch.map((a) => {
      const q = r.quotes[a.symbol];
      return {
        symbol: a.symbol,
        name: a.name,
        currency: a.currency,
        price: q?.price ?? null,
        at: q?.at ?? null,
        selectionReason: a.selectionReason,
      };
    }),
    recent: r.observations.slice(-30).reverse(),
    strategies: INTRADAY_STRATEGIES,
    review: r.review ?? null,
    broker: b
      ? {
          enabled: b.enabled,
          startedAt: b.startedAt,
          lastDecision:
            b.lastDecision?.status === 'signal' &&
            b.trades.at(-1)?.status === 'expired'
              ? {
                  ...b.lastDecision,
                  status: 'expired',
                  reason:
                    '최근 진입 후보가 주문 제출 없이 만료됐습니다. 아래 주문 후보 기록을 확인하세요.',
                }
              : b.lastDecision,
          recovery: b.recovery ?? null,
          accountReadiness: Object.fromEntries(
            ['KRW', 'USD'].map((currency) => {
              const accountId = currency === 'KRW' ? 'paper-krw' : 'paper-usd';
              const blockers = submissionBlockers(state.brokerPaper, {
                accountId,
                strategyId: INTRADAY_CONFIG.brokerStrategy,
              });
              const at = time(
                state.brokerPaper.observations?.[accountId]?.observedAt,
              );
              if (
                !Number.isFinite(at) ||
                Date.now() - at > 120_000 ||
                at > Date.now()
              )
                blockers.push('2분 이내 계좌 관측값이 없습니다.');
              return [currency, { ready: blockers.length === 0, blockers }];
            }),
          ),
          executionDecisions: [
            ...(b.executionDecisions ?? []),
            ...b.trades
              .filter(
                (t) =>
                  t.status === 'expired' &&
                  !(b.executionDecisions ?? []).some(
                    (d) => d.id === (t.sourceObservationId ?? t.id),
                  ),
              )
              .map((t) => ({
                id: t.sourceObservationId ?? t.id,
                symbol: t.symbol,
                name: t.name,
                signalAt: t.signalAt,
                at: t.expiredAt ?? t.expiresAt,
                stage: 'expired',
                reasons: ['과거 기록에 상세 차단 사유가 남아 있지 않습니다.'],
              })),
          ]
            .sort((a, b) => time(b.at) - time(a.at))
            .slice(0, 20),
          pending: b.trades.filter((t) => t.status === 'awaiting_entry').length,
          filled: b.trades.filter((t) => t.filledAt).length,
          closed: b.trades.filter((t) => t.status === 'closed').length,
          trades: b.trades.slice(-10).reverse(),
        }
      : null,
  };
}
