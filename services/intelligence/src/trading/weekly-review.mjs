import { randomUUID } from 'node:crypto';
import { ensureHybridLedger, readHybridLedger } from './hybrid-ledger.mjs';
import { summarizeRecommendationOutcomes } from './recommendation-outcomes.mjs';
import { equity } from './engine.mjs';
import {
  FORWARD_VALIDATION_POLICY,
  strategyConfigurationKey,
} from './validation-policy.mjs';

const WEEK = 7 * 86_400_000;
const KST = 9 * 3_600_000;
export const CANDIDATE_SCOPES = Object.freeze([
  'momentum:KR',
  'momentum:US',
  'breakout:KR',
  'breakout:US',
]);
const COST_KEYS = new Set([
  'feeBps',
  'slippageBps',
  'slippageIlliquidMultiple',
]);
const iso = (at) => new Date(at).toISOString();

/** Monday 00:00 in Asia/Seoul. Half-open intervals avoid double counting. */
export function tradingWeek(at) {
  const time = new Date(at).getTime();
  if (!Number.isFinite(time))
    throw new Error('주간 분석 시간이 올바르지 않습니다.');
  const date = new Date(time + KST);
  const day = (date.getUTCDay() + 6) % 7;
  const start =
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate() - day,
    ) - KST;
  return {
    id: iso(start + KST).slice(0, 10),
    startAt: iso(start),
    endAt: iso(start + WEEK),
    timeZone: 'Asia/Seoul',
  };
}

export function ensureWeeklyReview(state, now = Date.now()) {
  const ledger = ensureHybridLedger(state);
  ledger.weeklyReview ??= {
    version: 1,
    startedAt: iso(now),
    cursor: tradingWeek(now).startAt,
    reports: [],
    proposals: [],
    accountObservation: null,
  };
  return ledger.weeklyReview;
}

function observeAccounts(state, book, now) {
  const week = tradingWeek(now);
  if (book.accountObservation?.week !== week.id)
    book.accountObservation = { week: week.id, accounts: {} };
  for (const [id, accountState] of [
    ['main', state],
    ...Object.entries(state.comparisons ?? {}),
  ]) {
    for (const currency of ['KRW', 'USD']) {
      const account = accountState.accounts?.[currency];
      if (!account) continue;
      const value = equity(accountState, currency);
      const key = `${id}:${currency}`;
      const observed = book.accountObservation.accounts[key] ?? {
        id,
        name:
          accountState.displayName ?? (id === 'main' ? '기준 모의계좌' : id),
        currency,
        startAt: iso(now),
        startEquity: value,
        startRealizedPnl: account.realizedPnl,
        startFees: account.fees,
        peakEquity: value,
        maxDrawdownPct: 0,
        staleMarks: false,
      };
      observed.endAt = iso(now);
      observed.endEquity = value;
      observed.endRealizedPnl = account.realizedPnl;
      observed.endFees = account.fees;
      observed.peakEquity = Math.max(observed.peakEquity, value);
      if (observed.peakEquity > 0)
        observed.maxDrawdownPct = Math.max(
          observed.maxDrawdownPct,
          (1 - value / observed.peakEquity) * 100,
        );
      observed.staleMarks ||= accountState.positions.some(
        (position) => position.currency === currency && position.markStale,
      );
      book.accountObservation.accounts[key] = observed;
    }
  }
}

function accountPerformance(book, week) {
  if (book.accountObservation?.week !== week.id) return [];
  return Object.values(book.accountObservation.accounts).map((observation) => ({
    id: observation.id,
    name: observation.name,
    currency: observation.currency,
    startAt: observation.startAt,
    endAt: observation.endAt,
    startEquity: observation.startEquity,
    endEquity: observation.endEquity,
    returnPct:
      observation.staleMarks || observation.startEquity <= 0
        ? null
        : (observation.endEquity / observation.startEquity - 1) * 100,
    realizedPnl: observation.endRealizedPnl - observation.startRealizedPnl,
    fees: observation.endFees - observation.startFees,
    maxDrawdownPct: observation.maxDrawdownPct,
    staleMarks: observation.staleMarks,
  }));
}

function periodReport(state, week, now, startedAt) {
  const rows = readHybridLedger(state).recommendations;
  const start = Date.parse(week.startAt),
    end = Math.min(Date.parse(week.endAt), now);
  const closed = rows.filter((row) => {
    const at = Date.parse(row.outcome?.closedAt ?? '');
    return (
      ['closed', 'ambiguous'].includes(row.outcome?.status) &&
      at >= start &&
      at < end
    );
  });
  // Period statistics are descriptive only; the full independent cohort is
  // always used for promotion. No period slice can authorize a strategy.
  const {
    promotionByStrategy: _promotion,
    validationPolicy: _policy,
    claim: _claim,
    ...metrics
  } = summarizeRecommendationOutcomes(closed, now, null);
  const openAtEnd = rows.filter((row) => {
    const filled = Date.parse(row.outcome?.filledAt ?? '');
    const exited = Date.parse(row.outcome?.closedAt ?? '');
    return filled < end && (!Number.isFinite(exited) || exited >= end);
  }).length;
  const missing = Object.values(metrics.coverageExcluded).reduce(
    (sum, value) => sum + value,
    0,
  );
  const gaps = (state.outages ?? []).filter(
    (gap) => Date.parse(gap.from) < end && Date.parse(gap.to) > start,
  );
  const configurationKey = strategyConfigurationKey(state.config);
  const mismatched = closed.filter(
    (row) =>
      row.evaluation?.configurationKey !== configurationKey ||
      row.evaluation?.policyVersion !== FORWARD_VALIDATION_POLICY,
  ).length;
  return {
    ...week,
    generatedAt: iso(now),
    frozen: now >= Date.parse(week.endAt),
    observedSince: startedAt,
    partial: Date.parse(startedAt) > start || gaps.length > 0,
    configurationKey,
    mismatchedConfigurationOrPolicy: mismatched,
    metrics: {
      ...metrics,
      openAtEnd,
      closedObserved: closed.length,
      unmeasuredClosed: closed.length - metrics.count,
    },
    gaps: gaps.map(({ from, to, minutes }) => ({ from, to, minutes })),
    findings: [
      ...(metrics.count < 20
        ? [
            '완료 표본 20건 미만: 이번 주 결과로 매개변수를 최적화하지 않습니다.',
          ]
        : []),
      ...(missing || closed.length > metrics.count
        ? [
            '측정하지 못한 거래가 있습니다. 누락을 해결하기 전에는 변경안을 자동 생성하지 않습니다.',
          ]
        : []),
      ...(metrics.count >= 20 && metrics.averageR < 0
        ? [
            '비용 반영 평균 손익이 음수입니다. 거래량 조건을 강화하는 후보를 별도로 검증할 수 있습니다.',
          ]
        : []),
      ...(metrics.count > 0 && metrics.doubleCostTotalR <= 0
        ? ['비용을 2배로 가정하면 누적 손익이 양수가 아닙니다.']
        : []),
      ...(gaps.length
        ? [
            '시세 관찰 중단이 포함된 주간입니다. 연속 운용 성과로 판단하지 않습니다.',
          ]
        : []),
      ...(mismatched
        ? [
            '다른 설정 또는 이전 검증 정책의 결과가 포함되어 자동 변경안 생성에서 제외합니다.',
          ]
        : []),
    ],
    claim:
      '추천 신호의 관찰 성과이며 계좌 수익률이 아닙니다. R은 최초 거래 위험 단위입니다.',
  };
}

export function candidateGate(state, proposal, now = Date.now()) {
  const unchanged =
    proposal.baseConfigurationKey === strategyConfigurationKey(state.config);
  const intact =
    proposal.policyVersion === FORWARD_VALIDATION_POLICY &&
    proposal.configurationKey === strategyConfigurationKey(proposal.config) &&
    proposal.candidate?.config &&
    strategyConfigurationKey(proposal.candidate.config) ===
      proposal.configurationKey &&
    proposal.control?.config &&
    strategyConfigurationKey(proposal.control.config) ===
      proposal.baseConfigurationKey;
  // Recompute from raw records, never trust a persisted eligible flag.
  const rows = proposal.candidate?.hybridExperiment?.recommendations ?? [];
  const ownRows = rows.filter(
    (row) =>
      Date.parse(row.createdAt) >= Date.parse(proposal.testingStartedAt) &&
      row.id?.startsWith(`${proposal.candidate?.id}:recommendation:`),
  );
  const summary = summarizeRecommendationOutcomes(
    ownRows,
    now,
    proposal.configurationKey,
  );
  const controlRows = (
    proposal.control?.hybridExperiment?.recommendations ?? []
  ).filter(
    (row) =>
      Date.parse(row.createdAt) >= Date.parse(proposal.testingStartedAt) &&
      row.id?.startsWith(`${proposal.control?.id}:recommendation:`),
  );
  const control = summarizeRecommendationOutcomes(
    controlRows,
    now,
    proposal.baseConfigurationKey,
  );
  const scopes = CANDIDATE_SCOPES.map((key) => ({
    key,
    evidence: summary.promotionByStrategy[key] ?? null,
    control: control.promotionByStrategy[key] ?? null,
    passed:
      summary.promotionByStrategy[key]?.eligible === true &&
      control.promotionByStrategy[key]?.allFilledOutcomesMeasured === true &&
      control.promotionByStrategy[key]?.closedTrades >= 200 &&
      control.promotionByStrategy[key]?.completedWindows >= 2 &&
      summary.promotionByStrategy[key].averageR >
        control.promotionByStrategy[key].averageR &&
      summary.promotionByStrategy[key].doubleCostCumulativeR >
        control.promotionByStrategy[key].doubleCostCumulativeR,
  }));
  const idle =
    state.status !== 'running' &&
    !state.positions?.length &&
    !state.pending?.length;
  const eligible =
    proposal.status === 'testing' &&
    unchanged &&
    Boolean(intact) &&
    scopes.every((scope) => scope.passed);
  return {
    eligible,
    canApply: eligible && idle,
    unchanged,
    intact: Boolean(intact),
    idle,
    scopes,
    observedSignals: ownRows.length,
    reason: !unchanged
      ? '기준 설정이 바뀌었습니다. 새 후보로 다시 검증해야 합니다.'
      : !intact
        ? '후보 설정 또는 검증 정책이 변경됐습니다.'
        : !eligible
          ? '국내·미국의 추세·돌파 전략 모두 전진 검증을 통과하고, 함께 관찰한 기준 전략보다 평균·비용 2배 손익이 좋아야 합니다.'
          : !idle
            ? '적용 전 매매를 일시정지하고 기존 보유·대기 주문을 정리해야 합니다.'
            : '검증을 통과했습니다. 일시정지한 빈 모의계좌에 적용할 수 있습니다.',
  };
}

export function proposeStrategy(
  state,
  patch,
  now,
  { validateConfig, createCandidate },
  source = 'manual',
  reportId = null,
) {
  const book = ensureWeeklyReview(state, now);
  if (book.proposals.length >= 7)
    throw new Error(
      '반복 최적화를 제한하기 위해 후보는 최대 7개까지 등록할 수 있습니다.',
    );
  if (book.proposals.some((item) => item.status === 'testing'))
    throw new Error(
      '기존 후보 검증을 마치거나 취소한 후 새 후보를 등록해 주세요.',
    );
  if (
    !patch ||
    typeof patch !== 'object' ||
    Array.isArray(patch) ||
    !Object.keys(patch).length ||
    Object.entries(patch).some(
      ([key, value]) =>
        !Object.hasOwn(state.config, key) ||
        typeof value !== 'number' ||
        !Number.isFinite(value),
    )
  )
    throw new Error('변경할 전략 설정과 숫자가 필요합니다.');
  if (
    Object.entries(patch).some(
      ([key, value]) => COST_KEYS.has(key) && value < state.config[key],
    )
  )
    throw new Error(
      '후보 검증에서 거래 비용을 낮춰 성과를 개선할 수 없습니다.',
    );
  const config = validateConfig({ ...state.config, ...patch });
  const configurationKey = strategyConfigurationKey(config);
  if (configurationKey === strategyConfigurationKey(state.config))
    throw new Error('현재 설정과 다른 변경값이 필요합니다.');
  if (book.proposals.some((item) => item.configurationKey === configurationKey))
    throw new Error('같은 설정의 후보는 다시 등록할 수 없습니다.');
  const id = `strategy-${randomUUID()}`;
  const proposal = {
    id,
    status: 'testing',
    source,
    reportId,
    createdAt: iso(now),
    testingStartedAt: iso(now),
    baseConfigurationKey: strategyConfigurationKey(state.config),
    configurationKey,
    policyVersion: FORWARD_VALIDATION_POLICY,
    config,
    changes: Object.entries(patch)
      .filter(([key, value]) => state.config[key] !== value)
      .map(([key, to]) => ({ key, from: state.config[key], to })),
    candidate: createCandidate(config, id, now),
    control: createCandidate(state.config, `${id}-control`, now),
  };
  book.proposals.unshift(proposal);
  return proposal;
}

export function weeklyStrategyCommand(state, command, now, dependencies) {
  const book = ensureWeeklyReview(state, now);
  if (command.action === 'strategy_propose')
    return proposeStrategy(state, command.config, now, dependencies);
  const proposal = book.proposals.find(
    (item) => item.id === command.proposalId,
  );
  if (!proposal || proposal.status !== 'testing')
    throw new Error('검증 중인 전략 후보를 찾을 수 없습니다.');
  if (command.action === 'strategy_cancel') {
    proposal.status = 'cancelled';
    proposal.closedAt = iso(now);
    return proposal;
  }
  const gate = candidateGate(state, proposal, now);
  if (!gate.canApply) throw new Error(gate.reason);
  state.config = dependencies.validateConfig(proposal.config);
  state.pending = [];
  state.strategyEvidence = {}; // Candidate evidence never becomes baseline authorization.
  proposal.status = 'applied';
  proposal.closedAt = iso(now);
  return proposal;
}

/** Called once per accepted market frame, in the same database transaction. */
export function syncWeeklyReview(state, frame, now, dependencies) {
  const book = ensureWeeklyReview(state, now);
  const currentStart = Date.parse(tradingWeek(now).startAt);
  let cursor = Date.parse(book.cursor);
  // A long outage produces explicitly partial reports; it never replays fills.
  if (currentStart - cursor > 104 * WEEK) cursor = currentStart - 104 * WEEK;
  while (cursor < currentStart) {
    const report = periodReport(
      state,
      tradingWeek(cursor),
      now,
      book.startedAt,
    );
    report.accounts = accountPerformance(book, report);
    if (!book.reports.some((item) => item.startAt === report.startAt)) {
      book.reports.unshift(report);
      if (
        !report.partial &&
        !report.mismatchedConfigurationOrPolicy &&
        report.metrics.count >= 20 &&
        report.metrics.unmeasuredClosed === 0 &&
        report.metrics.averageR < 0 &&
        !book.proposals.some((item) => item.status === 'testing') &&
        book.proposals.length < 7
      ) {
        const ratio = Math.min(
          5,
          Math.round((state.config.minVolumeRatio + 0.2) * 10) / 10,
        );
        if (
          ratio > state.config.minVolumeRatio &&
          !book.proposals.some(
            (item) =>
              item.configurationKey ===
              strategyConfigurationKey({
                ...state.config,
                minVolumeRatio: ratio,
              }),
          )
        )
          proposeStrategy(
            state,
            { minVolumeRatio: ratio },
            now,
            dependencies,
            'weekly',
            report.id,
          );
      }
    }
    cursor += WEEK;
  }
  book.cursor = iso(currentStart);
  book.reports = book.reports.slice(0, 104);
  observeAccounts(state, book, now);
  for (const proposal of book.proposals) {
    if (proposal.status !== 'testing') continue;
    if (
      proposal.baseConfigurationKey !==
        strategyConfigurationKey(state.config) ||
      proposal.policyVersion !== FORWARD_VALIDATION_POLICY
    ) {
      proposal.status = 'stale';
      proposal.closedAt = iso(now);
      continue;
    }
    // Only a newer frame can reach a candidate. Historical rows and baseline
    // authorization are never copied into its empty independent ledger.
    if (
      Date.parse(frame.collectedAt) <= Date.parse(proposal.testingStartedAt) ||
      Date.parse(frame.collectedAt) <=
        Date.parse(proposal.candidate.marketData.checkedAt ?? '')
    )
      continue;
    proposal.candidate = dependencies.updateCandidate(
      proposal.candidate,
      frame,
      now,
    );
    proposal.control = dependencies.updateCandidate(
      proposal.control,
      frame,
      now,
    );
    for (const experiment of [proposal.candidate, proposal.control]) {
      // Next frame rebuilds these inputs. Persist only the experiment's ledger,
      // not fourteen copies of the full universe and daily price history.
      experiment.instruments = [];
      experiment.benchmarks = [];
      experiment.priceHistory = {};
    }
  }
}

export function weeklyReviewView(state, now = Date.now()) {
  const book = readHybridLedger(state).weeklyReview;
  if (!book) return null;
  return {
    version: book.version,
    startedAt: book.startedAt,
    nextReportAt: tradingWeek(now).endAt,
    current: {
      ...periodReport(state, tradingWeek(now), now, book.startedAt),
      accounts: accountPerformance(book, tradingWeek(now)),
    },
    reports: book.reports,
    proposals: book.proposals.map(({ candidate, control, ...proposal }) => ({
      ...proposal,
      gate: candidateGate(state, { ...proposal, candidate, control }, now),
    })),
    candidateLimit: 7,
    schedule: '매주 월요일 00:00 한국 시간 이후 첫 시세 갱신 시 저장',
  };
}
