import {
  benchmarkLevelAt,
  completedMinute,
  entryObservation,
  planFromMarketPrice,
  validRiskPlan,
} from './forward-fill.mjs';
import { ensureHybridLedger, readHybridLedger } from './hybrid-ledger.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';
import {
  DECISION_POLICY_VERSION,
  FORWARD_PROMOTION_CRITERIA,
  FORWARD_VALIDATION_POLICY,
  MONTHLY_STABILITY_CRITERIA,
  calendarDate,
  isCompletedWindow,
  strategyEvidenceKey,
  strategyConfigurationKey,
  tradingTimeZone,
  validationCohortKey,
} from './validation-policy.mjs';

const finite = (value) => Number.isFinite(value);

function wilsonInterval(wins, total, z = 1.96) {
  if (!(total > 0)) return { low: null, high: null };
  const rate = wins / total;
  const denominator = 1 + (z * z) / total;
  const center = (rate + (z * z) / (2 * total)) / denominator;
  const margin =
    (z / denominator) *
    Math.sqrt((rate * (1 - rate)) / total + (z * z) / (4 * total * total));
  return {
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
}

const mean = (values) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;

function median(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function tCritical95(degreesOfFreedom) {
  const table = [
    null,
    12.706,
    4.303,
    3.182,
    2.776,
    2.571,
    2.447,
    2.365,
    2.306,
    2.262,
    2.228,
    2.201,
    2.179,
    2.16,
    2.145,
    2.131,
    2.12,
    2.11,
    2.101,
    2.093,
    2.086,
    2.08,
    2.074,
    2.069,
    2.064,
    2.06,
    2.056,
    2.052,
    2.048,
    2.045,
    2.042,
  ];
  return table[degreesOfFreedom] ?? 1.96;
}

function meanInterval95(values) {
  if (values.length < 2) return { low: null, high: null };
  const average = mean(values);
  const variance =
    values.reduce((sum, value) => sum + (value - average) ** 2, 0) /
    (values.length - 1);
  const margin =
    tCritical95(values.length - 1) * Math.sqrt(variance / values.length);
  return { low: average - margin, high: average + margin };
}

/**
 * Mean with a standard error clustered by entry session. Signals that fire on
 * the same day ride the same market, so counting them as independent makes the
 * interval too narrow. With one trade per session it equals the plain interval.
 */
function clusteredMeanInterval95(values, clusterKeys) {
  const clusters = new Map();
  const average = mean(values);
  values.forEach((value, index) =>
    clusters.set(
      clusterKeys[index],
      (clusters.get(clusterKeys[index]) ?? 0) + (value - average),
    ),
  );
  const count = clusters.size;
  if (values.length < 2 || count < 2)
    return { low: null, high: null, lowT3: null, clusters: count };
  const variance =
    ((count / (count - 1)) *
      [...clusters.values()].reduce((sum, value) => sum + value * value, 0)) /
    (values.length * values.length);
  const standardError = Math.sqrt(variance);
  const margin = tCritical95(count - 1) * standardError;
  return {
    low: average - margin,
    high: average + margin,
    // Zero at this bound is t = 3.0 on the clustered standard error.
    lowT3: average - 3 * standardError,
    clusters: count,
  };
}

const entrySession = (item, index) =>
  (item.outcome?.filledAt
    ? calendarDate(item.outcome.filledAt, tradingTimeZone(item.market))
    : item.sessionDate) ??
  calendarDate(item.marketAt ?? item.createdAt, tradingTimeZone(item.market)) ??
  `row-${index}`;

// More silent minutes than this inside a session is a hole in the record.
// Liquid candidates print every minute; the thinnest skip up to about 18, and
// those are confirmed harmless against the daily bar instead of trusted.
const MAX_SILENT_MINUTES = 15;
const SILENT_MS = MAX_SILENT_MINUTES * 60_000;
const iso = (at) => new Date(at).toISOString();

function sessionWindow(instrument, date) {
  if (!date || instrument?.sessionDate !== date) return null;
  const start = Date.parse(instrument.sessionStart ?? '');
  const end = Date.parse(instrument.sessionEnd ?? '');
  return finite(start) && finite(end) && end > start ? { start, end } : null;
}

/**
 * Coverage starts at the recommendation's own quote. A row that had already
 * seen bars before coverage existed cannot show its minutes were continuous,
 * so it stays unknown and out of the statistics.
 */
function startCoverage(row, instrument) {
  const from = Date.parse(row.outcome.filledAt ?? row.marketAt ?? '');
  if (row.outcome.lastBarAt || row.outcome.observedBars > 0 || !finite(from))
    return { status: 'unknown', gaps: [] };
  const timeZone =
    instrument.exchangeTimezone ?? tradingTimeZone(row.market ?? null);
  const date = calendarDate(from, timeZone);
  const session = sessionWindow(instrument, date);
  return {
    status: 'complete',
    timeZone,
    cursorAt: iso(from),
    cursorDate: date,
    cursorSessionEnd: session ? iso(session.end) : null,
    gaps: [],
  };
}

function addGap(coverage, date, from, to) {
  const existing = date
    ? coverage.gaps.find((gap) => gap.date === date && gap.status === 'pending')
    : null;
  if (existing) {
    existing.to = to == null ? null : iso(to);
    return;
  }
  coverage.gaps.push({
    date,
    from: from == null ? null : iso(from),
    to: to == null ? null : iso(to),
    status: date ? 'pending' : 'missing',
  });
}

/**
 * Move the coverage cursor to `at` and write down any trading time that went
 * unseen on the way: silence inside a session, the unseen end of the previous
 * session, sessions skipped entirely (the daily bars list every trading day,
 * holidays included), and the unseen start of the new session.
 */
function advanceCoverage(coverage, at, instrument) {
  if (!coverage?.cursorAt || !finite(at)) return;
  const cursor = Date.parse(coverage.cursorAt);
  if (!(at > cursor)) return;
  const date = calendarDate(at, coverage.timeZone);
  if (date === coverage.cursorDate) {
    if (at - cursor > SILENT_MS + 60_000) addGap(coverage, date, cursor, at);
  } else {
    const tailEnd = Date.parse(coverage.cursorSessionEnd ?? '');
    if (!(finite(tailEnd) && tailEnd - (cursor + 60_000) <= SILENT_MS))
      addGap(
        coverage,
        coverage.cursorDate,
        cursor,
        finite(tailEnd) ? tailEnd : null,
      );
    const daily = instrument?.bars ?? [];
    if (!daily.length) addGap(coverage, null, cursor, at);
    for (const day of new Set(
      daily
        .map((bar) => bar.date)
        .filter((day) => day > coverage.cursorDate && day < date),
    ))
      addGap(coverage, day, null, null);
    const session = sessionWindow(instrument, date);
    if (!(session && at - session.start <= SILENT_MS))
      addGap(coverage, date, session?.start ?? null, at);
    coverage.cursorDate = date;
    coverage.cursorSessionEnd = session ? iso(session.end) : null;
  }
  coverage.cursorAt = iso(at);
}

/**
 * A hole is harmless only if that session's confirmed daily range never reached
 * the stop or the target. If it did, nobody knows what happened inside the hole,
 * so the outcome is kept for live management but left out of the statistics.
 *
 * One level is exempt on the day a stop or target exit fired: the daily range
 * holds that exit by definition, and reaching the same level earlier inside the
 * hole ends the outcome the same way. A target fills at the target either way;
 * a stop recorded late fills at a worse open, so the exemption can only make a
 * result look worse, never better. Otherwise the check is strict: on the entry
 * or exit day the range also holds prices from outside the outcome, and those
 * can only cost a sample, never add a wrong one.
 */
function verifyCoverage(outcome, instrument) {
  const coverage = outcome.coverage;
  if (!coverage?.gaps?.some((gap) => gap.status === 'pending')) return;
  const daily = instrument?.bars ?? [];
  const latest = daily.reduce(
    (max, bar) => (bar.date > max ? bar.date : max),
    '',
  );
  const exitDate =
    outcome.status === 'closed' && ['stop', 'target'].includes(outcome.exitKind)
      ? calendarDate(outcome.closedAt, coverage.timeZone)
      : null;
  for (const gap of coverage.gaps) {
    if (gap.status !== 'pending') continue;
    const day = daily.find((bar) => bar.date === gap.date);
    if (!day) {
      if (latest > gap.date) gap.status = 'missing';
      continue;
    }
    if (!(finite(day.low) && finite(day.high))) {
      gap.status = 'missing';
      continue;
    }
    const exempt = gap.date === exitDate ? outcome.exitKind : null;
    gap.dailyLow = day.low;
    gap.dailyHigh = day.high;
    gap.status =
      (exempt !== 'stop' && day.low <= outcome.plan.stopPrice) ||
      (exempt !== 'target' && day.high >= outcome.plan.targetPrice)
        ? 'crossed'
        : 'clear';
  }
}

function coverageStatus(coverage) {
  if (!coverage || coverage.status === 'unknown') return 'unknown';
  const gaps = coverage.gaps ?? [];
  if (gaps.some((gap) => ['crossed', 'missing'].includes(gap.status)))
    return 'unverified';
  if (gaps.some((gap) => gap.status === 'pending')) return 'pending';
  return gaps.length ? 'verified' : 'complete';
}

/** Only outcomes whose every traded minute was seen, or proven irrelevant, count. */
const coverageTrusted = (item) =>
  ['complete', 'verified'].includes(item.outcome?.coverage?.status);

export function netR(plan, marketExitPrice, costMultiple = 1) {
  if (!(validRiskPlan(plan) && finite(marketExitPrice) && marketExitPrice > 0))
    return null;
  const cost = plan.cost ?? {};
  const slippage = (cost.slippageBps ?? 0) / 10_000;
  const entryMarketPrice =
    plan.entryMarketPrice ?? plan.entryPrice / (1 + slippage);
  // The standard entry already includes slippage. Stress the buy side too,
  // while keeping the original stop distance as the unit of risk.
  const entryPrice =
    costMultiple === 1
      ? plan.entryPrice
      : entryMarketPrice * (1 + slippage * costMultiple);
  const exitPrice =
    marketExitPrice * (1 - ((cost.slippageBps ?? 0) * costMultiple) / 10_000);
  const buyFee = (entryPrice * (cost.feeBps ?? 0) * costMultiple) / 10_000;
  const sellFee =
    (exitPrice * ((cost.feeBps ?? 0) + (cost.sellTaxBps ?? 0)) * costMultiple) /
    10_000;
  return (exitPrice - entryPrice - buyFee - sellFee) / plan.initialRisk;
}

function close(outcome, kind, marketPrice, at, benchmark) {
  outcome.status = 'closed';
  outcome.exitKind = kind;
  outcome.exitMarketPrice = marketPrice;
  outcome.closedAt = at;
  outcome.r = netR(outcome.plan, marketPrice);
  // What the same money did in the index over the same minutes. The trade's
  // return is net of every cost; the index is given none, as in round three.
  const exit = benchmarkLevelAt(benchmark, at);
  if (outcome.benchmark && exit) {
    outcome.benchmark.exitLevel = exit.level;
    outcome.benchmark.exitAt = exit.at;
  }
  const entryLevel = outcome.benchmark?.entryLevel;
  outcome.excessReturn =
    finite(outcome.r) && entryLevel > 0 && exit
      ? (outcome.r * outcome.plan.initialRisk) / outcome.plan.entryPrice -
        (exit.level / entryLevel - 1)
      : null;
}

function leaveUnfilled(outcome, reason, now) {
  outcome.status = 'unfilled';
  outcome.exitKind = reason;
  outcome.closedAt = new Date(now).toISOString();
  outcome.r = null;
}

/**
 * A recommendation enters where the automated ledger would: at the observed
 * price when new completed-minute data revalidates the frozen signal. That
 * decision cannot be filled retroactively at the minute's earlier open.
 * Returns true once the outcome is open.
 */
function enterAtNextMinute(row, instrument, now, benchmark, configurationKey, entryCheck) {
  const outcome = row.outcome;
  const deadline = Date.parse(outcome.entryDeadline ?? '');
  if (!finite(deadline) || now >= deadline) {
    leaveUnfilled(outcome, 'no_next_minute', now);
    return false;
  }
  if (!instrument) return false;
  const observation = entryObservation(row, instrument, now);
  if (!observation) return false;
  const route = instrument.assessment?.decisionRoute;
  if (entryCheck ? !entryCheck(row, instrument) : (
    !['REVIEW', 'AUTO_PAPER'].includes(route?.route) ||
    route.strategyId !== row.strategyId ||
    route.policyVersion !== row.policyVersion ||
    (route.configurationKey ?? configurationKey) !==
      row.evaluation?.configurationKey ||
    instrument.eventRisk?.status === 'blocked' ||
    !eventEntryAllowedNow(instrument, now)
  )) {
    leaveUnfilled(outcome, 'signal_lapsed', now);
    return false;
  }
  const plan = planFromMarketPrice(
    outcome.intendedPlan,
    observation.price,
    row.currency,
  );
  const maxHoldingDays = outcome.maxHoldingDays ?? 10;
  if (!plan || !(finite(maxHoldingDays) && maxHoldingDays > 0)) {
    leaveUnfilled(outcome, 'no_plan', now);
    return false;
  }
  const entry = benchmarkLevelAt(benchmark, observation.at);
  outcome.status = 'open';
  outcome.plan = plan;
  outcome.filledAt = observation.at;
  outcome.maxHoldingAt = new Date(
    Date.parse(observation.at) + maxHoldingDays * 86_400_000,
  ).toISOString();
  outcome.benchmark = {
    symbol: benchmark?.symbol ?? outcome.benchmarkSymbol ?? null,
    entryLevel: entry?.level ?? null,
    entryAt: entry?.at ?? null,
  };
  return true;
}

/**
 * Counterfactual shadow outcome for every recommendation, regardless of the
 * user's choice. Completed one-minute bars decide stop/target ordering. If both
 * levels appear inside one bar there is no honest ordering, so its uncertain
 * path is recorded and the worse, stop-first result is kept in the statistics.
 * Dropping those trades would selectively remove volatile losses.
 */
export function updateShadowOutcomeRows(
  rows,
  instruments,
  now,
  benchmarks = [],
  configurationKey = null,
  onTransition = () => {},
  entryCheck = null,
) {
  const current = new Map(instruments.map((item) => [item.symbol, item]));
  const indices = new Map(benchmarks.map((item) => [item.symbol, item]));
  for (const recommendation of rows) {
    const outcome = recommendation.outcome;
    if (!outcome) continue;
    const instrument = current.get(recommendation.symbol);
    const benchmark = indices.get(
      outcome.benchmark?.symbol ??
        outcome.benchmarkSymbol ??
        instrument?.benchmark,
    );
    if (
      outcome.status === 'awaiting_entry' &&
      !enterAtNextMinute(
        recommendation,
        instrument,
        now,
        benchmark,
        configurationKey,
        entryCheck,
      )
    ) {
      if (outcome.status !== 'awaiting_entry') onTransition(recommendation);
      continue;
    }
    if (!instrument) continue;
    // A closed outcome can still owe a coverage check: the daily bar that
    // settles a hole arrives the session after the hole.
    if (outcome.status !== 'open') {
      if (outcome.coverage) {
        verifyCoverage(outcome, instrument);
        outcome.coverage.status = coverageStatus(outcome.coverage);
      }
      continue;
    }
    const previousStatus = outcome.status;
    outcome.coverage ??= startCoverage(recommendation, instrument);
    const unseen = (instrument.intraday?.oneMinute ?? [])
      .filter((bar) => {
        const at = Date.parse(bar.at);
        return (
          completedMinute(bar, now) &&
          at > Date.parse(outcome.lastBarAt ?? recommendation.marketAt) &&
          at > Date.parse(recommendation.marketAt) &&
          at >= Date.parse(outcome.filledAt ?? recommendation.marketAt)
        );
      })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const bar of unseen) {
      advanceCoverage(outcome.coverage, Date.parse(bar.at), instrument);
      outcome.lastBarAt = bar.at;
      outcome.observedBars = (outcome.observedBars ?? 0) + 1;
      outcome.maxFavorableR = Math.max(
        outcome.maxFavorableR,
        (bar.high - outcome.plan.entryPrice) / outcome.plan.initialRisk,
      );
      outcome.maxAdverseR = Math.min(
        outcome.maxAdverseR,
        (bar.low - outcome.plan.entryPrice) / outcome.plan.initialRisk,
      );
      const stop = bar.low <= outcome.plan.stopPrice;
      const target = bar.high >= outcome.plan.targetPrice;
      // Intrabar crossings are known only at the minute's end. Comparing the
      // index at its earlier open would shorten the holding interval.
      const minuteEndedAt = iso(Date.parse(bar.at) + 60_000);
      // The open has a known position in the minute. A gap through the stop
      // exits before a later recovery, even when both levels lie in the range.
      if (bar.open <= outcome.plan.stopPrice) {
        close(outcome, 'stop', bar.open, bar.at, benchmark);
        break;
      }
      if (bar.open >= outcome.plan.targetPrice) {
        close(outcome, 'target', outcome.plan.targetPrice, bar.at, benchmark);
        break;
      }
      if (stop && target) {
        outcome.intrabarAmbiguous = true;
        close(
          outcome,
          'stop',
          outcome.plan.stopPrice,
          minuteEndedAt,
          benchmark,
        );
        break;
      }
      if (stop) {
        close(
          outcome,
          'stop',
          Math.min(outcome.plan.stopPrice, bar.open),
          minuteEndedAt,
          benchmark,
        );
        break;
      }
      if (target) {
        close(
          outcome,
          'target',
          outcome.plan.targetPrice,
          minuteEndedAt,
          benchmark,
        );
        break;
      }
    }
    const quoteAt = Date.parse(instrument.at ?? '');
    const quoteUsable =
      outcome.status === 'open' &&
      instrument.state === 'ready' &&
      finite(instrument.price) &&
      instrument.price > 0 &&
      finite(quoteAt) &&
      quoteAt <= now &&
      now - quoteAt <= (instrument.maxAgeSeconds ?? 180) * 1000 &&
      quoteAt > Date.parse(recommendation.marketAt) &&
      quoteAt >=
        Date.parse(
          outcome.lastBarAt ?? outcome.filledAt ?? recommendation.marketAt,
        );
    const quoteExit = !quoteUsable
      ? null
      : instrument.eventRisk?.status === 'blocked'
        ? 'event_block'
        : quoteAt >= Date.parse(outcome.maxHoldingAt)
          ? 'max_holding'
          : null;
    if (quoteExit) {
      // The quote that closes the outcome must also close its coverage, or a
      // hole just before it would never be written down.
      advanceCoverage(outcome.coverage, Date.parse(instrument.at), instrument);
      close(outcome, quoteExit, instrument.price, instrument.at, benchmark);
    }
    verifyCoverage(outcome, instrument);
    outcome.coverage.status = coverageStatus(outcome.coverage);
    if (outcome.status !== previousStatus) onTransition(recommendation);
  }
}

export function updateRecommendationOutcomes(
  state,
  instruments,
  now = Date.now(),
) {
  const ledger = ensureHybridLedger(state);
  const benchmarks = state.benchmarks ?? [];
  const configurationKey = strategyConfigurationKey(state.config);
  updateShadowOutcomeRows(
    ledger.recommendations,
    instruments,
    now,
    benchmarks,
    configurationKey,
  );
  updateShadowOutcomeRows(
    ledger.autoPaperTrades,
    instruments,
    now,
    benchmarks,
    configurationKey,
    (trade) => {
      trade.status = trade.outcome.status;
      ledger.audit.unshift({
        type: 'auto_paper_outcome',
        tradeId: trade.id,
        status: trade.outcome.status,
        exitKind: trade.outcome.exitKind ?? null,
        r: trade.outcome.r ?? null,
        at: trade.outcome.closedAt,
      });
      ledger.audit = ledger.audit.slice(0, 5_000);
    },
  );
  ledger.updatedAt = new Date(now).toISOString();
}

const stats = (items) => {
  const ordered = [...items].sort(
    (a, b) =>
      Date.parse(a.outcome?.closedAt ?? a.createdAt ?? '') -
      Date.parse(b.outcome?.closedAt ?? b.createdAt ?? ''),
  );
  const measured = ordered.filter((item) => finite(item.outcome.r));
  const values = measured.map((item) => item.outcome.r);
  const averageRInterval95 = clusteredMeanInterval95(
    values,
    measured.map(entrySession),
  );
  const wins = values.filter((value) => value > 0);
  const losses = values.filter((value) => value < 0);
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = -losses.reduce((sum, value) => sum + value, 0);
  let equity = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const value of values) {
    equity += value;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const doubleCostValues = ordered
    .map((item) => netR(item.outcome.plan, item.outcome.exitMarketPrice, 2))
    .filter(finite);
  const winRateInterval95 = wilsonInterval(wins.length, values.length);
  const excess = measured
    .map((item) => item.outcome.excessReturn)
    .filter(finite);
  return {
    count: values.length,
    winRate: values.length ? wins.length / values.length : null,
    winRateLow95: winRateInterval95.low,
    winRateHigh95: winRateInterval95.high,
    averageR: values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : null,
    averageRLow95: averageRInterval95.low,
    averageRHigh95: averageRInterval95.high,
    averageRLowT3: averageRInterval95.lowT3,
    entrySessions: averageRInterval95.clusters,
    benchmarkMeasured: excess.length,
    averageExcessReturn: mean(excess),
    totalR: values.reduce((sum, value) => sum + value, 0),
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    profitFactorUnbounded: values.length > 0 && grossLoss === 0 && grossWin > 0,
    maxDrawdownR,
    doubleCostTotalR: doubleCostValues.reduce((sum, value) => sum + value, 0),
  };
};

const groupedStats = (items, key) => {
  const groups = new Map();
  for (const item of items) {
    const label = key(item) ?? 'UNKNOWN';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  return Object.fromEntries(
    [...groups.entries()].map(([label, rows]) => [label, stats(rows)]),
  );
};

function monthlyStability(forward, windows) {
  const orderedMonths = Object.keys(windows).sort();
  const totals = orderedMonths.map((window) => windows[window].totalR);
  const completedMonths = orderedMonths.length;
  const closedTrades = forward.length;
  const regimes = new Set(
    forward.map((item) => item.regimeCode).filter(Boolean),
  ).size;
  const checks = [
    {
      id: 'closedTrades',
      passed: closedTrades >= MONTHLY_STABILITY_CRITERIA.closedTrades,
    },
    {
      id: 'completedMonths',
      passed: completedMonths >= MONTHLY_STABILITY_CRITERIA.completedMonths,
    },
    {
      id: 'regimes',
      passed: regimes >= MONTHLY_STABILITY_CRITERIA.regimes,
    },
  ];
  const ready = checks.every((item) => item.passed);
  const mature =
    ready &&
    closedTrades >= MONTHLY_STABILITY_CRITERIA.matureClosedTrades &&
    completedMonths >= MONTHLY_STABILITY_CRITERIA.matureCompletedMonths;
  const interval95 = ready ? meanInterval95(totals) : { low: null, high: null };
  const positiveMonths = totals.filter((value) => value > 0).length;
  const positiveMonthRate = completedMonths
    ? positiveMonths / completedMonths
    : null;
  const positiveAfterUncertainty =
    ready &&
    interval95.low > 0 &&
    positiveMonthRate >= 2 / 3 &&
    orderedMonths.every((window) => windows[window].doubleCostTotalR > 0);
  const status = !ready
    ? 'collecting'
    : mature
      ? positiveAfterUncertainty
        ? 'mature_positive'
        : 'mature_unstable'
      : positiveAfterUncertainty
        ? 'provisional_positive'
        : 'not_stable';
  const missing = checks.filter((item) => !item.passed).map((item) => item.id);
  return {
    status,
    ready,
    mature,
    unit: 'R',
    portfolioReturnAvailable: false,
    closedTrades,
    completedMonths,
    regimes,
    positiveMonths,
    positiveMonthRate,
    meanMonthlyR: ready ? mean(totals) : null,
    medianMonthlyR: ready ? median(totals) : null,
    worstMonthlyR: ready ? Math.min(...totals) : null,
    bestMonthlyR: ready ? Math.max(...totals) : null,
    meanMonthlyRLow95: interval95.low,
    meanMonthlyRHigh95: interval95.high,
    positiveAfterUncertainty,
    missing,
    checks,
    claim: ready
      ? positiveAfterUncertainty
        ? `완료 ${completedMonths}개월의 거래 위험단위 합계는 불확실성과 비용 2배 검사 후에도 양수입니다. 이는 계좌 월수익률이 아닙니다.`
        : `완료 ${completedMonths}개월의 연구값은 있지만 월별 손익을 안정적이라고 판단할 수 없습니다.`
      : `월수익 범위를 산출하지 않습니다. 현재 완료 ${completedMonths}개월·${closedTrades}건·${regimes}개 국면이며 최소 ${MONTHLY_STABILITY_CRITERIA.completedMonths}개월·${MONTHLY_STABILITY_CRITERIA.closedTrades}건·${MONTHLY_STABILITY_CRITERIA.regimes}개 국면이 필요합니다.`,
  };
}

function promotionEvidence(
  rows,
  now,
  configurationKey,
  { evidenceKey, strategyId, market },
) {
  const expectedCohortKey = validationCohortKey(configurationKey, market);
  const expectedTimeZone = tradingTimeZone(market);
  const cohort = rows.filter(
    (item) =>
      item.evaluation?.policyVersion === FORWARD_VALIDATION_POLICY &&
      item.evaluation?.decisionPolicyVersion === DECISION_POLICY_VERSION &&
      Boolean(configurationKey) &&
      item.evaluation?.configurationKey === configurationKey &&
      item.evaluation?.frozenAtCreation === true &&
      item.evaluation?.windowBasis === 'exchange_session' &&
      item.evaluation?.fullWindowEligible === true &&
      item.evaluation?.cohortKey === expectedCohortKey &&
      Boolean(item.evaluation?.cohortStartedAt) &&
      Boolean(item.evaluation?.eligibleFromWindow) &&
      item.evaluation?.window >= item.evaluation?.eligibleFromWindow &&
      item.evaluation?.marketTimeZone === expectedTimeZone &&
      isCompletedWindow(
        item.evaluation?.window,
        now,
        item.evaluation?.marketTimeZone,
      ),
  );
  // Excluding an unobserved loss or a still-open loser can turn a losing
  // strategy into an apparent winner. Completed cohorts must account for
  // every filled outcome before their measured subset may promote anything.
  const filled = cohort.filter((item) =>
    ['open', 'closed', 'ambiguous'].includes(item.outcome?.status),
  );
  const unmeasuredOutcomes = filled.filter(
    (item) =>
      item.outcome.status !== 'closed' ||
      !coverageTrusted(item) ||
      !finite(item.outcome.r) ||
      !validRiskPlan(item.outcome.plan) ||
      !(
        finite(item.outcome.exitMarketPrice) && item.outcome.exitMarketPrice > 0
      ),
  ).length;
  const forward = filled.filter(
    (item) =>
      item.outcome.status === 'closed' &&
      coverageTrusted(item) &&
      finite(item.outcome.r),
  );
  const result = stats(forward);
  const windows = groupedStats(forward, (item) => item.evaluation.window);
  const positiveWindows = Object.values(windows).filter(
    (item) => item.count > 0 && item.totalR > 0,
  ).length;
  const completedWindows = Object.keys(windows).length;
  const stability = monthlyStability(forward, windows);
  const checks = [
    {
      id: 'outcomeIntegrity',
      passed: filled.length > 0 && unmeasuredOutcomes === 0,
    },
    {
      id: 'closedTrades',
      passed: result.count >= FORWARD_PROMOTION_CRITERIA.closedTrades,
    },
    {
      id: 'averageR',
      passed:
        (result.averageR ?? -Infinity) >= FORWARD_PROMOTION_CRITERIA.averageR,
    },
    {
      id: 'averageRLow95',
      passed:
        (result.averageRLow95 ?? -Infinity) >
        FORWARD_PROMOTION_CRITERIA.averageRLow95,
    },
    {
      id: 'averageRLowT3',
      passed:
        (result.averageRLowT3 ?? -Infinity) >
        FORWARD_PROMOTION_CRITERIA.averageRLowT3,
    },
    {
      id: 'profitFactor',
      passed:
        result.profitFactorUnbounded ||
        (result.profitFactor ?? 0) >= FORWARD_PROMOTION_CRITERIA.profitFactor,
    },
    {
      id: 'doubleCostTotalR',
      passed:
        result.doubleCostTotalR > FORWARD_PROMOTION_CRITERIA.doubleCostTotalR,
    },
    {
      id: 'positiveCompletedWindows',
      passed:
        positiveWindows >= FORWARD_PROMOTION_CRITERIA.positiveCompletedWindows,
    },
    {
      id: 'benchmarkExcess',
      passed:
        result.count > 0 &&
        result.benchmarkMeasured >=
          FORWARD_PROMOTION_CRITERIA.benchmarkCoverage * result.count &&
        (result.averageExcessReturn ?? -Infinity) >
          FORWARD_PROMOTION_CRITERIA.averageExcessReturn,
    },
  ];
  return {
    evidenceKey,
    strategyId,
    market,
    policyVersion: FORWARD_VALIDATION_POLICY,
    decisionPolicyVersion: DECISION_POLICY_VERSION,
    configurationKey,
    locked: true,
    eligible: checks.every((item) => item.passed),
    allFilledOutcomesMeasured: filled.length > 0 && unmeasuredOutcomes === 0,
    unmeasuredOutcomes,
    closedTrades: result.count,
    averageR: result.averageR,
    averageRLow95: result.averageRLow95,
    averageRLowT3: result.averageRLowT3,
    entrySessions: result.entrySessions,
    benchmarkMeasured: result.benchmarkMeasured,
    averageExcessReturn: result.averageExcessReturn,
    profitFactor: result.profitFactor,
    profitFactorUnbounded: result.profitFactorUnbounded,
    doubleCostCumulativeR: result.doubleCostTotalR,
    maxDrawdownR: result.maxDrawdownR,
    completedWindows,
    positiveWindows,
    monthlyStability: stability,
    checks,
  };
}

/**
 * Closed results split into the ones the statistics may use and the ones held
 * back because part of their path went unseen.
 */
function measuredRows(rows) {
  const closed = rows.filter(
    (item) => item.outcome?.status === 'closed' && finite(item.outcome.r),
  );
  const coverageExcluded = { pending: 0, unverified: 0, unknown: 0 };
  for (const item of closed) {
    if (coverageTrusted(item)) continue;
    const status = item.outcome.coverage?.status;
    coverageExcluded[
      status === 'pending' || status === 'unverified' ? status : 'unknown'
    ] += 1;
  }
  return { measured: closed.filter(coverageTrusted), coverageExcluded };
}

export function summarizeRecommendationOutcomes(
  recommendations = [],
  now = Date.now(),
  configurationKey = null,
) {
  const { measured, coverageExcluded } = measuredRows(recommendations);
  const byVerdict = {};
  for (const verdict of ['approve', 'reject', 'hold', 'unreviewed']) {
    const rows = measured.filter(
      (item) => (item.userVerdict ?? 'unreviewed') === verdict,
    );
    byVerdict[verdict] = stats(rows);
  }
  const strategyMarkets = new Map();
  for (const item of recommendations) {
    const evidenceKey = strategyEvidenceKey(item.strategyId, item.market);
    if (!evidenceKey || strategyMarkets.has(evidenceKey)) continue;
    strategyMarkets.set(evidenceKey, {
      evidenceKey,
      strategyId: item.strategyId,
      market: item.market,
    });
  }
  const promotionByStrategy = Object.fromEntries(
    [...strategyMarkets.values()].map((scope) => [
      scope.evidenceKey,
      promotionEvidence(
        recommendations.filter(
          (item) =>
            strategyEvidenceKey(item.strategyId, item.market) ===
            scope.evidenceKey,
        ),
        now,
        configurationKey,
        scope,
      ),
    ]),
  );
  return {
    ...stats(measured),
    open: recommendations.filter((item) => item.outcome?.status === 'open')
      .length,
    awaitingEntry: recommendations.filter(
      (item) => item.outcome?.status === 'awaiting_entry',
    ).length,
    unfilled: recommendations.filter(
      (item) => item.outcome?.status === 'unfilled',
    ).length,
    ambiguous: recommendations.filter(
      (item) =>
        item.outcome?.status === 'ambiguous' || item.outcome?.intrabarAmbiguous,
    ).length,
    coverageExcluded,
    byVerdict,
    byStrategy: groupedStats(measured, (item) => item.strategyId),
    byRegime: groupedStats(measured, (item) => item.regimeCode),
    byScoreBucket: groupedStats(measured, (item) => item.scoreBucket),
    byWindow: groupedStats(measured, (item) => item.evaluation?.window),
    promotionByStrategy,
    validationPolicy: {
      id: FORWARD_VALIDATION_POLICY,
      criteria: FORWARD_PROMOTION_CRITERIA,
      monthlyStabilityCriteria: MONTHLY_STABILITY_CRITERIA,
      currentWindowExcluded: true,
    },
    claim:
      measured.length >= 200
        ? '전체 표본은 200개 이상입니다. 자동 승격은 완료된 월의 사전등록 표본만 따로 판정합니다.'
        : `자동 승격 표본까지 ${Math.max(0, 200 - measured.length)}개 부족합니다.`,
  };
}

export function summarizeAutoPaperOutcomes(trades = []) {
  const { measured, coverageExcluded } = measuredRows(trades);
  const result = stats(measured);
  return {
    ...result,
    coverageExcluded,
    awaitingEntry: trades.filter((item) => item.status === 'awaiting_entry')
      .length,
    open: trades.filter((item) => item.outcome?.status === 'open').length,
    ambiguous: trades.filter((item) => item.outcome?.status === 'ambiguous')
      .length,
    cancelled: trades.filter((item) => item.status === 'cancelled').length,
    expired: trades.filter((item) => item.status === 'expired').length,
    byStrategy: groupedStats(measured, (item) => item.strategyId),
    byRegime: groupedStats(measured, (item) => item.regimeCode),
    claim: measured.length
      ? `자동 모의매매 ${measured.length}건의 비용 반영 사후 성과입니다.`
      : '승격 기준을 통과한 전략의 자동 모의 체결 표본을 기다리고 있습니다.',
  };
}

export function syncStrategyEvidenceFromRecommendations(
  state,
  now = Date.now(),
) {
  const ledger = readHybridLedger(state);
  const summary = summarizeRecommendationOutcomes(
    ledger.recommendations,
    now,
    strategyConfigurationKey(state.config),
  );
  // This is derived authorization, not durable user input. Rebuild it from the
  // current immutable forward ledger so deleted, migrated or reconfigured rows
  // can never leave an orphaned automation permission behind.
  state.strategyEvidence = {};
  for (const evidence of Object.values(summary.promotionByStrategy))
    state.strategyEvidence[evidence.evidenceKey] = evidence;
  return summary;
}

export const _test = { netR };
