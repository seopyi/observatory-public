import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
import { createHash } from 'node:crypto';
import {
  ensureBrokerPaperBook,
  engageKillSwitch,
  killSwitchReleaseBlockers,
  submissionBlockers,
} from './broker-paper.mjs';
import { strategyAssessment, planRisk, SWING_STRATEGY } from './strategies.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';
import { usSessionDate } from './kis-us-session.mjs';

export const BROKER_EXPERIMENT_POLICY = 'kis-swing-forward-v1';
export const BROKER_EXPERIMENT_SYMBOLS = Object.freeze([
  '005930.KS',
  '000660.KS',
]);
export const BROKER_US_EXPERIMENT_SYMBOLS = Object.freeze([
  'AAPL',
  'MSFT',
  'NVDA',
]);
export const brokerExperimentFor = (book, currency = 'KRW') =>
  currency === 'USD' ? book?.usExperiment : book?.experiment;
const OPEN = new Set([
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const iso = (at) => new Date(at).toISOString();
const time = (at) => Date.parse(at ?? '');
const US_UNSUBMITTED_ATTEMPTS_PER_DAY = 3;
const US_UNSUBMITTED_RETRY_MS = 10 * 60_000;
const quantity = (orders, leg) =>
  orders
    .filter((o) => o.leg === leg)
    .reduce((sum, o) => sum + Number(o.filledQuantity ?? 0), 0);

export function startBrokerPaperExperiment(state, command, now = Date.now()) {
  const book = ensureBrokerPaperBook(state, now);
  const currency = command.currency ?? 'KRW';
  const accountId = currency === 'USD' ? 'paper-usd' : 'paper-krw';
  const field = currency === 'USD' ? 'usExperiment' : 'experiment';
  if (book[field]?.enabled) return book[field];
  if (book[field])
    throw new Error('기존 모의 검증 기록을 초기화할 수 없습니다.');
  const blockers = killSwitchReleaseBlockers(
    book,
    { scope: 'account', id: accountId },
    now,
  );
  if (blockers.length) throw new Error(blockers.join(' '));
  if (
    !book.readiness.paperSubmissionEnabled ||
    [
      book.killSwitches.system,
      ...Object.values(book.killSwitches.accounts),
      ...Object.values(book.killSwitches.strategies),
    ].some((s) => s?.active)
  )
    throw new Error('모의주문 활성화와 비상정지 해제가 먼저 필요합니다.');
  const observation = book.observations[accountId];
  if (observation.positions.length || observation.openOrders.length)
    throw new Error(
      '기존 보유분과 미체결을 정리한 뒤 별도 수익검증을 시작합니다.',
    );
  if (!(observation.equity > 0) || observation.valuationComplete !== true)
    throw new Error('완전한 원화 순자산 관측값이 필요합니다.');
  const config = {
    ...state.config,
    riskPerTradePct: Math.min(state.config.riskPerTradePct, 0.5),
    allocationPct: Math.min(state.config.allocationPct, 10),
    maxPortfolioRiskPct: Math.min(state.config.maxPortfolioRiskPct, 1.5),
    dailyLossPct: Math.min(state.config.dailyLossPct, 1),
    maxPositions: 2,
    maxHoldingDays: 30,
  };
  const key = createHash('sha256')
    .update(
      JSON.stringify({ policy: BROKER_EXPERIMENT_POLICY, currency, config }),
    )
    .digest('hex')
    .slice(0, 24);
  book[field] = {
    enabled: true,
    policyVersion: BROKER_EXPERIMENT_POLICY,
    strategyId: SWING_STRATEGY,
    currency,
    accountId,
    symbols: [
      ...(currency === 'USD'
        ? BROKER_US_EXPERIMENT_SYMBOLS
        : BROKER_EXPERIMENT_SYMBOLS),
    ],
    maximumSharesPerOrder: 1,
    config,
    configurationKey: key,
    startedAt: iso(now),
    startedBy: command.actor,
    reason: command.reason,
    initialEquity: observation.equity,
    capitalBasis: observation.cashBasis ?? 'broker-cash',
    trades: [],
    lastDecision: {
      at: iso(now),
      status: 'waiting',
      reason: '새 KIS 시세에서 스윙 조건을 평가합니다.',
    },
  };
  book.audit.unshift({
    type: 'broker_experiment_started',
    at: iso(now),
    actor: command.actor,
    policyVersion: BROKER_EXPERIMENT_POLICY,
    configurationKey: key,
    initialEquity: observation.equity,
    currency,
    accountId,
  });
  return book[field];
}

function assessmentFor(state, instrument, now) {
  return strategyAssessment(
    instrument,
    brokerExperimentFor(state.brokerPaper, instrument.currency).config,
    state.benchmarks ?? [],
    now,
    SWING_STRATEGY,
  );
}

export function brokerExperimentEntryEligible(state, trade, instrument, now) {
  const experiment = brokerExperimentFor(state.brokerPaper, trade.currency);
  const at = time(instrument?.at);
  return (
    experiment?.enabled === true &&
    experiment.entriesEnabled !== false &&
    !experiment.haltedAt &&
    state.status === 'running' &&
    experiment.policyVersion === BROKER_EXPERIMENT_POLICY &&
    trade.policyVersion === experiment.policyVersion &&
    trade.configurationKey === experiment.configurationKey &&
    trade.origin === 'broker-experiment' &&
    trade.strategyId === SWING_STRATEGY &&
    trade.status === 'awaiting_entry' &&
    time(trade.expiresAt) > now &&
    experiment.symbols.includes(instrument?.symbol) &&
    instrument?.currency === (experiment.currency ?? 'KRW') &&
    instrument?.provider === 'KIS Open API paper REST' &&
    instrument?.state === 'ready' &&
    instrument?.tradable === true &&
    instrument?.brokerPaperEligible === true &&
    Number.isFinite(at) &&
    at <= now &&
    now - at <= (instrument.maxAgeSeconds ?? 90) * 1000 &&
    instrument.eventRisk?.status === 'clear' &&
    eventEntryAllowedNow(instrument, now) &&
    assessmentFor(state, instrument, now).eligible === true
  );
}

// These rows contain broker signals and actual fills only. They never enter the
// simulated AUTO_PAPER ledger or supply strategy-promotion evidence.
export function syncBrokerPaperExperiment(state, now = Date.now()) {
  syncExperiment(state, now, 'KRW');
  syncExperiment(state, now, 'USD');
}
function syncExperiment(state, now, currency) {
  const book = ensureBrokerPaperBook(state, now);
  const experiment = brokerExperimentFor(book, currency);
  if (!experiment?.enabled) return;
  const current = new Map((state.instruments ?? []).map((i) => [i.symbol, i]));
  const accountId = currency === 'USD' ? 'paper-usd' : 'paper-krw';
  const observation = book.observations[accountId];
  const observedAt = time(observation?.observedAt);
  const day =
    currency === 'USD'
      ? usSessionDate(now)
      : new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
  if (
    observation?.valuationComplete === true &&
    observedAt <= now &&
    now - observedAt <= 120_000 &&
    brokerReconciliationAllowsTrading(book, accountId)
  ) {
    experiment.dailyOpening ??= {};
    experiment.dailyOpening[day] ??= observation.equity;
    const dailyLoss = experiment.dailyOpening[day] - observation.equity;
    const totalLoss = experiment.initialEquity - observation.equity;
    if (
      !experiment.haltedAt &&
      (dailyLoss >=
        (experiment.initialEquity * experiment.config.dailyLossPct) / 100 ||
        totalLoss >= experiment.initialEquity * 0.02)
    ) {
      experiment.haltedAt = iso(now);
      experiment.haltReason = '모의 검증 손실 한도 도달 · 당일 1% 또는 전체 2%';
      engageKillSwitch(
        book,
        {
          scope: 'account',
          id: accountId,
          actor: 'system',
          reason: experiment.haltReason,
        },
        now,
      );
    }
  }
  for (const trade of experiment.trades) {
    const orders = book.orders.filter((o) => o.sourceTradeId === trade.id);
    const bought = quantity(orders, 'entry');
    const sold = quantity(orders, 'exit');
    const entries = orders.filter((o) => o.leg === 'entry');
    if (!bought) {
      if (
        entries.some((o) =>
          ['cancelled', 'rejected', 'expired'].includes(o.state),
        ) ||
        (time(trade.expiresAt) <= now &&
          !entries.some((o) => OPEN.has(o.state)))
      )
        trade.status = 'expired';
      continue;
    }
    const entryIds = new Set(entries.map((o) => o.clientOrderId));
    const fills = book.executions.filter((f) => entryIds.has(f.clientOrderId));
    trade.filledAt ??= fills[0]?.at ?? entries[0]?.updatedAt;
    trade.brokerEntryPrice =
      fills.reduce((s, f) => s + f.quantity * f.price, 0) / bought;
    trade.quantity = bought;
    if (sold >= bought) {
      trade.status = 'closed';
      continue;
    }
    trade.status = 'open';
    if (trade.outcome.status !== 'open') continue;
    const instrument = current.get(trade.symbol);
    const at = time(instrument?.at);
    const fresh =
      instrument?.provider === 'KIS Open API paper REST' &&
      Number.isFinite(at) &&
      at <= now &&
      now - at <= 120_000;
    const completed = fresh
      ? (instrument.intraday?.oneMinute ?? []).filter(
          (bar) =>
            time(bar.at) >= time(trade.filledAt) &&
            time(bar.at) > (time(trade.lastMinuteAt) || 0) &&
            time(bar.at) + 60_000 <= now,
        )
      : [];
    const stopObserved = completed.some(
      (bar) => bar.low <= trade.plan.stopPrice,
    );
    const targetObserved = completed.some(
      (bar) => bar.high >= trade.plan.targetPrice,
    );
    if (completed.length) trade.lastMinuteAt = completed.at(-1).at;
    let reason = null;
    if (experiment.haltedAt) reason = experiment.haltReason;
    else if (
      fresh &&
      (instrument.price <= trade.plan.stopPrice || stopObserved)
    )
      reason = 'ATR 손절 도달';
    else if (
      fresh &&
      (instrument.price >= trade.plan.targetPrice || targetObserved)
    )
      reason = '목표 2R 도달';
    else if (fresh && instrument.price < instrument.indicators?.sma60)
      reason = '스윙 60일 평균 이탈';
    else if (
      now - time(trade.filledAt) >=
      experiment.config.maxHoldingDays * 86_400_000
    )
      reason = '최대 30일 보유 완료';
    else if (
      fresh &&
      ['PANIC', 'TREND_DOWN'].includes(
        assessmentFor(state, instrument, now).regime.code,
      )
    )
      reason = '시장 상태 악화';
    if (reason)
      trade.outcome = {
        ...trade.outcome,
        status: 'exit_pending',
        closedAt: iso(now),
        exitKind: reason,
      };
  }
  if (
    state.status !== 'running' ||
    experiment.entriesEnabled === false ||
    experiment.haltedAt ||
    !book.readiness.paperSubmissionEnabled
  )
    return;
  const active = experiment.trades.filter((t) =>
    ['awaiting_entry', 'open'].includes(t.status),
  );
  const slots = Math.max(
    observation?.positions.length ?? 0,
    active.length,
    observation?.openOrders.length ?? 0,
  );
  if (slots >= experiment.config.maxPositions) return;
  for (const symbol of experiment.symbols) {
    const key = `${experiment.configurationKey}:${symbol}:${day}`;
    const prior = experiment.trades.filter(
      (t) => t.signalKey === key || t.signalKey?.startsWith(`${key}:retry:`),
    );
    if (
      prior.length &&
      (currency !== 'USD' ||
        prior.length >= US_UNSUBMITTED_ATTEMPTS_PER_DAY ||
        prior.some(
          (t) =>
            t.status !== 'expired' ||
            t.filledAt ||
            t.brokerSubmitted ||
            book.orders.some((o) => o.sourceTradeId === t.id) ||
            !(now - time(t.createdAt) >= US_UNSUBMITTED_RETRY_MS),
        ))
    )
      continue;
    const signalKey = prior.length ? `${key}:retry:${prior.length + 1}` : key;
    const instrument = current.get(symbol);
    if (!instrument) continue;
    if (instrument.state === 'closed') {
      experiment.lastDecision = {
        at: iso(now),
        status: 'waiting',
        symbol,
        reason:
          currency === 'USD'
            ? '미국 정규장 대기 · 개장 시 스윙 조건 자동 재평가'
            : '국내 정규장 마감 · 다음 개장 시 스윙 조건 자동 재평가',
      };
      continue;
    }
    const assessment = assessmentFor(state, instrument, now);
    const candidate = {
      id: `kis-experiment:${signalKey}`,
      signalKey,
      origin: 'broker-experiment',
      symbol,
      name: instrument.name,
      currency,
      market: instrument.market,
      sessionDate: day,
      strategyId: SWING_STRATEGY,
      policyVersion: experiment.policyVersion,
      configurationKey: experiment.configurationKey,
      status: 'awaiting_entry',
      createdAt: iso(now),
      signalAt: iso(now),
      expiresAt: iso(now + 5 * 60_000),
      filledAt: null,
      fill: null,
      quantity: 1,
      outcome: { status: 'open' },
      entryChecks: assessment.checks,
      brokerSubmitted: false,
    };
    if (!brokerExperimentEntryEligible(state, candidate, instrument, now)) {
      experiment.lastDecision = {
        at: iso(now),
        status: 'waiting',
        symbol,
        reason: assessment.reason || '최신 시세·뉴스·거래 조건 확인 중',
      };
      continue;
    }
    const blockers = submissionBlockers(book, {
      accountId,
      strategyId: SWING_STRATEGY,
    });
    if (!(observedAt <= now && now - observedAt <= 120_000))
      blockers.push('계좌 관측 지연');
    if (blockers.length) {
      experiment.lastDecision = {
        at: iso(now),
        status: 'blocked',
        symbol,
        reason: blockers.join(' · '),
      };
      continue;
    }
    const plan = planRisk(
      instrument,
      assessment,
      experiment.config,
      experiment.initialEquity,
    );
    if (
      !plan ||
      !(plan.maxQuantity >= 1) ||
      instrument.price >
        (experiment.initialEquity * experiment.config.allocationPct) / 100
    ) {
      experiment.lastDecision = {
        at: iso(now),
        status: 'waiting',
        symbol,
        reason: '1주 가격 또는 ATR 손실이 고정 위험 예산을 넘습니다.',
      };
      continue;
    }
    candidate.plan = { ...plan, maxQuantity: 1 };
    candidate.intendedPlan = candidate.plan;
    experiment.trades.push(candidate);
    experiment.lastDecision = {
      at: iso(now),
      status: 'signal',
      symbol,
      reason: `${assessment.setup} 조건 충족 · 한투 모의체결 대기`,
    };
    break;
  }
}

export function brokerExperimentSummary(
  book,
  now = Date.now(),
  currency = 'KRW',
) {
  const experiment = brokerExperimentFor(book, currency);
  if (!experiment) return null;
  const accountId = currency === 'USD' ? 'paper-usd' : 'paper-krw';
  const observation = book.observations?.[accountId];
  const fresh =
    observation?.valuationComplete === true &&
    time(observation.observedAt) <= now &&
    now - time(observation.observedAt) <= 120_000 &&
    book.reconciliation?.[accountId]?.status === 'matched';
  const ids = new Set(experiment.trades.map((t) => t.id));
  const orders = book.orders.filter((o) => ids.has(o.sourceTradeId));
  const blockers = submissionBlockers(book, {
    accountId,
    strategyId: experiment.strategyId,
  });
  const reconciliation = book.reconciliation?.[accountId];
  const differences = reconciliation?.differences ?? [];
  const cashDifference = differences.find((item) => item.kind === 'cash');
  const incomplete =
    book.readiness?.accounts?.[accountId]?.errorCode ===
    'KIS_ACCOUNT_SNAPSHOT_INCOMPLETE';
  const blockedDecision = blockers.length
    ? {
        at: reconciliation?.at ?? observation?.observedAt ?? iso(now),
        status: 'blocked',
        reason: incomplete
          ? '한투 계좌 조회 응답 불완전 · 잔고·체결 확인 후 재개'
          : cashDifference
            ? `계좌 대사 확인 필요 · 주문가능금액 차이 ${Math.abs(cashDifference.internal - cashDifference.broker).toFixed(currency === 'KRW' ? 0 : 2)} ${currency}`
            : blockers.join(' · '),
      }
    : null;
  return {
    enabled: experiment.enabled,
    entriesEnabled: experiment.entriesEnabled !== false,
    currency,
    cashReview: reconciliation?.cashReview ?? null,
    capitalBasis: experiment.capitalBasis ?? 'broker-cash',
    policyVersion: experiment.policyVersion,
    strategyId: experiment.strategyId,
    startedAt: experiment.startedAt,
    initialEquity: experiment.initialEquity,
    pnl: fresh ? observation.equity - experiment.initialEquity : null,
    returnPct: fresh
      ? (observation.equity / experiment.initialEquity - 1) * 100
      : null,
    filledEntries: orders.filter(
      (o) => o.leg === 'entry' && o.filledQuantity > 0,
    ).length,
    completedTrades: experiment.trades.filter((t) => t.status === 'closed')
      .length,
    pendingOrders: orders.filter((o) => OPEN.has(o.state)).length,
    maximumSharesPerOrder: 1,
    maxPositions: experiment.config.maxPositions,
    lastDecision:
      blockedDecision ??
      (currency === 'KRW' &&
      book.lastRun?.reason &&
      time(book.lastRun.at) >= time(experiment.lastDecision.at)
        ? {
            at: book.lastRun.at,
            status: book.lastRun.status,
            reason: book.lastRun.reason,
          }
        : experiment.lastDecision),
    haltedAt: experiment.haltedAt ?? null,
    result: 'collecting',
  };
}
