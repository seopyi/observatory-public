// Paper-only deterministic scenarios. No brokerage client or real order route exists.
import { costModel } from './features.mjs';
import { boundToPriceLimits } from './price-limits.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  allocationPct: 10,
  maxPositions: 4,
  stopLossPct: 3,
  takeProfitPct: 5,
  maxHoldingTicks: 12,
  dailyLossPct: 2,
  feeBps: 5,
  slippageBps: 8,
});
const bounds = {
  allocationPct: [1, 25],
  maxPositions: [1, 8],
  stopLossPct: [0.5, 20],
  takeProfitPct: [0.5, 50],
  maxHoldingTicks: [2, 120],
  dailyLossPct: [0.5, 10],
  feeBps: [0, 100],
  slippageBps: [0, 200],
};
const assets = [
  { symbol: 'DEMO-US', name: '가상 Atlas', currency: 'USD', base: 100 },
  { symbol: 'DEMO-KR', name: '가상 한빛테크', currency: 'KRW', base: 60_000 },
  { symbol: 'DEMO-US2', name: '가상 Nova', currency: 'USD', base: 80 },
  { symbol: 'DEMO-KR2', name: '가상 미래소재', currency: 'KRW', base: 40_000 },
];
const pricePath = [
  1, 1.002, 1.004, 1.014, 1.027, 1.043, 1.062, 1.059, 1.035, 1.01, 0.993, 0.979,
  0.967, 0.944, 0.951, 0.973, 0.984, 1.005, 1.012, 1.009, 0.996, 0.989, 1.001,
  1,
];
const round = (value, currency) =>
  Math.round((value + Number.EPSILON) * (currency === 'KRW' ? 1 : 100)) /
  (currency === 'KRW' ? 1 : 100);
const iso = (now) => new Date(now).toISOString();
const day = (now, currency) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: currency === 'KRW' ? 'Asia/Seoul' : 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now));

export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('운용 설정이 올바르지 않습니다.');
  if (Object.keys(input).some((key) => !(key in bounds)))
    throw new Error('지원하지 않는 운용 설정입니다.');
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const value = input[key];
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < min ||
      value > max
    )
      throw new Error(`${key}: ${min}~${max} 범위의 숫자가 필요합니다.`);
    if (
      ['maxPositions', 'maxHoldingTicks'].includes(key) &&
      !Number.isInteger(value)
    )
      throw new Error(`${key}: 정수가 필요합니다.`);
  }
  return { ...input };
}

export function createState(now = Date.now()) {
  return {
    version: 1,
    mode: 'simulation',
    status: 'paused',
    tick: 0,
    updatedAt: iso(now),
    lastTickAt: null,
    config: { ...DEFAULT_CONFIG },
    accounts: Object.fromEntries(
      [
        ['KRW', 10_000_000],
        ['USD', 10_000],
      ].map(([currency, cash]) => [
        currency,
        {
          currency,
          initialCash: cash,
          cash,
          realizedPnl: 0,
          fees: 0,
          day: day(now, currency),
          dayStartEquity: cash,
          blocked: false,
        },
      ]),
    ),
    positions: [],
    orders: [],
    events: [],
    journal: [
      {
        id: 'created',
        at: iso(now),
        message:
          '가상 자금 1,000만 원·1만 달러를 준비했습니다. 실제 자금은 사용하지 않습니다.',
      },
    ],
    pending: [],
    seen: [],
    quotes: {},
    equityHistory: [],
    orderCount: 0,
  };
}

export function addJournal(state, message, now) {
  state.journal.unshift({
    id: `log-${state.tick}-${(state.journalSequence = (state.journalSequence ?? 0) + 1)}`,
    at: iso(now),
    message,
  });
  state.journal = state.journal.slice(0, 100);
}

export function equity(state, currency) {
  return round(
    state.accounts[currency].cash +
      state.positions
        .filter((position) => position.currency === currency)
        .reduce(
          (sum, position) => sum + position.quantity * position.lastPrice,
          0,
        ),
    currency,
  );
}

export function snapshotState(state) {
  return {
    ...state,
    pending: undefined,
    seen: undefined,
    quotes: undefined,
    accounts: Object.values(state.accounts).map((account) => ({
      ...account,
      equity: equity(state, account.currency),
      pnl: round(
        equity(state, account.currency) - account.initialCash,
        account.currency,
      ),
    })),
    positions: state.positions.map((position) => ({
      ...position,
      pnl: round(
        position.quantity * position.lastPrice - position.costBasis,
        position.currency,
      ),
    })),
  };
}

function recordEvent(state, event, decision, reason, now, suffix = 'decision') {
  state.events.unshift({
    ...event,
    id: `${event.id}:${suffix}`,
    eventId: event.id,
    decision,
    reason,
    observedAt: iso(now),
    synthetic: true,
  });
}

export function scenarioFrame(tick, now) {
  const index = (tick - 1) % 24;
  const cycle = Math.floor((tick - 1) / 24);
  const quotes = assets.map((asset, assetIndex) => ({
    ...asset,
    price: round(
      asset.base * pricePath[(index + assetIndex * 3) % 24],
      asset.currency,
    ),
    at: iso(now),
    receivedAt: iso(now),
    synthetic: true,
    tradable: true,
    availableQuantity: 500,
  }));
  const schedule = {
    0: [
      0,
      '실적 개선',
      '분기 실적이 사전 예상치를 12% 상회',
      { surprisePct: 12, confirmed: true },
    ],
    2: [
      1,
      '자사주 매입',
      '발행주식의 3% 자사주 매입 계획 확정',
      { buybackPct: 3, confirmed: true },
    ],
    5: [
      2,
      '실적 개선',
      '호실적 발표, 이미 주가가 크게 상승',
      { surprisePct: 9, confirmed: true, pricedIn: true },
    ],
    7: [
      3,
      '자사주 매입',
      '자사주 매입 가능성 보도',
      { buybackPct: 4, confirmed: false },
    ],
    9: [
      2,
      '실적 개선',
      '분기 실적이 사전 예상치를 7% 상회',
      { surprisePct: 7, confirmed: true },
    ],
    12: [
      1,
      '전망 하향',
      '다음 분기 매출 전망 하향 조정',
      { negative: true, confirmed: true },
    ],
    15: [
      3,
      '자사주 매입',
      '발행주식의 2% 자사주 매입 계획 확정',
      { buybackPct: 2, confirmed: true },
    ],
    18: [0, '실적 개선', '예상치가 없는 잠정 실적 발표', { confirmed: true }],
    21: [
      3,
      '전망 하향',
      '수요 감소로 연간 전망 하향 조정',
      { negative: true, confirmed: true },
    ],
  };
  const spec = schedule[index];
  const events = spec
    ? [
        {
          ...assets[spec[0]],
          id: `scenario-${cycle}-${index}`,
          kind: spec[1],
          title: spec[2],
          ...spec[3],
          publishedAt: iso(now),
          firstSeenAt: iso(now),
          decisionAt: iso(now),
          synthetic: true,
          strategyVersion: 'rules-v1',
        },
      ]
    : [];
  return { quotes, events };
}

function validQuote(quote, now) {
  return (
    quote &&
    quote.synthetic === true &&
    quote.tradable === true &&
    Number.isFinite(quote.price) &&
    quote.price > 0 &&
    Number.isInteger(quote.availableQuantity) &&
    quote.availableQuantity > 0 &&
    Number.isFinite(Date.parse(quote.at)) &&
    Date.parse(quote.at) <= now &&
    now - Date.parse(quote.at) <= 15_000 &&
    Number.isFinite(Date.parse(quote.receivedAt)) &&
    Date.parse(quote.receivedAt) <= now &&
    Date.parse(quote.receivedAt) >= Date.parse(quote.at)
  );
}

export function execute(state, position, side, quote, eventId, reason, now) {
  const account = state.accounts[position.currency];
  const cost = costModel(quote, state.config);
  const price = round(
    boundToPriceLimits(
      quote,
      quote.price *
        (1 + ((side === 'buy' ? 1 : -1) * cost.slippageBps) / 10_000),
    ),
    position.currency,
  );
  const value = round(price * position.quantity, position.currency);
  // A Korean sale pays transaction tax on top of the broker fee.
  const fee = round(
    (value * (cost.feeBps + (side === 'sell' ? cost.sellTaxBps : 0))) / 10_000,
    position.currency,
  );
  if (price <= 0 || position.quantity > quote.availableQuantity) return false;
  if (side === 'buy') {
    if (value + fee > account.cash) return false;
    account.cash = round(account.cash - value - fee, position.currency);
    state.positions.push({
      ...position,
      entryPrice: price,
      costBasis: round(value + fee, position.currency),
      lastPrice: quote.price,
      openedAt: iso(now),
      openingTick: state.tick,
    });
  } else {
    // A partial exit keeps the remainder open and retires only the cost basis sold.
    const held = state.positions.find((item) => item.id === position.id),
      heldQuantity = held?.quantity ?? position.quantity,
      heldCost = held?.costBasis ?? position.costBasis;
    if (position.quantity > heldQuantity) return false;
    const soldCost = round(
      (heldCost * position.quantity) / heldQuantity,
      position.currency,
    );
    account.cash = round(account.cash + value - fee, position.currency);
    account.realizedPnl = round(
      account.realizedPnl + value - fee - soldCost,
      position.currency,
    );
    if (held && position.quantity < heldQuantity) {
      // Fractional shares leave float noise; whole shares are unchanged.
      held.quantity = Number((heldQuantity - position.quantity).toFixed(6));
      held.costBasis = round(heldCost - soldCost, position.currency);
    } else
      state.positions = state.positions.filter(
        (item) => item.id !== position.id,
      );
  }
  account.fees = round(account.fees + fee, position.currency);
  state.orderCount += 1;
  state.orders.unshift({
    id: `${state.id ?? 'paper'}-order-${state.orderCount}`,
    eventId,
    symbol: position.symbol,
    name: position.name,
    currency: position.currency,
    side,
    quantity: position.quantity,
    price,
    fee,
    reason,
    cost,
    filledAt: iso(now),
    synthetic: quote.synthetic === true,
    quote: { ...quote },
    config: { ...state.config },
    strategyVersion: state.strategyVersion ?? 'rules-v1',
    evidence: position.evidence ?? null,
  });
  // A fill's fees/slippage can cross the daily stop before the next order.
  riskCheck(state, now);
  return true;
}

export function riskCheck(state, now) {
  for (const account of Object.values(state.accounts)) {
    if (account.day !== day(now, account.currency)) {
      account.day = day(now, account.currency);
      account.dayStartEquity = equity(state, account.currency);
      account.blocked = false;
    }
    if (
      !account.blocked &&
      equity(state, account.currency) <=
        account.dayStartEquity * (1 - state.config.dailyLossPct / 100)
    ) {
      account.blocked = true;
      addJournal(
        state,
        `${account.currency} 일일 손실 한도 도달: 신규 매수를 중단하고 기존 보유분 청산 규칙은 유지합니다.`,
        now,
      );
    }
  }
}

export function advanceState(previous, now = Date.now(), suppliedFrame) {
  const state = structuredClone(previous);
  if (state.mode !== 'simulation')
    throw new Error('가상 시나리오만 지원합니다.');
  if (state.lastTickAt && now <= Date.parse(state.lastTickAt))
    throw new Error('이전 처리 시각보다 늦은 시각이 필요합니다.');
  state.tick += 1;
  // Start-of-day baselines use the last known marks, before the new price movement.
  riskCheck(state, now);
  const frame = suppliedFrame ?? scenarioFrame(state.tick, now);
  state.quotes = {};
  for (const quote of frame.quotes) {
    if (validQuote(quote, now) && state.accounts[quote.currency])
      state.quotes[quote.symbol] = quote;
  }
  for (const position of state.positions) {
    const quote = state.quotes[position.symbol];
    if (quote?.currency === position.currency) position.lastPrice = quote.price;
  }
  // Apply the daily stop before exits and before any new entry consumes capital.
  riskCheck(state, now);
  for (const position of [...state.positions]) {
    const quote = state.quotes[position.symbol];
    if (!validQuote(quote, now) || quote.currency !== position.currency)
      continue;
    const move = (quote.price / position.entryPrice - 1) * 100;
    const reason =
      move <= -state.config.stopLossPct
        ? '손절 기준 도달'
        : move >= state.config.takeProfitPct
          ? '이익 실현 기준 도달'
          : state.tick - position.openingTick >= state.config.maxHoldingTicks
            ? '최대 보유 단계 도달'
            : null;
    if (reason)
      execute(
        state,
        position,
        'sell',
        quote,
        `exit-${position.id}-${state.tick}`,
        reason,
        now,
      );
  }

  const pending = state.pending;
  state.pending = [];
  for (const event of pending) {
    const quote = state.quotes[event.symbol];
    let reason = null;
    if (event.synthetic !== true)
      reason =
        '실제 뉴스는 이 시뮬레이션 엔진의 주문 입력으로 사용할 수 없습니다.';
    else if (
      !Number.isFinite(Date.parse(event.firstSeenAt)) ||
      now - Date.parse(event.firstSeenAt) > 60_000 ||
      Date.parse(event.firstSeenAt) > now
    )
      reason = '이벤트 수신 시각이 유효하지 않거나 오래됐습니다.';
    else if (!event.confirmed) reason = '확정되지 않은 보도: 거래 보류';
    else if (
      !validQuote(quote, now) ||
      quote.currency !== event.currency ||
      Date.parse(quote.at) <= Date.parse(event.decisionAt)
    )
      reason = '분석 이후의 유효한 새 시세가 없습니다.';
    else if (event.pricedIn) reason = '가격 선반영 조건: 추격 매수 보류';
    if (reason) {
      recordEvent(state, event, 'skip', reason, now);
      continue;
    }
    if (event.negative) {
      const position = state.positions.find(
        (item) => item.symbol === event.symbol,
      );
      const filled =
        position &&
        execute(
          state,
          position,
          'sell',
          quote,
          event.id,
          '확정된 전망 하향',
          now,
        );
      recordEvent(
        state,
        event,
        filled ? 'exit' : 'skip',
        filled
          ? '전망 하향에 따라 보유분 청산'
          : position
            ? '체결 가능한 수량 부족: 청산 보류'
            : '보유 종목 없음 · 신규 매수 보류',
        now,
      );
      continue;
    }
    if (!(event.surprisePct >= 5 || event.buybackPct >= 2))
      reason = '예상치 또는 전략 진입 조건이 부족합니다.';
    else if (state.accounts[event.currency].blocked)
      reason = '일일 손실 한도에 따라 신규 매수가 중단됐습니다.';
    else if (state.positions.some((item) => item.symbol === event.symbol))
      reason = '이미 보유 중인 종목: 중복 매수 방지';
    else if (state.positions.length >= state.config.maxPositions)
      reason = '최대 보유 종목 수 도달';
    if (reason) {
      recordEvent(state, event, 'skip', reason, now);
      continue;
    }
    const account = state.accounts[event.currency];
    const budget = Math.min(
      account.cash,
      (equity(state, event.currency) * state.config.allocationPct) / 100,
    );
    const fillPrice = round(
      quote.price * (1 + state.config.slippageBps / 10_000),
      event.currency,
    );
    let quantity = Math.min(
      quote.availableQuantity,
      Math.floor(budget / (fillPrice * (1 + state.config.feeBps / 10_000))),
    );
    while (
      quantity > 0 &&
      round(quantity * fillPrice, event.currency) +
        round(
          (quantity * fillPrice * state.config.feeBps) / 10_000,
          event.currency,
        ) >
        budget
    )
      quantity -= 1;
    const filled =
      quantity > 0 &&
      execute(
        state,
        {
          id: `position-${event.id}`,
          symbol: event.symbol,
          name: event.name,
          currency: event.currency,
          quantity,
        },
        'buy',
        quote,
        event.id,
        event.surprisePct >= 5
          ? '사전 예상 대비 실적 5% 이상 개선'
          : '확정 자사주 매입 비율 2% 이상',
        now,
      );
    recordEvent(
      state,
      event,
      filled ? 'buy' : 'skip',
      filled
        ? `${quantity}주 모의 매수 · 수수료와 불리한 체결가격 반영`
        : '최소 주문 수량에 필요한 현금 또는 유동성 부족',
      now,
    );
  }
  for (const event of frame.events) {
    if (state.seen.includes(event.id)) continue;
    state.seen.push(event.id);
    state.pending.push({ ...event, decisionAt: iso(now) });
    recordEvent(
      state,
      event,
      'skip',
      '이벤트 확인 완료 · 다음 단계의 새 시세를 기다립니다.',
      now,
      'received',
    );
  }
  riskCheck(state, now);
  state.lastTickAt = state.updatedAt = iso(now);
  state.equityHistory.push({
    at: iso(now),
    KRW: equity(state, 'KRW'),
    USD: equity(state, 'USD'),
  });
  state.equityHistory = state.equityHistory.slice(-300);
  state.events = state.events.slice(0, 100);
  state.orders = state.orders.slice(0, 100);
  // Scenario IDs are monotonic; keep recent IDs for replay protection within frames.
  state.seen = state.seen.slice(-2000);
  return state;
}

export function applyCommand(previous, command, now = Date.now()) {
  let state = structuredClone(previous);
  switch (command.action) {
    case 'start':
      state.status = 'running';
      addJournal(
        state,
        '자동 모의매매 시작 · 5초마다 가상 시나리오를 처리합니다.',
        now,
      );
      break;
    case 'pause':
      state.status = 'paused';
      addJournal(state, '시나리오와 모든 모의 주문을 일시정지했습니다.', now);
      break;
    case 'stop':
      state.status = 'stopped';
      state.pending = [];
      addJournal(
        state,
        '자동 실행 중단 · 보유분과 원장은 유지되며 재시작 시 청산 규칙을 다시 적용합니다.',
        now,
      );
      break;
    case 'step':
      if (state.status === 'running')
        throw new Error(
          '자동 실행을 일시정지한 후 한 단계 실행할 수 있습니다.',
        );
      state = advanceState(state, now);
      break;
    case 'configure':
      if (state.status === 'running')
        throw new Error('자동 실행을 일시정지한 후 설정을 변경해 주세요.');
      state.config = validateConfig(command.config);
      addJournal(
        state,
        '운용 설정을 저장했습니다. 다음 처리부터 적용됩니다.',
        now,
      );
      break;
    default:
      throw new Error('지원하지 않는 모의매매 명령입니다.');
  }
  state.updatedAt = iso(now);
  return state;
}
