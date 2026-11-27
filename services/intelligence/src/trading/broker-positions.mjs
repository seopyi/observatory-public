import { createHash } from 'node:crypto';
import { ensureBrokerPaperBook, submissionBlockers } from './broker-paper.mjs';
import { eventEntryAllowedNow } from './event-intelligence.mjs';
import { domesticSession } from './kis-domestic-session.mjs';
import { brokerReconciliationAllowsTrading } from './paper-budget-review.mjs';
import { strategyAssessment, SWING_STRATEGY } from './strategies.mjs';
import {
  financialEntryCheck,
  FINANCIAL_POLICY,
} from './financial-assessment.mjs';
import {
  capturePositionStudy,
  advancePositionStudies,
} from './position-study.mjs';

// Fixed forward hypotheses. Each sleeve owns cash, slots and exit rules;
// quantities and realized P&L come exclusively from the shared broker ledger.
export const POSITION_POLICY = 'kis-multi-horizon-v2';
export const POSITION_SPECS = Object.freeze({
  swing: Object.freeze({
    name: '스윙',
    strategyId: 'position-swing',
    capitalPct: 5,
    maxPositions: 2,
    maxHoldingDays: 30,
    stopAtr: 2,
    rewardR: 2,
    riskPct: 0.5,
    totalRiskPct: 2,
    dailyLossPct: 1,
    totalLossPct: 3,
  }),
  longterm: Object.freeze({
    name: '장기 추세',
    strategyId: 'position-longterm',
    capitalPct: 5,
    maxPositions: 2,
    maxHoldingDays: 365,
    stopAtr: 3,
    rewardR: 4,
    riskPct: 1,
    totalRiskPct: 3,
    dailyLossPct: 1,
    totalLossPct: 5,
  }),
});
const OPEN = new Set([
  'planned',
  'submitting',
  'accepted',
  'partially_filled',
  'cancel_pending',
  'unknown',
]);
const ACTIVE = new Set(['awaiting_entry', 'open', 'exiting']);
const at = (value) => Date.parse(value ?? '');
const iso = (value) => new Date(value).toISOString();
const dayAt = (now) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
const code = (symbol) => String(symbol ?? '').slice(0, 6);
const positive = (n) => Number.isFinite(n) && n > 0;
export const positionSleeve = (book, trade) =>
  book.positionStrategies?.sleeves?.[trade.horizon];
export const positionTrades = (book) =>
  Object.values(book?.positionStrategies?.sleeves ?? {}).flatMap(
    (s) => s.trades,
  );

export function startBrokerPositions(state, command, now = Date.now()) {
  const book = ensureBrokerPaperBook(state, now);
  if (book.positionStrategies?.enabled) return book.positionStrategies;
  if (book.positionStrategies)
    throw new Error('기존 병행 운용 기록을 초기화할 수 없습니다.');
  const cash = book.accountBaselines?.['paper-krw']?.cash;
  if (!positive(cash)) throw new Error('국내 계좌 기준현금이 필요합니다.');
  const configurationKey = createHash('sha256')
    .update(
      JSON.stringify({
        policy: POSITION_POLICY,
        specs: POSITION_SPECS,
        config: state.config,
      }),
    )
    .digest('hex')
    .slice(0, 24);
  book.positionStrategies = {
    enabled: true,
    policyVersion: POSITION_POLICY,
    configurationKey,
    startedAt: iso(now),
    startedBy: command.actor,
    sleeves: Object.fromEntries(
      Object.entries(POSITION_SPECS).map(([horizon, spec]) => [
        horizon,
        {
          ...spec,
          horizon,
          capital: (cash * spec.capitalPct) / 100,
          // Aggregate account risk remains the existing account limit.
          config: {
            ...state.config,
            allocationPct: spec.capitalPct / spec.maxPositions,
            riskPerTradePct: (spec.capitalPct * spec.riskPct) / 100,
          },
          trades: [],
          decisions: {},
          openingByDay: {},
          lastDecision: null,
        },
      ]),
    ),
  };
  // Old trials retain their fills and frozen exits. New positions use new IDs.
  if (book.experiment) book.experiment.entriesEnabled = false;
  book.audit.unshift({
    type: 'broker_positions_started',
    at: iso(now),
    actor: command.actor,
    reason: command.reason,
    policyVersion: POSITION_POLICY,
    configurationKey,
  });
  return book.positionStrategies;
}

// Four rotating/held symbols, plus up to three paired-study symbols when real
// holdings already occupy the rotation. Held positions are always retained.
export function positionCollectionAssets(assets, state, now = Date.now()) {
  if (!state.brokerPaper?.positionStrategies?.enabled) return assets;
  const selected = new Map(
    assets.map((a) => [a.symbol, { ...a, brokerPositionCandidate: false }]),
  );
  const eligible = assets
    .filter(
      (a) =>
        a.currency === 'KRW' &&
        /^\d{6}\.(KS|KQ)$/.test(a.symbol) &&
        a.entryUniverseAllowed !== false,
    )
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
  const retained = [
    ...positionTrades(state.brokerPaper).filter((t) => ACTIVE.has(t.status)),
    ...[
      ...new Map(
        (state.brokerPaper.positionStrategies.studies ?? [])
          .filter((o) => ['pending', 'open'].includes(o.status))
          .map((o) => [o.symbol, o]),
      ).values(),
    ].slice(0, 3),
  ];
  const free = Math.max(0, 4 - new Set(retained.map((t) => t.symbol)).size);
  const offset = eligible.length
    ? (Math.floor(now / 600_000) * 4) % eligible.length
    : 0;
  for (let i = 0; i < Math.min(free, eligible.length); i++) {
    const asset = eligible[(offset + i) % eligible.length];
    selected.get(asset.symbol).brokerPositionCandidate = true;
  }
  for (const trade of retained) {
    const asset = selected.get(trade.symbol) ??
      (state.instruments ?? []).find((a) => a.symbol === trade.symbol) ?? {
        symbol: trade.symbol,
        name: trade.name,
        currency: 'KRW',
        stockCode: code(trade.symbol),
        exchange: trade.symbol.endsWith('.KQ') ? 'KOE' : 'KSC',
        market: '한국',
        benchmark: trade.symbol.endsWith('.KQ') ? '^KQ11' : '^KS11',
        entryUniverseAllowed: false,
      };
    selected.set(trade.symbol, { ...asset, brokerPositionCandidate: true });
  }
  return [...selected.values()];
}

function marketChecks(
  state,
  instrument,
  horizon,
  now,
  includeFinancials = true,
) {
  const f = instrument?.features;
  const benchmark = (state.benchmarks ?? []).find(
    (b) => b.symbol === instrument?.benchmark,
  );
  const b = benchmark?.features;
  const check = (label, passed) => ({ label, passed: Boolean(passed) });
  const fresh = (q) =>
    Number.isFinite(at(q?.at)) &&
    at(q.at) <= now &&
    now - at(q.at) <= 120_000 &&
    at(q.receivedAt) <= now &&
    now - at(q.receivedAt) <= 120_000;
  const checks = [
    check(
      '국내 정규장 최신 KIS 시세',
      instrument?.currency === 'KRW' &&
        instrument.provider === 'KIS Open API paper REST' &&
        instrument.synthetic === false &&
        instrument.state === 'ready' &&
        instrument.tradable === true &&
        instrument.brokerPaperEligible === true &&
        fresh(instrument),
    ),
    check('신규 진입 후보', instrument?.entryUniverseAllowed !== false),
    check(
      '확정 일봉과 지수 기준일 일치',
      f?.asOf &&
        f.asOf === b?.asOf &&
        f.asOf < dayAt(now) &&
        Number.isFinite(at(f.asOf)) &&
        now - at(f.asOf) <= 10 * 86_400_000,
    ),
    check(
      '최신 시장 기준자료',
      benchmark?.state === 'ready' &&
        benchmark.synthetic === false &&
        fresh(benchmark),
    ),
    check(
      '뉴스·공시 확인',
      instrument?.eventRisk?.status === 'clear' &&
        eventEntryAllowedNow(instrument, now),
    ),
    check('일평균 거래대금 10억원 이상', f?.averageTradingValue20 >= 1e9),
    check('유효한 ATR', positive(f?.atr14)),
  ];
  if (horizon === 'swing') {
    const assessment = instrument
      ? strategyAssessment(
          instrument,
          {
            ...positionSleeve(state.brokerPaper, { horizon }).config,
            swingMinSignals: 3,
          },
          state.benchmarks ?? [],
          now,
          SWING_STRATEGY,
        )
      : null;
    checks.push({
      ...check('스윙 추세 조건', assessment?.eligible),
      details: assessment?.checks ?? [],
    });
  } else {
    checks.push(
      check(
        '200일 이력과 종가 확인',
        instrument?.indicators?.historyCount >= 201 &&
          positive(f?.sma200) &&
          positive(f?.previousSma200),
      ),
      check(
        '종목 장기 상승 추세',
        instrument?.indicators?.lastClose > f?.sma60 &&
          instrument.price > f?.sma60 &&
          f?.sma60 > f?.sma200 &&
          f?.return60 > 0,
      ),
      check(
        '시장 장기 상승 추세',
        positive(b?.sma200) && benchmark?.price > b.sma200 && b.return60 > 0,
      ),
      check(
        '60일 지수 대비 상대강도 양수',
        Number.isFinite(b?.return60) && f?.return60 > b.return60,
      ),
      check(
        '과열 제한 3 ATR 이내',
        Number.isFinite(f?.extensionAtr) && f.extensionAtr <= 3,
      ),
    );
  }
  if (includeFinancials)
    checks.push(financialEntryCheck(instrument, horizon, now));
  return checks;
}

// Net cash and risk reservations belong to a sleeve, never to account P&L.
export function positionBudget(
  book,
  sleeve,
  instruments = [],
  now = Date.now(),
) {
  const ids = new Set(sleeve.trades.map((t) => t.id));
  const orders = (book.orders ?? []).filter((o) => ids.has(o.sourceTradeId));
  const byId = new Map(orders.map((o) => [o.clientOrderId, o]));
  const quantities = new Map();
  let cash = sleeve.capital,
    realizedFlow = 0,
    reservedCash = 0,
    risk = 0;
  for (const fill of book.executions ?? []) {
    const order = byId.get(fill.clientOrderId);
    if (!order) continue;
    const sign = order.leg === 'entry' ? 1 : -1;
    quantities.set(
      order.sourceTradeId,
      (quantities.get(order.sourceTradeId) ?? 0) + sign * fill.quantity,
    );
    const flow = -sign * fill.quantity * fill.price - Number(fill.fee ?? 0);
    cash += flow;
    realizedFlow += flow;
  }
  for (const order of orders.filter(
    (o) => o.leg === 'entry' && OPEN.has(o.state),
  )) {
    reservedCash +=
      Number(order.remainingQuantity ?? order.quantity ?? 0) *
      order.limitPrice *
      (1 + sleeve.config.feeBps / 10_000);
  }
  let equity = cash,
    unknownMark = false;
  for (const trade of sleeve.trades) {
    const held = Math.max(0, quantities.get(trade.id) ?? 0);
    const pending = orders
      .filter(
        (o) =>
          o.sourceTradeId === trade.id &&
          o.leg === 'entry' &&
          OPEN.has(o.state),
      )
      .reduce((sum, o) => sum + Number(o.remainingQuantity ?? 0), 0);
    risk += (held + pending) * trade.plan.riskPerShare;
    if (!held) continue;
    const q = instruments.find((i) => i.symbol === trade.symbol);
    if (
      !positive(q?.price) ||
      at(q.at) > now ||
      !Number.isFinite(at(q?.at)) ||
      now - at(q.at) > 120_000
    )
      unknownMark = true;
    else equity += held * q.price;
  }
  return {
    cash,
    availableCash: Math.max(0, cash - reservedCash),
    reservedCash,
    risk,
    availableRisk: Math.max(
      0,
      (sleeve.capital * sleeve.totalRiskPct) / 100 - risk,
    ),
    pnl: unknownMark ? null : equity - sleeve.capital,
    unknownMark,
    realizedFlow,
  };
}

function reservedSymbols(book, excludeId) {
  const symbols = new Set(
    (book.observations?.['paper-krw']?.positions ?? [])
      .filter((p) => p.quantity > 0)
      .map((p) => code(p.symbol)),
  );
  for (const order of book.orders ?? [])
    if (
      order.accountId === 'paper-krw' &&
      order.sourceTradeId !== excludeId &&
      OPEN.has(order.state)
    )
      symbols.add(code(order.symbol));
  for (const t of [...positionTrades(book), ...(book.intraday?.trades ?? [])])
    if (t.id !== excludeId && t.currency === 'KRW' && ACTIVE.has(t.status))
      symbols.add(code(t.symbol));
  return symbols;
}

export function brokerPositionEntryBlockers(
  state,
  trade,
  instrument,
  now,
  includeFinancials = true,
) {
  const book = state.brokerPaper,
    sleeve = positionSleeve(book, trade);
  const reasons = [];
  if (
    !book.positionStrategies?.enabled ||
    !sleeve ||
    sleeve.haltedAt ||
    state.status !== 'running'
  )
    reasons.push('운용 대기·중단');
  if (!sleeve) return reasons;
  const observedAt = at(book.observations?.['paper-krw']?.observedAt);
  if (
    !Number.isFinite(observedAt) ||
    observedAt > now ||
    now - observedAt > 120_000
  )
    reasons.push('계좌 관측 지연');
  if (!brokerReconciliationAllowsTrading(book, 'paper-krw'))
    reasons.push('계좌 대사 확인 필요');
  if (
    trade.policyVersion !== book.positionStrategies.policyVersion ||
    trade.configurationKey !== book.positionStrategies.configurationKey ||
    trade.status !== 'awaiting_entry' ||
    at(trade.expiresAt) <= now ||
    trade.outcome?.status !== 'open'
  )
    reasons.push('신호 만료·정책 변경');
  const session = domesticSession(now);
  if (!session.orderAllowed || now >= session.closeAt - 10 * 60_000)
    reasons.push('신규 진입 시간 밖');
  reasons.push(
    ...marketChecks(state, instrument, trade.horizon, now, includeFinancials)
      .filter((c) => !c.passed)
      .map((c) => c.label),
  );
  if (reservedSymbols(book, trade.id).has(code(trade.symbol)))
    reasons.push('다른 전략 보유·진입 대기');
  if (
    sleeve.trades.filter((t) => t.id !== trade.id && ACTIVE.has(t.status))
      .length >= sleeve.maxPositions
  )
    reasons.push('전략 보유 한도');
  const budget = positionBudget(book, sleeve, state.instruments, now);
  if (budget.unknownMark) reasons.push('전략 보유 평가 누락');
  const entry = Math.max(instrument?.price ?? 0, trade.plan?.entryPrice ?? 0);
  if (
    !(
      instrument?.price > trade.plan?.stopPrice &&
      instrument.price < trade.plan?.targetPrice
    )
  )
    reasons.push('진입·손절·목표 조건 변경');
  if (
    entry * (1 + sleeve.config.feeBps / 10_000) >
    Math.min(budget.availableCash, sleeve.capital / sleeve.maxPositions)
  )
    reasons.push('전략 배정 현금 부족');
  if (
    trade.plan?.riskPerShare >
    Math.min(budget.availableRisk, (sleeve.capital * sleeve.riskPct) / 100)
  )
    reasons.push('전략 위험 예산 부족');
  reasons.push(
    ...submissionBlockers(book, {
      accountId: 'paper-krw',
      strategyId: trade.strategyId,
    }),
  );
  return [...new Set(reasons)];
}
export const brokerPositionEntryEligible = (state, trade, instrument, now) =>
  brokerPositionEntryBlockers(state, trade, instrument, now).length === 0;

function decision(
  sleeve,
  symbol,
  day,
  stage,
  reasons,
  checks,
  now,
  policyVersion,
) {
  const id = `${day}:${symbol}`;
  const previous = sleeve.decisions[id];
  if (
    previous?.policyVersion === (policyVersion ?? POSITION_POLICY) &&
    previous?.stage === stage &&
    JSON.stringify(previous.reasons) === JSON.stringify(reasons)
  )
    return;
  sleeve.decisions[id] = {
    policyVersion: policyVersion ?? POSITION_POLICY,
    id,
    symbol,
    day,
    stage,
    reasons,
    checks,
    at: iso(now),
  };
  const event = {
    ...sleeve.decisions[id],
    horizon: sleeve.horizon,
    policyVersion: policyVersion ?? POSITION_POLICY,
    sessionOpen: domesticSession(now).orderAllowed,
  };
  event.id = createHash('sha256').update(JSON.stringify(event)).digest('hex');
  sleeve.decisionEvents = [...(sleeve.decisionEvents ?? []), event].slice(
    -1000,
  );
  sleeve.lastDecision = sleeve.decisions[id];
}

export function recordBrokerPositionDecision(
  state,
  trade,
  stage,
  reasons,
  now,
  diagnostics,
) {
  if (trade?.origin !== 'broker-position') return;
  const sleeve = positionSleeve(state.brokerPaper, trade);
  if (!sleeve) return;
  trade.executionDecision = { stage, reasons, at: iso(now), diagnostics };
  decision(
    sleeve,
    trade.symbol,
    trade.sessionDate,
    stage,
    reasons,
    sleeve.decisions[`${trade.sessionDate}:${trade.symbol}`]?.checks ?? [],
    now,
    trade.policyVersion,
  );
}

export function syncBrokerPositions(state, now = Date.now()) {
  const book = state.brokerPaper,
    run = book?.positionStrategies;
  if (!run?.enabled) return;
  if (run.policyVersion !== POSITION_POLICY) {
    run.policyChanges ??= [];
    run.policyChanges.push({
      from: run.policyVersion,
      to: POSITION_POLICY,
      at: iso(now),
      financialPolicy: FINANCIAL_POLICY,
    });
    run.configurationKey = createHash('sha256')
      .update(
        JSON.stringify({
          previous: run.configurationKey,
          policy: POSITION_POLICY,
          financialPolicy: FINANCIAL_POLICY,
        }),
      )
      .digest('hex')
      .slice(0, 24);
    run.policyVersion = POSITION_POLICY;
  }
  advancePositionStudies(run, state.instruments ?? [], now);
  const day = dayAt(now);
  for (const [horizon, sleeve] of Object.entries(run.sleeves)) {
    for (const trade of sleeve.trades) {
      const orders = book.orders.filter((o) => o.sourceTradeId === trade.id);
      const bought = orders
        .filter((o) => o.leg === 'entry')
        .reduce((n, o) => n + Number(o.filledQuantity ?? 0), 0);
      const sold = orders
        .filter((o) => o.leg === 'exit')
        .reduce((n, o) => n + Number(o.filledQuantity ?? 0), 0);
      if (bought > 0) {
        const entries = new Set(
          orders.filter((o) => o.leg === 'entry').map((o) => o.clientOrderId),
        );
        const fills = book.executions.filter((f) =>
          entries.has(f.clientOrderId),
        );
        trade.filledAt ??= fills[0]?.at;
        trade.entryPrice =
          fills.reduce((n, f) => n + f.quantity * f.price, 0) / bought;
        if (sold >= bought && !orders.some((o) => OPEN.has(o.state))) {
          trade.status = 'closed';
          trade.closedAt ??= iso(now);
          trade.outcome = {
            ...trade.outcome,
            status: 'closed',
            closedAt: trade.closedAt,
            actualBrokerFill: true,
          };
          continue;
        }
        trade.status = trade.outcome.status === 'open' ? 'open' : 'exiting';
        if (trade.outcome.status !== 'open') continue;
        const q = (state.instruments ?? []).find(
          (i) => i.symbol === trade.symbol,
        );
        const fresh =
          positive(q?.price) &&
          Number.isFinite(at(q.at)) &&
          at(q.at) <= now &&
          now - at(q.at) <= 120_000 &&
          q.provider === 'KIS Open API paper REST' &&
          q.state === 'ready';
        const completed = fresh
          ? (q.intraday?.oneMinute ?? []).filter(
              (bar) =>
                at(bar.at) >= Math.ceil(at(trade.filledAt) / 60_000) * 60_000 &&
                at(bar.at) > (at(trade.lastMinuteAt) || 0) &&
                at(bar.at) + 60_000 <= now,
            )
          : [];
        const stopObserved = completed.some(
          (bar) => bar.low <= trade.plan.stopPrice,
        );
        const targetObserved = completed.some(
          (bar) => bar.high >= trade.plan.targetPrice,
        );
        if (completed.length) trade.lastMinuteAt = completed.at(-1).at;
        let reason = sleeve.haltedAt ? '전략 손실 한도' : null;
        if (fresh && (q.price <= trade.plan.stopPrice || stopObserved))
          reason = '초기 ATR 손절';
        else if (fresh && (q.price >= trade.plan.targetPrice || targetObserved))
          reason = '목표 도달';
        else if (
          fresh &&
          horizon === 'swing' &&
          q.indicators?.lastClose < q.features?.sma60
        )
          reason = '확정 종가 60일선 이탈';
        else if (
          fresh &&
          horizon === 'longterm' &&
          q.features?.previousClose < q.features?.previousSma200 &&
          q.indicators?.lastClose < q.features?.sma200
        )
          reason = '확정 종가 2일 연속 200일선 이탈';
        else if (
          now - at(trade.filledAt) >=
          trade.exitPolicy.maxHoldingDays * 86_400_000
        )
          reason = '최대 보유기간';
        if (reason) {
          trade.status = 'exiting';
          trade.outcome = {
            status: 'exit_pending',
            exitKind: reason,
            closedAt: iso(now),
            actualBrokerFill: false,
          };
        }
      } else if (
        !orders.some((o) => OPEN.has(o.state)) &&
        (at(trade.expiresAt) <= now || orders.length)
      ) {
        trade.status = 'expired';
        trade.outcome = { status: 'expired', actualBrokerFill: false };
      }
    }
    const budget = positionBudget(book, sleeve, state.instruments, now);
    sleeve.budget = { ...budget, at: iso(now) };
    if (budget.pnl !== null && domesticSession(now).orderAllowed) {
      sleeve.openingByDay[day] ??= budget.pnl;
      if (
        budget.pnl <= (-sleeve.capital * sleeve.totalLossPct) / 100 ||
        budget.pnl - sleeve.openingByDay[day] <=
          (-sleeve.capital * sleeve.dailyLossPct) / 100
      )
        sleeve.haltedAt ??= iso(now);
    }
    if (sleeve.haltedAt)
      for (const t of sleeve.trades)
        if (t.status === 'open') {
          t.status = 'exiting';
          t.outcome = {
            status: 'exit_pending',
            exitKind: '전략 손실 한도',
            closedAt: iso(now),
          };
        }
    if (state.status !== 'running') continue;
    for (const instrument of state.instruments ?? []) {
      if (
        instrument.currency !== 'KRW' ||
        instrument.brokerPositionCandidate !== true
      )
        continue;
      const previous = sleeve.trades.filter(
        (t) => t.symbol === instrument.symbol && t.sessionDate === day,
      );
      // An unsubmitted expired plan can be rebuilt from new quotes, at most
      // three times per day. A filled position never re-enters on the same day.
      if (
        previous.length >= 3 ||
        previous.some(
          (t) =>
            ACTIVE.has(t.status) ||
            t.filledAt ||
            now - at(t.createdAt) < 600_000,
        )
      )
        continue;
      const signalKey = `${run.configurationKey}:${horizon}:${instrument.symbol}:${day}:${previous.length + 1}`;
      const f = instrument.features;
      const entryPrice =
        instrument.price * (1 + sleeve.config.slippageBps / 10_000);
      const stopPrice = entryPrice - sleeve.stopAtr * (f?.atr14 ?? NaN);
      const costBps =
        2 * sleeve.config.feeBps + 2 * sleeve.config.slippageBps + 20;
      const riskPerShare =
        entryPrice - stopPrice + (entryPrice * costBps) / 10_000;
      const plan = {
        entryPrice,
        stopPrice,
        targetPrice: entryPrice + sleeve.rewardR * (entryPrice - stopPrice),
        riskPerShare,
        maxQuantity: 1,
        cost: {
          feeBps: sleeve.config.feeBps,
          slippageBps: sleeve.config.slippageBps,
          sellTaxBps: 20,
        },
      };
      const trade = {
        id: `kis-position:${signalKey}`,
        signalKey,
        origin: 'broker-position',
        horizon,
        symbol: instrument.symbol,
        name: instrument.name,
        currency: 'KRW',
        market: 'KR',
        sessionDate: day,
        strategyId: sleeve.strategyId,
        policyVersion: run.policyVersion,
        configurationKey: run.configurationKey,
        signalAt: iso(now),
        createdAt: iso(now),
        expiresAt: iso(now + 5 * 60_000),
        status: 'awaiting_entry',
        quantity: 1,
        plan,
        outcome: { status: 'open' },
        exitPolicy: { maxHoldingDays: sleeve.maxHoldingDays },
        signalEvidence: {
          financialAssessment: structuredClone(
            instrument.financialAssessment ?? null,
          ),
          eventIntelligence: structuredClone(
            instrument.eventIntelligence ?? null,
          ),
          dailyAsOf: f?.asOf,
          features: structuredClone(f ?? {}),
          price: instrument.price,
          benchmark: instrument.benchmark,
          benchmarkFeatures: structuredClone(
            (state.benchmarks ?? []).find(
              (b) => b.symbol === instrument.benchmark,
            )?.features ?? {},
          ),
        },
        instrument: {
          symbol: instrument.symbol,
          currency: 'KRW',
          exchange: instrument.exchange,
        },
      };
      const checks = marketChecks(state, instrument, horizon, now);
      if (
        brokerPositionEntryBlockers(state, trade, instrument, now, false)
          .length === 0 &&
        positive(stopPrice) &&
        positive(riskPerShare)
      ) {
        capturePositionStudy(run, trade, instrument.financialAssessment, now);
      }
      const reasons = brokerPositionEntryBlockers(
        state,
        trade,
        instrument,
        now,
      );
      if (
        !(
          positive(stopPrice) &&
          positive(riskPerShare) &&
          plan.targetPrice > entryPrice
        )
      )
        reasons.push('유효한 위험 계획 필요');
      decision(
        sleeve,
        trade.symbol,
        day,
        reasons.length ? 'blocked' : 'signal',
        reasons,
        checks,
        now,
        run.policyVersion,
      );
      if (!reasons.length) sleeve.trades.push(trade);
    }
  }
}

export function brokerPositionsSummary(book) {
  const run = book?.positionStrategies;
  if (!run) return null;
  return {
    enabled: run.enabled,
    policyVersion: run.policyVersion,
    startedAt: run.startedAt,
    sleeves: Object.values(run.sleeves).map((s) => ({
      horizon: s.horizon,
      name: s.name,
      capital: s.capital,
      maxPositions: s.maxPositions,
      maxHoldingDays: s.maxHoldingDays,
      haltedAt: s.haltedAt ?? null,
      active: s.trades.filter((t) => ACTIVE.has(t.status)).length,
      closed: s.trades.filter((t) => t.status === 'closed').length,
      pending: s.trades.filter((t) => t.status === 'awaiting_entry').length,
      budget: s.budget ?? null,
      lastDecision: s.lastDecision,
      decisions: Object.values(s.decisions).slice(-12),
      trades: s.trades.slice(-30).map((t) => ({
        id: t.id,
        symbol: t.symbol,
        name: t.name,
        status: t.status,
        entryPrice: t.entryPrice ?? null,
        signalAt: t.signalAt,
        filledAt: t.filledAt ?? null,
        exitReason: t.outcome?.exitKind ?? null,
      })),
    })),
  };
}
