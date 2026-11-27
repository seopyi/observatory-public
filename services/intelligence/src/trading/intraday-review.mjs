import { usSessionDate } from './kis-us-session.mjs';
import { INTRADAY_STRATEGIES } from './intraday-strategies.mjs';
const time = (v) => Date.parse(v ?? '');
const iso = (v) => new Date(v).toISOString();
const evidenceDate = (at, currency) =>
  Number.isFinite(at)
    ? currency === 'KRW'
      ? iso(at + 9 * 3600000).slice(0, 10)
      : usSessionDate(at)
    : null;

export function intradayExecutionEvidence(state) {
  const b = state.brokerPaper;
  const trades = (b?.intraday?.trades ?? []).map((trade) => {
    const orders = b.orders.filter((o) => o.sourceTradeId === trade.id);
    const ids = new Set(orders.map((o) => o.clientOrderId));
    const currency =
      trade.currency ?? (trade.symbol?.includes('.') ? 'KRW' : 'USD');
    const knownAt = time(
      trade.signalAt ??
        trade.createdAt ??
        trade.filledAt ??
        trade.expiresAt ??
        trade.closedAt,
    );
    return {
      ...trade,
      strategyId: trade.strategyId ?? 'legacy-unclassified',
      policyVersion: trade.policyVersion ?? 'legacy-unclassified',
      configurationKey: trade.configurationKey ?? 'legacy-unclassified',
      currency,
      sessionDate: trade.sessionDate ?? evidenceDate(knownAt, currency),
      metadataCoverage:
        trade.strategyId &&
        trade.policyVersion &&
        trade.configurationKey &&
        trade.sessionDate
          ? 'complete'
          : 'legacy-partial',
      orders,
      executions: b.executions.filter((f) => ids.has(f.clientOrderId)),
    };
  });
  const decisions = (b?.intraday?.executionDecisions ?? []).map((d) => {
    const legacy = b.intraday.trades.find(
      (t) => (t.sourceObservationId ?? t.id) === d.id,
    );
    return {
      ...d,
      strategyId: d.strategyId ?? legacy?.strategyId ?? 'legacy-unclassified',
      currency:
        d.currency ??
        legacy?.currency ??
        (d.symbol?.includes('.') ? 'KRW' : 'USD'),
      sessionDate:
        d.sessionDate ??
        legacy?.sessionDate ??
        evidenceDate(
          time(d.signalAt ?? d.at),
          d.currency ??
            legacy?.currency ??
            (d.symbol?.includes('.') ? 'KRW' : 'USD'),
        ),
      policyVersion:
        d.policyVersion ?? legacy?.policyVersion ?? 'legacy-unclassified',
      configurationKey:
        d.configurationKey ?? legacy?.configurationKey ?? 'legacy-unclassified',
    };
  });
  return { trades, decisions };
}

export async function archiveIntradayExecutionEvidence(client, state) {
  const current = intradayExecutionEvidence(state);
  for (const kind of ['trades', 'decisions']) {
    const before = state.intradayEvidenceBefore?.[kind] ?? new Map();
    const changed = current[kind].filter(
      (r) => before.get(r.id) !== JSON.stringify(r),
    );
    if (!changed.length) continue;
    const table =
      kind === 'trades'
        ? 'intraday_broker_trades'
        : 'intraday_broker_decisions';
    await client.query(
      `INSERT INTO ${table}(id,strategy_id,policy_version,configuration_key,session_date,currency,payload)
      SELECT x.id,x.strategy,x.policy,x.config,x.day::date,x.currency,x.payload FROM jsonb_to_recordset($1::jsonb)
      AS x(id text,strategy text,policy text,config text,day text,currency text,payload jsonb)
      ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW() WHERE ${table}.payload IS DISTINCT FROM EXCLUDED.payload`,
      [
        JSON.stringify(
          changed.map((r) => ({
            id: r.id,
            strategy: r.strategyId,
            policy: r.policyVersion,
            config: r.configurationKey,
            day: r.sessionDate,
            currency: r.currency,
            payload: r,
          })),
        ),
      ],
    );
  }
}

export function summarizeIntradayExecution(
  { trades = [], decisions = [], observations = [] },
  now,
) {
  const groups = new Map();
  const get = (r) => {
    const key = [
      r.strategyId,
      r.policyVersion,
      r.configurationKey,
      r.currency,
    ].join('|');
    if (!groups.has(key))
      groups.set(key, {
        sessionDate: r.sessionDate,
        strategyId: r.strategyId,
        name:
          INTRADAY_STRATEGIES.find((s) => s.id === r.strategyId)?.name ??
          (r.strategyId === 'legacy-unclassified'
            ? '이전 기록(전략 미기록)'
            : r.strategyId),
        mode:
          r.currency === 'USD' &&
          INTRADAY_STRATEGIES.find((s) => s.id === r.strategyId)?.mode ===
            'paper'
            ? 'research'
            : (INTRADAY_STRATEGIES.find((s) => s.id === r.strategyId)?.mode ??
              'legacy'),
        policyVersion: r.policyVersion,
        configurationKey: r.configurationKey,
        currency: r.currency,
        signals: 0,
        acceptedSignals: 0,
        observationClosed: 0,
        dataGaps: 0,
        decisions: 0,
        candidates: 0,
        submitted: 0,
        acknowledged: 0,
        filled: 0,
        closed: 0,
        rejected: 0,
        unknown: 0,
        cancelled: 0,
        expired: 0,
        expiredBeforeSubmission: 0,
        grossRealizedPnl: 0,
        closedWins: 0,
        reportedFees: 0,
        entrySlippageBps: [],
        ackLatencyMs: [],
        fillObservationLatencyMs: [],
        unverifiedFillObservationTimes: 0,
        blocks: {},
        proposals: [],
      });
    return groups.get(key);
  };
  for (const r of observations) {
    const g = get(r);
    g.signals++;
    if (r.accepted) g.acceptedSignals++;
    if (r.outcome?.status === 'closed') g.observationClosed++;
    if (r.outcome?.status === 'data_gap') g.dataGaps++;
  }
  for (const d of decisions) {
    const g = get(d);
    g.decisions++;
    // Count each reason once per decision across its blocking history. A
    // successful submission is evidence of acceptance, not a block.
    const reasons = [...(d.history ?? []), d]
      .filter((event) => !['signal', 'submitted'].includes(event.stage))
      .flatMap((event) => event.reasons ?? [])
      .filter((reason) => reason !== 'broker_order_accepted');
    for (const reason of new Set(reasons))
      g.blocks[reason] = (g.blocks[reason] ?? 0) + 1;
  }
  for (const t of trades) {
    const g = get(t);
    g.candidates++;
    if (t.status === 'expired') g.expired++;
    const entries = t.orders.filter((o) => o.leg === 'entry'),
      exits = t.orders.filter((o) => o.leg === 'exit');
    const entryIds = new Set(entries.map((o) => o.clientOrderId)),
      exitIds = new Set(exits.map((o) => o.clientOrderId));
    const bought = t.executions.filter((f) => entryIds.has(f.clientOrderId)),
      sold = t.executions.filter((f) => exitIds.has(f.clientOrderId));
    if (entries.some((o) => o.submitAttempts > 0)) g.submitted++;
    else if (t.status === 'expired') g.expiredBeforeSubmission++;
    if (entries.some((o) => o.brokerOrderId)) g.acknowledged++;
    if (bought.length) g.filled++;
    g.rejected += entries.filter((o) => o.state === 'rejected').length;
    g.unknown += entries.filter((o) => o.state === 'unknown').length;
    g.cancelled += entries.filter((o) => o.state === 'cancelled').length;
    g.reportedFees += t.executions.reduce((s, f) => s + (f.fee ?? 0), 0);
    const qty = bought.reduce((s, f) => s + f.quantity, 0),
      soldQty = sold.reduce((s, f) => s + f.quantity, 0);
    if (qty > 0 && soldQty >= qty && t.status === 'closed') {
      const gross =
        sold.reduce((s, f) => s + f.quantity * f.price, 0) -
        bought.reduce((s, f) => s + f.quantity * f.price, 0);
      g.closed++;
      g.grossRealizedPnl += gross;
      if (gross > 0) g.closedWins++;
    }
    for (const o of entries) {
      const started = o.history?.find((h) => h.to === 'submitting'),
        ack = o.history?.find((h) => h.to === 'accepted');
      if (started && ack)
        g.ackLatencyMs.push(Math.max(0, time(ack.at) - time(started.at)));
      const first = bought
        .filter((f) => f.clientOrderId === o.clientOrderId)
        .sort((a, b) => time(a.at) - time(b.at))[0];
      if (first && started) {
        if (first.observationTimePolicy === 'kis-execution-receipt-v2')
          g.fillObservationLatencyMs.push(
            Math.max(0, time(first.at) - time(started.at)),
          );
        else g.unverifiedFillObservationTimes++;
      }
      if (first && o.limitPrice > 0)
        g.entrySlippageBps.push((first.price / o.limitPrice - 1) * 10000);
    }
  }
  for (const g of groups.values()) {
    const average = (values) =>
      values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
    g.fillRate = g.submitted ? g.filled / g.submitted : null;
    g.grossWinRate = g.closed ? g.closedWins / g.closed : null;
    g.averageAckLatencyMs = average(g.ackLatencyMs);
    g.averageFillObservationLatencyMs = average(g.fillObservationLatencyMs);
    g.averageEntrySlippageBps = average(g.entrySlippageBps);
    delete g.ackLatencyMs;
    delete g.fillObservationLatencyMs;
    delete g.entrySlippageBps;
    g.netExpectedReturn = null;
    g.profitabilityVerified = false;
    if (g.mode !== 'paper' && g.mode !== 'legacy')
      g.proposals.push({
        kind: 'research_only',
        reason: '관측 후보 · 실제 주문 전략으로 자동 승격하지 않음',
      });
    if (g.dataGaps >= 3)
      g.proposals.push({
        kind: 'repair_market_data_coverage',
        reason: '관측 시세 공백 반복 · 체결 전략 변경보다 수집 경로 확인 우선',
      });
    if (!g.filled)
      g.proposals.push({
        kind: 'collect_execution_data',
        reason: '실제 진입 체결이 없어 수익성 평가 불가',
      });
    if (g.unknown)
      g.proposals.push({
        kind: 'reconcile_unknown_orders',
        reason: '원인 불명 주문 대사 우선 · 자동 재제출 금지',
      });
    if (g.submitted && !g.filled)
      g.proposals.push({
        kind: 'inspect_unfilled_orders',
        reason: '접수·취소·호가·가격 대기시간을 확인',
      });
    const priceBlocks =
      (g.blocks.ask_above_entry_ceiling ?? 0) +
      (g.blocks.signal_price_drift ?? 0);
    if (priceBlocks >= 3)
      g.proposals.push({
        kind: 'review_quote_latency',
        reason: '가격 조건 실패 반복 · 신호·조회·호가 지연을 먼저 확인',
      });
    if ((g.blocks.market_selloff ?? 0) >= 3)
      g.proposals.push({
        kind: 'compare_rebound_hypothesis',
        reason:
          '급락 차단 반복 · 반등 후보 관측과 비교, 기존 차단 자동 제거 금지',
      });
    if (g.closed)
      g.proposals.push({
        kind: 'verify_costs_and_out_of_sample',
        reason: '체결차익과 총비용·독립 구간 성과를 별도 검증',
      });
  }
  return {
    version: 'intraday-execution-review-v2',
    generatedAt: iso(now),
    actualBrokerEvidence: true,
    automaticPromotion: false,
    netProfitVerified: false,
    groups: [...groups.values()],
  };
}

export async function refreshIntradayReview(client, state, now, days) {
  const r = state.intraday;
  if (
    r.review &&
    time(r.review.generatedAt) <= now &&
    now - time(r.review.generatedAt) < 60000
  )
    return;
  const trades = (
    await client.query(
      "SELECT payload FROM intraday_broker_trades WHERE (currency='KRW' AND session_date=$1::date) OR (currency='USD' AND session_date=$2::date)",
      days,
    )
  ).rows.map((r) => r.payload);
  const decisions = (
    await client.query(
      "SELECT payload FROM intraday_broker_decisions WHERE (currency='KRW' AND session_date=$1::date) OR (currency='USD' AND session_date=$2::date)",
      days,
    )
  ).rows.map((r) => r.payload);
  const observations = (
    await client.query(
      "SELECT payload FROM intraday_observations WHERE ((payload->>'currency'='KRW' AND session_date=$1::date) OR (payload->>'currency'='USD' AND session_date=$2::date)) AND payload->>'variant'='relaxed'",
      days,
    )
  ).rows.map((r) => r.payload);
  r.review = summarizeIntradayExecution(
    { trades, decisions, observations },
    now,
  );
  const id = days.join(':');
  await client.query(
    `INSERT INTO intraday_strategy_reviews(id,payload) VALUES($1,$2::jsonb)
    ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW()`,
    [id, JSON.stringify(r.review)],
  );
}
