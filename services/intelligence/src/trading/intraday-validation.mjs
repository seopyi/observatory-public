import { intradayStrategy } from './intraday-strategies.mjs';

export const INTRADAY_COMPARISON = 'intraday-admission-paired-v1';
export const INTRADAY_EXIT_COMPARISON = 'intraday-one-r-protection-v1';
export const INTRADAY_OUTCOME_POLICY = 'completed-window-v2';
const time = (v) => Date.parse(v ?? '');
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const average = (xs) => (xs.length ? sum(xs, (x) => x) / xs.length : null);

export function auditIntradayTrades(
  trades,
  observations = [],
  now = Date.now(),
) {
  const byObservation = new Map(observations.map((o) => [o.id, o]));
  const rows = [],
    excluded = [];
  for (const t of trades.filter((t) => t.status === 'closed')) {
    const orders = t.orders ?? [],
      fills = t.executions ?? [];
    const byId = new Map(orders.map((o) => [o.clientOrderId, o]));
    const entry = fills.filter(
      (f) => byId.get(f.clientOrderId)?.leg === 'entry',
    );
    const exit = fills.filter((f) => byId.get(f.clientOrderId)?.leg === 'exit');
    const quantity = (xs) => sum(xs, (f) => f.quantity);
    if (
      !fills.length ||
      new Set(fills.map((f) => f.executionId)).size !== fills.length ||
      byId.size !== orders.length ||
      entry.length + exit.length !== fills.length ||
      fills.some(
        (f) =>
          !f.executionId ||
          !(f.quantity > 0) ||
          !(f.price > 0) ||
          !finite(f.quantity) ||
          !finite(f.price) ||
          !Number.isFinite(time(f.at)) ||
          time(f.at) > now,
      ) ||
      !quantity(entry) ||
      Math.abs(quantity(entry) - quantity(exit)) > 1e-9
    ) {
      excluded.push({ id: t.id, reason: 'unreconciled_fill_evidence' });
      continue;
    }
    const cash = (xs) => sum(xs, (f) => f.quantity * f.price);
    const gross = cash(exit) - cash(entry),
      cost = t.plan?.cost;
    const costsKnown =
      cost && [cost.feeBps, cost.sellTaxBps].every((v) => finite(v) && v >= 0);
    const assumedCost = costsKnown
      ? (cash(entry) * cost.feeBps +
          cash(exit) * (cost.feeBps + cost.sellTaxBps)) /
        10000
      : null;
    const signal = t.signalEvidence ?? byObservation.get(t.sourceObservationId);
    const source = t.signalEvidence
      ? 'frozen-order-signal'
      : signal
        ? 'archived-observation'
        : 'missing';
    const trigger =
      signal?.triggerPrice ??
      (t.strategyId === 'intraday-vwap-reclaim'
        ? signal?.vwap
        : t.strategyId === 'intraday-orb'
          ? signal?.features?.openingHigh
          : signal?.features?.fast);
    const firstEntry = [...orders]
      .filter((o) => o.leg === 'entry')
      .sort((a, b) => time(a.createdAt) - time(b.createdAt))[0];
    const firstExit = [...orders]
      .filter((o) => o.leg === 'exit')
      .sort((a, b) => time(a.createdAt) - time(b.createdAt))[0];
    const price = cash(entry) / quantity(entry),
      exitPrice = cash(exit) / quantity(exit);
    const firstFill = Math.min(...entry.map((f) => time(f.at))),
      lastFill = Math.max(...exit.map((f) => time(f.at)));
    const requested = time(t.outcome?.requestedAt),
      submitted = time(firstExit?.createdAt);
    rows.push({
      id: t.id,
      name: t.name,
      symbol: t.symbol,
      currency: t.currency,
      strategyId: t.strategyId,
      policyVersion: t.policyVersion,
      configurationKey: t.configurationKey,
      sessionDate: t.sessionDate,
      signalAt: t.signalAt,
      closedAt: new Date(lastFill).toISOString(),
      evidenceSource: source,
      signal: signal
        ? {
            barAt: signal.barAt,
            triggerPrice: trigger ?? null,
            score: signal.score,
            relativeVolume: signal.relativeVolume ?? signal.rvol,
            entryQuote: signal.quotePrice,
            originalTarget: signal.plan?.targetPrice,
            features: signal.features ?? null,
          }
        : null,
      entryQuoteAtSubmission:
        firstEntry?.riskSnapshot?.brokerQuotePrice ?? null,
      triggerHeldAtSubmission:
        trigger > 0 && firstEntry?.riskSnapshot?.brokerQuotePrice > 0
          ? firstEntry.riskSnapshot.brokerQuotePrice > trigger
          : null,
      targetIncreased:
        signal?.plan?.targetPrice > 0 && t.plan?.targetPrice > 0
          ? t.plan.targetPrice > signal.plan.targetPrice + 1e-6
          : null,
      entryPrice: price,
      exitPrice,
      stopPrice: t.plan?.stopPrice,
      exitKind: t.outcome?.exitKind ?? 'unrecorded',
      grossPnl: gross,
      assumedCost,
      estimatedNetPnl: costsKnown ? gross - assumedCost : null,
      grossProfitLostToCosts:
        gross > 0 && costsKnown && gross - assumedCost <= 0,
      stopOvershootPerShare:
        t.outcome?.exitKind === 'stop' && t.plan?.stopPrice > 0
          ? Math.max(0, t.plan.stopPrice - exitPrice)
          : null,
      holdingMinutes: (lastFill - firstFill) / 60000,
      requestToSubmitMs:
        Number.isFinite(requested) && submitted >= requested
          ? submitted - requested
          : null,
      submitToFillObservedMs:
        Number.isFinite(submitted) && lastFill >= submitted
          ? lastFill - submitted
          : null,
      cancelFillRace: orders.some((o) =>
        o.history?.some((h) => h.from === 'unknown' && h.to === 'filled'),
      ),
      actualAllInCostsVerified: false,
    });
  }
  const groups = new Map();
  for (const r of rows) {
    const key = [
      r.currency,
      r.policyVersion,
      r.configurationKey,
      r.strategyId,
      r.exitKind,
    ].join(':');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return {
    version: 'intraday-loss-audit-v1',
    asOf: new Date(now).toISOString(),
    costBasis:
      'actual fill prices; frozen assumed fees and sell tax; slippage already in fills',
    fillTimeBasis: 'first broker observation, not exchange execution timestamp',
    actualAllInCostsVerified: false,
    excluded,
    groups: [...groups.values()].map((xs) => ({
      currency: xs[0].currency,
      policyVersion: xs[0].policyVersion,
      configurationKey: xs[0].configurationKey,
      strategyId: xs[0].strategyId,
      exitKind: xs[0].exitKind,
      closed: xs.length,
      sessions: new Set(xs.map((r) => r.sessionDate)).size,
      grossPnl: sum(xs, (r) => r.grossPnl),
      estimatedNetPnl: xs.every((r) => finite(r.estimatedNetPnl))
        ? sum(xs, (r) => r.estimatedNetPnl)
        : null,
      estimatedNetWins: xs.filter((r) => r.estimatedNetPnl > 0).length,
      grossProfitLostToCosts: xs.filter((r) => r.grossProfitLostToCosts).length,
      missingSignalEvidence: xs.filter((r) => r.evidenceSource === 'missing')
        .length,
      invalidatedTriggerAtSubmission: xs.filter(
        (r) => r.triggerHeldAtSubmission === false,
      ).length,
      targetIncreased: xs.filter((r) => r.targetIncreased).length,
      cancelFillRaces: xs.filter((r) => r.cancelFillRace).length,
      averageRequestToSubmitMs: average(
        xs.map((r) => r.requestToSubmitMs).filter(finite),
      ),
      averageSubmitToFillObservedMs: average(
        xs.map((r) => r.submitToFillObservedMs).filter(finite),
      ),
    })),
    rows,
  };
}

const sameInput = (a, b) =>
  [
    'symbol',
    'currency',
    'strategyId',
    'policyVersion',
    'configurationKey',
    'signalAt',
    'barAt',
    'holdingMinutes',
    'cohort',
    'outcomePolicy',
    'comparisonVersion',
    'comparisonRegisteredAt',
  ].every((k) => a[k] === b[k]) &&
  ['entryPrice', 'stopPrice', 'targetPrice', 'riskPerShare'].every(
    (k) => a.plan?.[k] === b.plan?.[k],
  ) &&
  ['feeBps', 'sellTaxBps', 'slippageBps', 'basis'].every(
    (k) => a.plan?.cost?.[k] === b.plan?.cost?.[k],
  );

// Same-snapshot admission comparison. Both rejected and accepted signals keep
// their outcomes. Neither branch receives a made-up broker fill or capital.
export function summarizeIntradayPairs(observations, now = Date.now()) {
  const pairs = new Map(),
    cohorts = new Map();
  for (const o of observations) {
    if (
      !o.pairId ||
      !Number.isFinite(time(o.signalAt)) ||
      time(o.signalAt) > now
    )
      continue;
    if (!pairs.has(o.pairId)) pairs.set(o.pairId, []);
    pairs.get(o.pairId).push(o);
  }
  for (const records of pairs.values()) {
    const r = records[0];
    const exitComparison = r.comparisonVersion === INTRADAY_EXIT_COMPARISON;
    const prospective =
      [INTRADAY_COMPARISON, INTRADAY_EXIT_COMPARISON].includes(
        r.comparisonVersion,
      ) && time(r.comparisonRegisteredAt) <= time(r.signalAt);
    const key = [
      r.policyVersion,
      r.configurationKey,
      r.currency,
      r.strategyId,
      r.cohort,
      r.outcomePolicy ?? 'legacy',
      r.comparisonVersion ?? 'legacy-admission',
      prospective ? r.comparisonRegisteredAt : 'historical-exploratory',
    ].join('|');
    if (!cohorts.has(key))
      cohorts.set(key, {
        cohort: key,
        policyVersion: r.policyVersion,
        strategyId: r.strategyId,
        name: intradayStrategy(r.strategyId)?.name ?? r.strategyId,
        currency: r.currency,
        prospective,
        registeredAt: prospective ? r.comparisonRegisteredAt : null,
        outcomePolicy: r.outcomePolicy ?? 'legacy',
        comparisonVersion: r.comparisonVersion ?? 'legacy-admission',
        comparison: exitComparison
          ? 'original exit vs entry-price stop after 1R on the next completed minute'
          : 'relaxed vs conservative admission',
        pairs: 0,
        pending: 0,
        dataGaps: 0,
        invalidPairs: 0,
        matchedClosed: 0,
        differences: [],
        sessions: new Set(),
        symbols: new Set(),
        control: { accepted: 0, wins: 0, sumNetR: 0 },
        candidate: { accepted: 0, wins: 0, sumNetR: 0 },
      });
    const g = cohorts.get(key);
    g.pairs++;
    const a = records.find(
        (o) => o.variant === (exitComparison ? 'exit-control' : 'relaxed'),
      ),
      b = records.find(
        (o) =>
          o.variant === (exitComparison ? 'exit-candidate' : 'conservative'),
      );
    if (
      records.length !== 2 ||
      !a ||
      !b ||
      !sameInput(a, b) ||
      ![a, b].every(
        (o) =>
          typeof o.accepted === 'boolean' &&
          o.plan?.entryPrice > o.plan?.stopPrice &&
          o.plan.stopPrice > 0 &&
          o.plan.targetPrice > o.plan.entryPrice &&
          o.plan.riskPerShare > 0 &&
          [
            o.plan.cost?.feeBps,
            o.plan.cost?.sellTaxBps,
            o.plan.cost?.slippageBps,
          ].every((v) => finite(v) && v >= 0),
      )
    ) {
      g.invalidPairs++;
      continue;
    }
    if ([a, b].some((o) => o.outcome?.status === 'data_gap')) {
      g.dataGaps++;
      continue;
    }
    if ([a, b].some((o) => o.outcome?.status === 'open')) {
      g.pending++;
      continue;
    }
    if (
      [a, b].some(
        (o) =>
          o.outcome?.status !== 'closed' ||
          !finite(o.outcome.netR) ||
          !Number.isFinite(time(o.outcome.exitAt)) ||
          time(o.outcome.exitAt) > now ||
          o.outcome.actualBrokerFill !== false,
      ) ||
      (!exitComparison &&
        (Math.abs(a.outcome.netR - b.outcome.netR) > 1e-9 ||
          a.outcome.exitAt !== b.outcome.exitAt ||
          a.outcome.exitPrice !== b.outcome.exitPrice))
    ) {
      g.invalidPairs++;
      continue;
    }
    g.matchedClosed++;
    g.sessions.add(a.sessionDate);
    g.symbols.add(a.symbol);
    const value = (o) => (o.accepted === true ? o.outcome.netR : 0);
    for (const [name, row] of [
      ['control', a],
      ['candidate', b],
    ]) {
      if (row.accepted === true) {
        g[name].accepted++;
        if (row.outcome.netR > 0) g[name].wins++;
      }
      g[name].sumNetR += value(row);
    }
    g.differences.push(value(b) - value(a));
  }
  return {
    version: 'intraday-paired-validation-v1',
    generatedAt: new Date(now).toISOString(),
    control: 'existing relaxed admission',
    candidate: 'existing conservative score and cost admission',
    studies: [
      {
        version: INTRADAY_COMPARISON,
        control: 'relaxed admission',
        candidate: 'conservative admission',
      },
      {
        version: INTRADAY_EXIT_COMPARISON,
        control: 'original exit',
        candidate:
          'entry-price stop after 1R from the following completed minute; fees remain',
      },
    ],
    actualBrokerFills: false,
    portfolioCapacityModeled: false,
    costBasis: 'assumed',
    automaticPromotion: false,
    interpretation:
      'One pair is one opportunity. R is per signal, not account return. Historical comparisons are exploratory; future registration is frozen before outcomes. Stateful admission differences are retained.',
    groups: [...cohorts.values()].map(
      ({ differences, sessions, symbols, ...g }) => ({
        ...g,
        sessions: sessions.size,
        symbols: symbols.size,
        meanPairedDeltaR: average(differences),
        control: {
          ...g.control,
          netRPerOpportunity: g.matchedClosed
            ? g.control.sumNetR / g.matchedClosed
            : null,
        },
        candidate: {
          ...g.candidate,
          netRPerOpportunity: g.matchedClosed
            ? g.candidate.sumNetR / g.matchedClosed
            : null,
        },
        profitabilityVerified: false,
      }),
    ),
  };
}

export async function readIntradayValidation(pool, now = Date.now()) {
  const [trades, observations] = await Promise.all([
    pool.query(
      "SELECT payload FROM intraday_broker_trades WHERE payload->>'status'='closed'",
    ),
    pool.query(
      `SELECT payload - 'features' AS payload FROM intraday_observations
      WHERE (payload->>'signalAt')::timestamptz <= $1`,
      [new Date(now)],
    ),
  ]);
  const rows = observations.rows.map((r) => r.payload);
  // Only filled trades need the full original feature evidence, not every signal.
  const signals = await pool.query(
    `SELECT payload FROM intraday_observations WHERE id = ANY($1::text[])`,
    [trades.rows.map((r) => r.payload.sourceObservationId).filter(Boolean)],
  );
  return {
    generatedAt: new Date(now).toISOString(),
    tradeAudit: auditIntradayTrades(
      trades.rows.map((r) => r.payload),
      signals.rows.map((r) => r.payload),
      now,
    ),
    pairedComparison: summarizeIntradayPairs(rows, now),
  };
}

export function createIntradayValidationReader(
  pool,
  { now = Date.now, maxAgeMs = 60000 } = {},
) {
  let cached, pending;
  return async () => {
    if (cached && now() - time(cached.generatedAt) < maxAgeMs) return cached;
    pending ??= readIntradayValidation(pool, now())
      .then((result) => {
        cached = result;
        return result;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}
