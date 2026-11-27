import { ensureBrokerPaperBook } from './broker-paper.mjs';
import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
import { positionTrades } from './broker-positions.mjs';
import { intradayEventBlockers } from './intraday-events.mjs';
import {
  INTRADAY_CONFIG,
  INTRADAY_CONFIG_KEY,
  INTRADAY_POLICY,
  intradaySession,
  ensureIntraday,
} from './intraday-engine.mjs';

import {
  INTRADAY_STRATEGIES,
  intradayStrategy,
} from './intraday-strategies.mjs';

const OPEN = new Set([
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const iso = (at) => new Date(at).toISOString();
const time = (at) => Date.parse(at ?? '');
function signalEvidence(row) {
  const triggerPrice =
    row.strategyId === 'intraday-vwap-reclaim'
      ? row.vwap
      : row.strategyId === 'intraday-orb'
        ? row.features?.openingHigh
        : row.features?.fast;
  return {
    version: 'completed-signal-v1',
    strategyId: row.strategyId,
    signalAt: row.signalAt,
    barAt: row.barAt,
    triggerPrice,
    completedClose: row.features?.completedClose ?? row.features?.last?.close,
    quotePrice: row.quotePrice,
    score: row.score,
    relativeVolume: row.rvol,
    vwap: row.vwap,
    features: structuredClone(row.features ?? {}),
    plan: structuredClone(row.plan),
  };
}
const quantity = (orders, leg) =>
  orders
    .filter((o) => o.leg === leg)
    .reduce((n, o) => n + Number(o.filledQuantity ?? 0), 0);

export function startBrokerIntraday(state, command, now = Date.now()) {
  const book = ensureBrokerPaperBook(state, now);
  ensureIntraday(state, now);
  if (book.intraday?.enabled) return book.intraday;
  if (book.intraday)
    throw new Error('기존 장중 실험 원장을 초기화할 수 없습니다.');
  book.intraday = {
    enabled: true,
    policyVersion: INTRADAY_POLICY,
    configurationKey: INTRADAY_CONFIG_KEY,
    startedAt: iso(now),
    startedBy: command.actor,
    reason: command.reason,
    maximumSharesPerOrder: 1,
    config: {
      ...state.config,
      maxPositions: 2,
      riskPerTradePct: Math.min(state.config.riskPerTradePct, 0.005),
      allocationPct: Math.min(state.config.allocationPct, 0.5),
      maxPortfolioRiskPct: state.config.maxPortfolioRiskPct,
      dailyLossPct: Math.min(state.config.dailyLossPct, 0.05),
    },
    budgets: Object.fromEntries(
      ['KRW', 'USD'].map((currency) => [
        currency,
        {
          capital:
            Number(
              book.accountBaselines?.[
                currency === 'USD' ? 'paper-usd' : 'paper-krw'
              ]?.cash ?? 0,
            ) * 0.05,
          maximumRiskPct: 0.2,
          openingByDay: {},
          lossState: null,
        },
      ]),
    ),
    trades: [],
    lastDecision: {
      at: iso(now),
      status: 'waiting',
      reason: '동적 후보 장중 신호 수집 중',
    },
  };
  // Preserve old fills, open orders, stops and exit handling; stop new swing entries.
  // Only domestic strategies were replaced. US intraday remains research-only,
  // so disabling its independent daily experiment leaves that market idle.
  for (const experiment of [book.experiment])
    if (experiment) {
      experiment.entriesEnabled = false;
      experiment.entriesDisabledAt = iso(now);
      experiment.entriesDisabledBy = 'domestic-intraday';
    }
  book.audit.unshift({
    type: 'broker_intraday_started',
    at: iso(now),
    actor: command.actor,
    reason: command.reason,
    policyVersion: INTRADAY_POLICY,
    configurationKey: INTRADAY_CONFIG_KEY,
  });
  return book.intraday;
}

export function restoreIndependentUsExperiment(book, now = Date.now()) {
  const us = book.usExperiment,
    run = book.intraday;
  if (
    book.environment !== 'paper' ||
    book.liveExecution !== false ||
    !run?.enabled ||
    !us?.enabled ||
    us.entriesEnabled !== false ||
    us.haltedAt ||
    !run.startedAt ||
    us.entriesDisabledAt !== run.startedAt ||
    (us.entriesDisabledBy && us.entriesDisabledBy !== 'domestic-intraday')
  )
    return false;
  us.entriesEnabled = true;
  us.entriesResumedAt = iso(now);
  us.entriesResumedBy = 'independent-us-paper-v1';
  book.audit.unshift({
    type: 'independent_us_paper_restored',
    at: iso(now),
    reason:
      '국내 단타 시작에 함께 중단된 미국 일봉 모의전략 복구. 계좌·손실·대사·진입 조건은 그대로 검사.',
  });
  return true;
}

function entryBlockers(state, trade, asset, now) {
  const b = state.brokerPaper?.intraday,
    r = state.intraday,
    reasons = [];
  if (
    !b?.enabled ||
    b.policyVersion !== INTRADAY_POLICY ||
    b.configurationKey !== trade.configurationKey ||
    state.status !== 'running'
  )
    reasons.push('experiment_inactive');
  if (
    trade.status !== 'awaiting_entry' ||
    time(trade.expiresAt) <= now ||
    trade.outcome?.status !== 'open'
  )
    reasons.push('signal_expired');
  if (!r?.candidates.some((a) => a.symbol === trade.symbol))
    reasons.push('candidate_rotated');
  const session = intradaySession(trade.currency, now);
  if (
    !session.open ||
    now >= session.end - INTRADAY_CONFIG.noEntryMinutes * 60_000
  )
    reasons.push('session_cutoff');
  if (
    asset?.provider !== 'KIS paper WebSocket' ||
    !asset?.price ||
    asset.symbol !== trade.symbol ||
    asset.currency !== trade.currency ||
    !Number.isFinite(time(asset.at)) ||
    time(asset.at) > now ||
    now - time(asset.at) > 10_000
  )
    reasons.push('fresh_realtime_required');
  if (
    intradayStrategy(trade.strategyId)?.mode !== 'paper' ||
    trade.currency !== 'KRW'
  )
    reasons.push('strategy_research_only');
  // A fresh quote alone cannot keep a failed completed-bar trigger alive.
  // Freeze the selected evidence so restarts and rotating watches cannot
  // silently replace the reason that authorized this candidate.
  const evidence = trade.signalEvidence;
  const barAt = time(evidence?.barAt);
  if (
    evidence?.strategyId !== trade.strategyId ||
    !(evidence?.triggerPrice > 0) ||
    !Number.isFinite(barAt)
  )
    reasons.push('signal_evidence_missing');
  else {
    if (barAt + 60_000 > now || now - barAt >= 120_000)
      reasons.push('signal_bar_stale');
    if (!(asset?.price > evidence.triggerPrice))
      reasons.push('signal_trigger_invalidated');
  }
  if (
    intradayStrategy(trade.strategyId)?.requiresExactVwap &&
    !trade.cohort?.startsWith('exact-vwap:')
  )
    reasons.push('exact_vwap_required');
  const distance =
    (trade.plan.entryPrice - trade.plan.stopPrice) / trade.plan.entryPrice;
  if (distance > (trade.exploratory ? 0.03 : 0.02))
    reasons.push('stop_distance');
  const benchmark =
    trade.currency === 'USD'
      ? 'SPY'
      : trade.symbol.endsWith('.KQ')
        ? '^KQ11'
        : '^KS11';
  const ref = r?.references?.[benchmark];
  if (
    ref?.provider !== 'KIS paper WebSocket' ||
    !Number.isFinite(time(ref.at)) ||
    now - time(ref.at) > 10_000 ||
    !Number.isFinite(ref.return5Pct) ||
    !Number.isFinite(ref.dayChangePct)
  )
    reasons.push('market_reference_missing');
  else if (ref.return5Pct <= -0.8 || ref.dayChangePct <= -3)
    reasons.push('market_selloff');
  const recentCash = (asset?.bars ?? [])
    .slice(-5)
    .reduce((sum, bar) => sum + bar.close * bar.volume, 0);
  if (recentCash < (trade.currency === 'KRW' ? 5e7 : 5e5))
    reasons.push('recent_liquidity');
  if (
    b?.budgets?.[trade.currency]?.haltedAt ||
    b?.budgets?.[trade.currency]?.lossState?.unknownMark
  )
    reasons.push('trial_loss_budget');
  if (
    !(
      asset?.bid > 0 &&
      asset.ask >= asset.bid &&
      asset.askSize >= 1 &&
      Number.isFinite(time(asset.bookAt)) &&
      time(asset.bookAt) <= now &&
      now - time(asset.bookAt) <= 10_000
    )
  )
    reasons.push('fresh_book_required');
  if (
    asset?.bid > 0 &&
    ((asset.ask - asset.bid) / asset.bid) * 10_000 > INTRADAY_CONFIG.spreadBps
  )
    reasons.push('wide_spread');
  // Relaxed shadow observations may ignore soft costs. Broker entries may not.
  // Recheck the executable ceiling on every preflight, including quote changes.
  const cost = trade.plan.cost;
  const entry = Math.max(
    trade.plan.entryPrice,
    Number(asset?.ask ?? 0) * (1 + 15 / 10_000),
  );
  const roundTrip =
    (entry * (2 * cost?.feeBps + 2 * cost?.slippageBps + cost?.sellTaxBps)) /
    10_000;
  const netReward =
    Math.min(
      trade.plan.targetPrice - entry,
      2 * (entry - trade.plan.stopPrice),
    ) - roundTrip;
  if (
    trade.plan.stopPrice < asset?.ask &&
    (!Number.isFinite(roundTrip) ||
      roundTrip < 0 ||
      !Number.isFinite(netReward) ||
      netReward <= INTRADAY_CONFIG.brokerMinNetRewardCostMultiple * roundTrip)
  )
    reasons.push('cost_dominates');
  reasons.push(...intradayEventBlockers(asset, now, r?.eventContextRequired));
  const accountId = trade.currency === 'USD' ? 'paper-usd' : 'paper-krw',
    book = state.brokerPaper;
  const held = new Set(
    (book.observations?.[accountId]?.positions ?? [])
      .filter((p) => p.quantity > 0)
      .map((p) => (trade.currency === 'KRW' ? p.symbol.slice(0, 6) : p.symbol)),
  );
  for (const o of book.orders ?? [])
    if (o.accountId === accountId && o.leg === 'entry' && OPEN.has(o.state))
      held.add(trade.currency === 'KRW' ? o.symbol.slice(0, 6) : o.symbol);
  for (const t of b?.trades ?? [])
    if (
      t.id !== trade.id &&
      t.currency === trade.currency &&
      ['open', 'exiting'].includes(t.status) &&
      t.filledAt
    )
      held.add(trade.currency === 'KRW' ? t.symbol.slice(0, 6) : t.symbol);
  if (
    held.has(trade.currency === 'KRW' ? trade.symbol.slice(0, 6) : trade.symbol)
  )
    reasons.push('existing_symbol');
  const otherHorizons = new Set(
    positionTrades(book)
      .filter((t) => ['awaiting_entry', 'open', 'exiting'].includes(t.status))
      .map((t) => t.symbol.slice(0, 6)),
  );
  if (
    otherHorizons.has(trade.symbol.slice(0, 6)) &&
    !reasons.includes('existing_symbol')
  )
    reasons.push('existing_symbol');
  const slots = [...held].filter((symbol) => !otherHorizons.has(symbol)).length;
  if (slots >= INTRADAY_CONFIG.brokerPositions)
    reasons.push('account_position_limit');
  if (
    trade.exploratory &&
    (b?.trades ?? []).some(
      (t) =>
        t.id !== trade.id &&
        t.currency === trade.currency &&
        t.exploratory &&
        ((['open', 'exiting'].includes(t.status) && t.filledAt) ||
          book.orders.some(
            (o) =>
              o.sourceTradeId === t.id &&
              o.leg === 'entry' &&
              OPEN.has(o.state),
          )),
    )
  )
    reasons.push('exploratory_position_limit');
  if (!brokerReconciliationAllowsTrading(book, accountId))
    reasons.push('account_reconciliation');
  return reasons;
}
export const brokerIntradayEntryBlockers = entryBlockers;

export function recordBrokerIntradayDecision(
  state,
  trade,
  stage,
  reasons,
  now,
  diagnostics,
) {
  const b = state.brokerPaper?.intraday;
  if (!b?.enabled || trade.origin !== 'broker-intraday') return;
  b.executionDecisions ??= [];
  const id = trade.sourceObservationId ?? trade.id;
  const previous = b.executionDecisions.find((d) => d.id === id);
  if (
    previous?.stage === stage &&
    JSON.stringify(previous.reasons) === JSON.stringify(reasons)
  )
    return;
  const decision = {
    id,
    symbol: trade.symbol,
    name: trade.name,
    strategyId: trade.strategyId,
    policyVersion: trade.policyVersion,
    configurationKey: trade.configurationKey,
    sessionDate: trade.sessionDate,
    currency: trade.currency,
    at: iso(now),
    signalAt: trade.signalAt,
    ...(trade.signalEvidence ? { signalEvidence: trade.signalEvidence } : {}),
    stage,
    reasons,
    ...(diagnostics ? { diagnostics } : {}),
    history: [
      ...(previous?.history ?? []),
      { at: iso(now), stage, reasons, ...(diagnostics ? { diagnostics } : {}) },
    ].slice(-8),
  };
  b.executionDecisions = [
    ...b.executionDecisions.filter((d) => d.id !== id),
    decision,
  ].slice(-100);
  trade.executionDecision = decision;
  b.lastDecision = {
    at: decision.at,
    symbol: trade.symbol,
    status: stage,
    reason: reasons.join(', ') || '장중 모의주문 후보 준비',
  };
}
export function brokerIntradayEntryEligible(
  state,
  trade,
  asset,
  now = Date.now(),
) {
  return entryBlockers(state, trade, asset, now).length === 0;
}

export function brokerIntradayRiskConfig(state, trade) {
  const config = state.brokerPaper.intraday.config;
  return trade.exploratory
    ? { ...config, riskPerTradePct: config.riskPerTradePct / 2 }
    : config;
}

function updateTrialLoss(state, now) {
  const book = state.brokerPaper,
    b = book.intraday;
  for (const currency of ['KRW', 'USD']) {
    const budget = b.budgets?.[currency];
    if (!budget?.capital) continue;
    let pnl = 0,
      unknownMark = false;
    for (const t of b.trades.filter((t) => t.currency === currency)) {
      const entryIds = new Set(
        book.orders
          .filter((o) => o.sourceTradeId === t.id && o.leg === 'entry')
          .map((o) => o.clientOrderId),
      );
      const exitIds = new Set(
        book.orders
          .filter((o) => o.sourceTradeId === t.id && o.leg === 'exit')
          .map((o) => o.clientOrderId),
      );
      let held = 0;
      for (const f of book.executions) {
        const entry = entryIds.has(f.clientOrderId),
          exit = exitIds.has(f.clientOrderId);
        if (!entry && !exit) continue;
        held += entry ? f.quantity : -f.quantity;
        pnl += (entry ? -1 : 1) * f.quantity * f.price;
        pnl -=
          (f.quantity *
            f.price *
            (t.plan.cost.feeBps + (exit ? t.plan.cost.sellTaxBps : 0))) /
          10_000;
      }
      if (held > 0) {
        const q = state.intraday.quotes[t.symbol];
        if (!(q?.price > 0 && now - time(q.at) <= 10_000)) unknownMark = true;
        else
          pnl +=
            held *
            q.price *
            (1 -
              (t.plan.cost.feeBps +
                t.plan.cost.sellTaxBps +
                t.plan.cost.slippageBps) /
                10_000);
      }
    }
    budget.lossState = {
      at: iso(now),
      operatingPnl: unknownMark ? null : pnl,
      costBasis: 'assumed-v1',
      unknownMark,
    };
    if (unknownMark) continue;
    const day = intradaySession(currency, now).day;
    budget.openingByDay[day] ??= pnl;
    if (
      pnl <= -budget.capital * 0.02 ||
      pnl - budget.openingByDay[day] <= -budget.capital * 0.01
    ) {
      budget.haltedAt ??= iso(now);
      budget.haltReason = 'intraday_trial_loss_budget';
    }
  }
}

// Only actual broker fills can open/close this ledger. Shadow outcomes supply
// setup metadata but never quantities, entry prices or promotion evidence.
export function syncBrokerIntraday(state, now = Date.now()) {
  const book = ensureBrokerPaperBook(state, now),
    b = book.intraday;
  if (!b?.enabled) return;
  restoreIndependentUsExperiment(book, now);
  if (b.configurationKey !== INTRADAY_CONFIG_KEY) {
    const previous = {
      policyVersion: b.policyVersion,
      configurationKey: b.configurationKey,
    };
    b.policyVersion = INTRADAY_POLICY;
    b.configurationKey = INTRADAY_CONFIG_KEY;
    b.strategyRolloutAt = iso(now);
    for (const t of b.trades)
      if (
        t.status === 'awaiting_entry' &&
        !book.orders.some((o) => o.sourceTradeId === t.id && OPEN.has(o.state))
      ) {
        t.expiresAt = iso(now);
        recordBrokerIntradayDecision(
          state,
          t,
          'expired',
          ['strategy_policy_updated'],
          now,
        );
      }
    book.audit.unshift({
      type: 'broker_intraday_strategies_updated',
      at: iso(now),
      previous,
      policyVersion: INTRADAY_POLICY,
      configurationKey: INTRADAY_CONFIG_KEY,
      strategies: INTRADAY_STRATEGIES.filter((s) => s.mode === 'paper').map(
        (s) => s.id,
      ),
    });
  }
  updateTrialLoss(state, now);
  const quotes = state.intraday?.quotes ?? {};
  for (const t of b.trades) {
    const orders = book.orders.filter((o) => o.sourceTradeId === t.id);
    const bought = quantity(orders, 'entry'),
      sold = quantity(orders, 'exit');
    const inflight = orders.some((o) => OPEN.has(o.state));
    if (bought > 0 && !t.filledAt) {
      const ids = new Set(
        orders.filter((o) => o.leg === 'entry').map((o) => o.clientOrderId),
      );
      const fills = book.executions.filter((f) => ids.has(f.clientOrderId));
      t.filledAt =
        fills[0]?.at ??
        orders.find((o) => o.leg === 'entry' && o.filledQuantity > 0)
          ?.updatedAt;
      t.entryPrice = fills.length
        ? fills.reduce((n, f) => n + f.quantity * f.price, 0) / bought
        : null;
    }
    if (bought > 0 && sold >= bought && !inflight) {
      t.status = 'closed';
      t.closedAt ??= iso(now);
      t.outcome = {
        ...t.outcome,
        status: 'closed',
        actualBrokerFill: true,
        closedAt: t.closedAt,
        costBasis: 'broker-costs-pending',
      };
      if (t.brokerPaper && t.brokerPaper.state !== 'closed')
        t.brokerPaper = {
          ...t.brokerPaper,
          state: 'closed',
          updatedAt: iso(now),
        };
      continue;
    }
    if (!bought) {
      if (t.status === 'expired') continue;
      if (
        (!orders.length && time(t.expiresAt) <= now) ||
        (orders.length && !inflight)
      ) {
        t.status = 'expired';
        t.expiredAt ??= iso(now);
        t.outcome = {
          status: 'expired',
          at: iso(now),
          actualBrokerFill: false,
        };
        recordBrokerIntradayDecision(
          state,
          t,
          'expired',
          t.executionDecision?.reasons?.length
            ? t.executionDecision.reasons
            : ['signal_expired_without_submission'],
          now,
        );
      }
      continue;
    }
    if (t.outcome.status !== 'open') {
      t.status = 'exiting';
      continue;
    }
    t.status = 'open';
    const q = quotes[t.symbol],
      at = time(q?.at),
      s = intradaySession(t.currency, now);
    const fresh = q?.price > 0 && at <= now && now - at <= 10_000;
    const afterFill = (q?.bars ?? [])
      .filter(
        (bar) => time(bar.at) >= Math.ceil(time(t.filledAt) / 60_000) * 60_000,
      )
      .slice(-2);
    // Preserve legacy positions' frozen exit policy during rollout.
    const strategySpecificVwap =
      t.exitPolicy?.vwap === 'strategy-only-v1' ||
      [
        'dynamic-intraday-multi-v3',
        'dynamic-intraday-multi-v4',
        'dynamic-intraday-multi-v5',
      ].includes(t.policyVersion);
    const usesVwapExit =
      !strategySpecificVwap || t.strategyId === 'intraday-vwap-reclaim';
    const lostVwap =
      usesVwapExit &&
      fresh &&
      afterFill.length === 2 &&
      time(afterFill[1].at) + 60_000 <= now &&
      now - time(afterFill[1].at) < 120_000 &&
      time(afterFill[1].at) - time(afterFill[0].at) === 60_000 &&
      afterFill.every((bar) => bar.exactVwap > 0 && bar.close < bar.exactVwap);
    const reason =
      now >= s.end - INTRADAY_CONFIG.exitMinutes * 60_000
        ? 'session_exit'
        : b.budgets?.[t.currency]?.haltedAt
          ? 'trial_loss_budget'
          : now - time(t.filledAt) >=
              (t.holdingMinutes ?? INTRADAY_CONFIG.vwapHoldingMinutes) * 60_000
            ? 'holding_limit'
            : fresh && q.price <= t.plan.stopPrice
              ? 'stop'
              : fresh && q.price >= t.plan.targetPrice
                ? 'target'
                : lostVwap
                  ? 'vwap_exit'
                  : null;
    if (reason) {
      t.outcome = {
        status: 'exit_pending',
        exitKind: reason,
        requestedAt: iso(now),
        actualBrokerFill: false,
      };
      t.status = 'exiting';
    }
  }
  if (state.status !== 'running') return;
  const recent = state.intraday?.observations ?? [];
  for (const row of recent) {
    if (
      row.variant !== 'relaxed' ||
      intradayStrategy(row.strategyId)?.mode !== 'paper' ||
      row.policyVersion !== b.policyVersion ||
      row.configurationKey !== b.configurationKey ||
      (b.strategyRolloutAt && time(row.signalAt) < time(b.strategyRolloutAt)) ||
      !row.accepted ||
      (intradayStrategy(row.strategyId)?.requiresExactVwap &&
        row.cohort?.startsWith('exact-vwap:') !== true) ||
      now - time(row.signalAt) > 60_000
    )
      continue;
    if (b.trades.some((t) => t.sourceObservationId === row.id)) continue;
    const asset = quotes[row.symbol];
    const daily = b.trades.filter(
      (t) => t.currency === row.currency && t.sessionDate === row.sessionDate,
    );
    if (daily.length >= INTRADAY_CONFIG.brokerEntriesPerDay) continue;
    const previous = daily.filter((t) => t.symbol === row.symbol);
    if (
      previous.length >= INTRADAY_CONFIG.attemptsPerDay ||
      previous.some((t) =>
        ['awaiting_entry', 'open', 'exiting'].includes(t.status),
      )
    )
      continue;
    if (
      previous.some(
        (t) =>
          !(t.closedAt ?? t.expiredAt) ||
          now - time(t.closedAt ?? t.expiredAt) < INTRADAY_CONFIG.cooldownMs,
      )
    )
      continue;
    const t = {
      id: `kis-intraday:${row.id}`,
      sourceObservationId: row.id,
      origin: 'broker-intraday',
      symbol: row.symbol,
      name: row.name,
      currency: row.currency,
      exchange: asset?.exchange,
      market: asset?.market,
      sessionDate: row.sessionDate,
      strategyId: row.strategyId,
      policyVersion: INTRADAY_POLICY,
      configurationKey: b.configurationKey,
      cohort: row.cohort,
      holdingMinutes: row.holdingMinutes,
      exploratory:
        row.quotePrice < (row.currency === 'KRW' ? 1000 : 5) ||
        Math.abs(asset?.changePct ?? 0) >= 10,
      status: 'awaiting_entry',
      signalAt: row.signalAt,
      createdAt: iso(now),
      expiresAt: iso(time(row.signalAt) + 60_000),
      quantity: 1,
      plan: structuredClone(row.plan),
      signalEvidence: signalEvidence(row),
      exitPolicy: { vwap: 'strategy-only-v1' },
      outcome: { status: 'open' },
      instrument: {
        symbol: row.symbol,
        currency: row.currency,
        exchange: asset?.exchange,
      },
    };
    const blockers = entryBlockers(state, t, asset, now);
    recordBrokerIntradayDecision(
      state,
      t,
      blockers.length ? 'blocked' : 'signal',
      blockers,
      now,
    );
    if (!blockers.length) {
      const ceiling = asset.ask * (1 + 15 / 10_000);
      t.plan = {
        ...t.plan,
        referenceLastPrice: row.quotePrice,
        entryCeilingPrice: ceiling,
        entryPrice: ceiling,
        // Preserve the price objective supported by the completed signal.
        // A worse executable entry reduces its reward; it cannot invent a
        // higher target to pass the next cost/reward check.
        targetPrice: row.plan.targetPrice,
        riskPerShare:
          ceiling -
          t.plan.stopPrice +
          row.plan.riskPerShare -
          (row.plan.entryPrice - row.plan.stopPrice),
      };
      b.trades.push(t);
    }
  }
}
