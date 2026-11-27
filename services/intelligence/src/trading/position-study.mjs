import {
  completedMinute,
  entryObservation,
  planFromMarketPrice,
} from './forward-fill.mjs';
import { domesticSession } from './kis-domestic-session.mjs';
import { financialEntryCheck } from './financial-assessment.mjs';
export const POSITION_STUDY = 'financial-paired-forward-v1';
const time = (v) => Date.parse(v ?? '');
const iso = (v) => new Date(v).toISOString();

export function capturePositionStudy(run, trade, assessment, now) {
  run.studies ??= [];
  const id = `${POSITION_STUDY}:${trade.configurationKey}:${trade.horizon}:${trade.symbol}:${trade.sessionDate}`;
  if (
    run.studies.some((o) => o.id === id) ||
    (new Set(
      run.studies
        .filter((o) => ['pending', 'open'].includes(o.status))
        .map((o) => o.symbol),
    ).size >= 3 &&
      !run.studies.some(
        (o) =>
          o.symbol === trade.symbol && ['pending', 'open'].includes(o.status),
      ))
  )
    return;
  run.studies.push({
    id,
    version: POSITION_STUDY,
    policyVersion: trade.policyVersion,
    configurationKey: trade.configurationKey,
    horizon: trade.horizon,
    symbol: trade.symbol,
    createdAt: iso(now),
    marketAt: trade.signalAt,
    sessionDate: trade.sessionDate,
    status: 'pending',
    expiresAt: trade.expiresAt,
    enhancedAccepted: financialEntryCheck(
      { financialAssessment: assessment },
      trade.horizon,
      now,
    ).passed,
    financialAssessment: structuredClone(assessment ?? null),
    signalPlan: {
      ...structuredClone(trade.plan),
      initialRisk: trade.plan.entryPrice - trade.plan.stopPrice,
    },
    maxHoldingDays: trade.exitPolicy.maxHoldingDays,
    trendExit: trade.horizon === 'swing' ? 'sma60-close' : 'two-sma200-closes',
    actualBrokerFill: false,
    costBasis: 'assumed',
    portfolioCapacityModeled: false,
  });
}

export function advancePositionStudies(run, instruments, now) {
  for (const o of run.studies ?? []) {
    if (!['pending', 'open'].includes(o.status)) continue;
    const q = instruments.find((i) => i.symbol === o.symbol);
    const fresh =
      q?.provider === 'KIS Open API paper REST' &&
      q.synthetic === false &&
      q.state === 'ready' &&
      time(q.at) <= now &&
      now - time(q.at) <= 120000;
    if (o.status === 'pending') {
      if (
        fresh &&
        now <= time(o.expiresAt) &&
        q.price <= o.signalPlan.entryPrice
      ) {
        const obs = entryObservation(o, q, now);
        const plan = obs && planFromMarketPrice(o.signalPlan, obs.price, 'KRW');
        if (plan) {
          o.plan = plan;
          o.status = 'open';
          o.filledAt = iso(now);
          o.lastCheckedAt = iso(now);
        }
      }
      if (o.status === 'pending' && now > time(o.expiresAt)) {
        o.status = 'expired';
        o.closedAt = iso(now);
      }
      continue;
    }
    if (!fresh) continue;
    const bars = (q.intraday?.oneMinute ?? [])
      .filter(
        (b) =>
          completedMinute(b, now) &&
          time(b.at) >= Math.ceil(time(o.filledAt) / 60000) * 60000 &&
          time(b.at) > (time(o.lastBarAt) || 0),
      )
      .sort((a, b) => time(a.at) - time(b.at));
    // Do not invent a favourable exit across an unobserved trading interval.
    // Overnight and weekends are allowed; missing regular-session minutes are not.
    let expected = Math.ceil(time(o.lastBarAt ?? o.filledAt) / 60000) * 60000;
    if (o.lastBarAt) expected += 60000;
    for (const b of bars) {
      while (expected < time(b.at) && !domesticSession(expected).orderAllowed) {
        const session = domesticSession(expected);
        const next =
          session.startAt > expected
            ? session.startAt
            : Date.UTC(
                new Date(expected + 9 * 3600000).getUTCFullYear(),
                new Date(expected + 9 * 3600000).getUTCMonth(),
                new Date(expected + 9 * 3600000).getUTCDate() + 1,
              ) -
              9 * 3600000;
        expected = Math.max(expected + 60000, next);
      }
      if (expected < time(b.at)) {
        o.status = 'data_gap';
        o.closedAt = iso(now);
        break;
      }
      let exit = null,
        kind = null;
      if (b.low <= o.plan.stopPrice) {
        exit = Math.min(b.open, o.plan.stopPrice);
        kind = 'stop';
      } else if (b.high >= o.plan.targetPrice) {
        exit = o.plan.targetPrice;
        kind = 'target';
      } else if (time(b.at) - time(o.filledAt) >= o.maxHoldingDays * 86400000) {
        exit = b.close;
        kind = 'time';
      }
      if (exit !== null) {
        exit *= 1 - o.plan.cost.slippageBps / 10000;
        const fees =
          (o.plan.entryPrice * o.plan.cost.feeBps) / 10000 +
          (exit * (o.plan.cost.feeBps + o.plan.cost.sellTaxBps)) / 10000;
        o.status = 'closed';
        o.closedAt = iso(time(b.at) + 60000);
        o.exitKind = kind;
        o.netPnl = exit - o.plan.entryPrice - fees;
        o.netR = o.netPnl / o.plan.initialRisk;
        break;
      }
      o.lastBarAt = b.at;
      expected = time(b.at) + 60000;
    }
    if (bars.length) o.lastCheckedAt = iso(now);
    const trendExit =
      o.trendExit === 'sma60-close'
        ? q.indicators?.lastClose < q.features?.sma60
        : q.features?.previousClose < q.features?.previousSma200 &&
          q.indicators?.lastClose < q.features?.sma200;
    if (o.status === 'open' && trendExit && q.price > 0) {
      const exit = q.price * (1 - o.plan.cost.slippageBps / 10000);
      const fees =
        (o.plan.entryPrice * o.plan.cost.feeBps) / 10000 +
        (exit * (o.plan.cost.feeBps + o.plan.cost.sellTaxBps)) / 10000;
      o.status = 'closed';
      o.closedAt = iso(now);
      o.exitKind = 'trend';
      o.netPnl = exit - o.plan.entryPrice - fees;
      o.netR = o.netPnl / o.plan.initialRisk;
    }
    if (
      o.status === 'open' &&
      now - time(o.filledAt) > (o.maxHoldingDays + 10) * 86400000
    ) {
      o.status = 'data_gap';
      o.closedAt = iso(now);
    }
  }
}
