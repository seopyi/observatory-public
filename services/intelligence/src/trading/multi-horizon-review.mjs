import { readBrokerState } from './broker-state-store.mjs';
import { positionTrades } from './broker-positions.mjs';
import { INTRADAY_STRATEGIES } from './intraday-strategies.mjs';
import { domesticSession } from './kis-domestic-session.mjs';
const time = (v) => Date.parse(v ?? '');
const iso = (n) => new Date(n).toISOString();

export function summarizeHorizonReview(
  { book, trades = [], decisions = [], studies = [], financialCoverage = [] },
  now = Date.now(),
) {
  const cutoff = now - 7 * 86400000,
    groups = new Map();
  const get = (t) => {
    const h = t.horizon ?? 'intraday',
      p = t.policyVersion ?? 'legacy-unclassified',
      c = t.configurationKey ?? 'legacy-unclassified',
      strategy = t.strategyId ?? h;
    const key = [h, p, c, strategy].join(':');
    if (!groups.has(key))
      groups.set(key, {
        horizon: h,
        policyVersion: p,
        configurationKey: c,
        strategyId: strategy,
        candidates: 0,
        filled: 0,
        closed: 0,
        closedLast7Days: 0,
        wins: 0,
        grossPnl: 0,
        estimatedNetPnl: 0,
        estimatedNetLast7Days: 0,
        actualNetPnl: null,
        netProfitVerified: false,
        open: 0,
        closedResults: [],
      });
    return groups.get(key);
  };
  for (const t of trades) {
    if (t.currency !== 'KRW') continue;
    const g = get(t);
    g.candidates++;
    const orders = book.orders.filter((o) => o.sourceTradeId === t.id),
      byId = new Map(orders.map((o) => [o.clientOrderId, o]));
    const fills = book.executions.filter(
      (f) => byId.has(f.clientOrderId) && time(f.at) <= now,
    );
    const buy = fills.filter((f) => byId.get(f.clientOrderId).leg === 'entry'),
      sell = fills.filter((f) => byId.get(f.clientOrderId).leg === 'exit');
    const qty = (xs) => xs.reduce((s, f) => s + f.quantity, 0),
      cash = (xs) => xs.reduce((s, f) => s + f.quantity * f.price, 0);
    if (qty(buy) > 0) g.filled++;
    if (qty(buy) > qty(sell)) g.open++;
    if (t.status !== 'closed' || !qty(buy) || qty(sell) !== qty(buy)) continue;
    const gross = cash(sell) - cash(buy),
      cost = t.plan?.cost ?? { feeBps: 5, sellTaxBps: 20 };
    const net =
      gross -
      (cash(buy) * cost.feeBps) / 10000 -
      (cash(sell) * (cost.feeBps + cost.sellTaxBps)) / 10000;
    g.closed++;
    g.grossPnl += gross;
    g.estimatedNetPnl += net;
    g.closedResults.push({ at: Math.max(...sell.map((f) => time(f.at))), net });
    if (net > 0) g.wins++;
    if (Math.max(...sell.map((f) => time(f.at))) >= cutoff) {
      g.closedLast7Days++;
      g.estimatedNetLast7Days += net;
    }
  }
  for (const h of ['intraday', 'swing', 'longterm']) {
    const run = h === 'intraday' ? book.intraday : book.positionStrategies;
    if (run?.policyVersion) {
      const strategies =
        h === 'intraday'
          ? INTRADAY_STRATEGIES.filter((s) => s.mode === 'paper').map(
              (s) => s.id,
            )
          : [run.sleeves?.[h]?.strategyId ?? `position-${h}`];
      for (const strategyId of strategies)
        get({
          horizon: h,
          policyVersion: run.policyVersion,
          configurationKey: run.configurationKey,
          strategyId,
        });
    } else if (![...groups.values()].some((g) => g.horizon === h))
      get({ horizon: h });
  }
  const funnel = {};
  for (const d of decisions.filter(
    (d) =>
      time(d.at) >= cutoff &&
      time(d.at) <= now &&
      d.sessionOpen &&
      domesticSession(time(d.at)).orderAllowed,
  )) {
    const key = `${d.horizon}:${d.policyVersion}`;
    funnel[key] ??= {
      transitions: 0,
      symbols: new Set(),
      sessions: new Set(),
      reasons: {},
      categories: {},
    };
    const f = funnel[key];
    f.transitions++;
    f.symbols.add(d.symbol);
    f.sessions.add(d.day);
    for (const r of new Set(d.reasons)) {
      f.reasons[r] = (f.reasons[r] ?? 0) + 1;
      const category = /실적|현금흐름|재무|뉴스|공시/.test(r)
        ? 'earnings_or_event'
        : /현금|예산|한도|보유/.test(r)
          ? 'capital_or_exposure'
          : /시세|기준자료|계좌|대사|확인 필요|운용/.test(r)
            ? 'data_or_operation'
            : /시간/.test(r)
              ? 'session'
              : 'technical';
      f.categories[category] = (f.categories[category] ?? 0) + 1;
    }
  }
  const paired = [];
  const byStudy = new Map();
  for (const o of studies) {
    const key = [o.horizon, o.version, o.configurationKey].join(':');
    if (!byStudy.has(key)) byStudy.set(key, []);
    byStudy.get(key).push(o);
  }
  for (const [cohort, rows] of byStudy) {
    const closed = rows
      .filter((o) => o.status === 'closed' && Number.isFinite(o.netR))
      .sort((a, b) => time(a.closedAt) - time(b.closedAt));
    const stats = (enhanced) => {
      let sum = 0,
        peak = 0,
        drawdown = 0,
        executed = 0;
      for (const o of closed) {
        const r = enhanced && !o.enhancedAccepted ? 0 : o.netR;
        if (!enhanced || o.enhancedAccepted) executed++;
        sum += r;
        peak = Math.max(peak, sum);
        drawdown = Math.max(drawdown, peak - sum);
      }
      return {
        closed: executed,
        sumNetR: sum,
        netRPerOpportunity: closed.length ? sum / closed.length : null,
        maxDrawdownR: drawdown,
      };
    };
    paired.push({
      cohort,
      signals: rows.length,
      pending: rows.filter((r) => ['pending', 'open'].includes(r.status))
        .length,
      expired: rows.filter((r) => r.status === 'expired').length,
      dataGaps: rows.filter((r) => r.status === 'data_gap').length,
      matchedClosed: closed.length,
      baseline: stats(false),
      earnings: stats(true),
      actualBrokerFills: false,
      costBasis: 'assumed',
      portfolioCapacityModeled: false,
      automaticPromotion: false,
    });
  }
  return {
    version: 'multi-horizon-weekly-review-v1',
    generatedAt: iso(now),
    windowStart: iso(cutoff),
    timeZone: 'Asia/Seoul',
    activePolicies: {
      intraday: book.intraday?.policyVersion ?? null,
      positions: book.positionStrategies?.policyVersion ?? null,
    },
    actualBrokerGroups: [...groups.values()].map(({ closedResults, ...g }) => {
      let equity = 0,
        peak = 0,
        maxDrawdown = 0,
        profits = 0,
        losses = 0;
      const weeks = new Map();
      for (const r of closedResults.sort((a, b) => a.at - b.at)) {
        equity += r.net;
        peak = Math.max(peak, equity);
        maxDrawdown = Math.max(maxDrawdown, peak - equity);
        profits += Math.max(0, r.net);
        losses += Math.max(0, -r.net);
        const day = new Date(r.at + 9 * 3600000),
          weekDay = (day.getUTCDay() + 6) % 7;
        day.setUTCDate(day.getUTCDate() - weekDay);
        const week = day.toISOString().slice(0, 10);
        const v = weeks.get(week) ?? { week, closed: 0, estimatedNetPnl: 0 };
        v.closed++;
        v.estimatedNetPnl += r.net;
        weeks.set(week, v);
      }
      return {
        ...g,
        estimatedNetWinRate: g.closed ? g.wins / g.closed : null,
        estimatedNetPerTrade: g.closed ? g.estimatedNetPnl / g.closed : null,
        estimatedClosedTradeDrawdownKRW: maxDrawdown,
        estimatedProfitFactor: losses ? profits / losses : null,
        weeklyWindows: [...weeks.values()],
        costBasis:
          'actual fill prices with frozen assumed fees and sell tax; broker all-in costs unverified',
      };
    }),
    positionFunnel: Object.entries(funnel).map(([cohort, f]) => ({
      cohort,
      ...f,
      symbols: f.symbols.size,
      sessions: f.sessions.size,
    })),
    funnelBasis:
      '장중 판단 변화 기록. 사유는 중복되며 거래기회 수나 원인별 비율이 아님. 변경 전 과거 기록은 소급 생성하지 않음.',
    financialCoverage,
    financialCoverageBasis:
      '저장된 종목의 갱신 상태. 전체 시장이나 현재 감시 종목의 보급률이 아님.',
    pairedForward: paired,
    promotion: {
      automatic: false,
      status: 'independent_validation_required',
      requirements: [
        '정책별 비용 차감 기대수익·손실폭 확인',
        '동일 입력으로 수집한 사전 등록 비교',
        '독립된 여러 주간 구간과 충분한 표본',
        '실제 주문의 자금·보유 한도와 비용 확인',
        '시세 공백·체결 대사 문제 해결',
      ],
      reason:
        '수집 연결과 고정된 실적 가설의 적용은 완료 가능하지만 수익성 검증과 자동 승격은 별개',
    },
  };
}

export async function readMultiHorizonReview(pool, now = Date.now()) {
  const state = await readBrokerState(pool),
    book = state?.brokerPaper ?? { orders: [], executions: [] };
  const [archived, decisions, studies, coverage] = await Promise.all([
    pool.query(
      "SELECT payload FROM intraday_broker_trades WHERE currency='KRW'",
    ),
    pool.query(
      "SELECT payload FROM broker_position_decisions WHERE known_at BETWEEN $1::timestamptz-INTERVAL '7 days' AND $1",
      [new Date(now)],
    ),
    pool.query('SELECT payload FROM broker_position_studies'),
    pool.query(
      "SELECT CASE WHEN checked_at<$1::timestamptz-INTERVAL '24 hours' THEN 'stale' ELSE status END status,count(*)::int symbols,min(checked_at) oldest_check,max(checked_at) newest_check FROM market_financial_coverage GROUP BY 1",
      [new Date(now)],
    ),
  ]);
  const tradeMap = new Map(
    [
      ...archived.rows.map((r) => r.payload),
      ...(book.intraday?.trades ?? []),
      ...positionTrades(book),
    ].map((t) => [t.id, t]),
  );
  return summarizeHorizonReview(
    {
      book,
      trades: [...tradeMap.values()],
      decisions: decisions.rows.map((r) => r.payload),
      studies: studies.rows.map((r) => r.payload),
      financialCoverage: coverage.rows,
    },
    now,
  );
}
