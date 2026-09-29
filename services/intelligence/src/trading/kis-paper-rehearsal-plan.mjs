const quantity = (value) => Number(value?.quantity ?? 0);

const seoulClock = (at) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone: 'Asia/Seoul',
      weekday: 'short',
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(at))
      .map((item) => [item.type, item.value]),
  );

export function assertOneShareRehearsalWindow(at = Date.now()) {
  const clock = seoulClock(at);
  if (['Sat', 'Sun'].includes(clock.weekday))
    throw new Error('주말에는 1주 리허설 주문을 제출하지 않습니다.');
  const minute = Number(clock.hour) * 60 + Number(clock.minute);
  if (minute < 9 * 60 + 5 || minute > 15 * 60 + 20)
    throw new Error('1주 리허설은 정규장 09:05~15:20(KST)에만 실행합니다.');
}

export function assertFreshDomesticTradingMinute(minuteAt, now = Date.now()) {
  const ageMs = now - Date.parse(minuteAt);
  if (!Number.isFinite(ageMs) || ageMs < -30_000 || ageMs > 180_000)
    throw new Error(
      '오늘 정규장의 최근 3분 이내 KIS 분봉이 없어 주문을 제출하지 않습니다.',
    );
}

export function planOneSharePaperRehearsal(
  { positions = [], openOrders = [], reconciliation = null, orders = [] },
  {
    accountId = 'paper-krw',
    strategyId = 'broker-paper-rehearsal',
    orderSymbol = '005930.KS',
    positionSymbol = '005930',
  } = {},
) {
  const existingBuy = orders.find(
    (item) =>
      item.strategyId === strategyId &&
      item.accountId === accountId &&
      item.symbol === orderSymbol &&
      item.side === 'buy' &&
      Number(item.filledQuantity) === 1 &&
      Boolean(item.sourceTradeId),
  );
  const recovering =
    openOrders.length === 0 &&
    positions.length === 1 &&
    positions[0].symbol === positionSymbol &&
    quantity(positions[0]) === 1 &&
    Boolean(existingBuy);
  const completed =
    openOrders.length === 0 && positions.length === 0 && Boolean(existingBuy);
  const fresh =
    openOrders.length === 0 && positions.length === 0 && !existingBuy;

  if (
    reconciliation?.status !== 'matched' ||
    (!recovering && !completed && !fresh)
  )
    throw new Error(
      '빈 계좌 또는 정확히 식별된 1주 리허설 보유분이 아니어서 중단합니다.',
    );

  return {
    mode: recovering ? 'recover_exit' : completed ? 'completed' : 'start',
    existingBuy: existingBuy ?? null,
    sourceTradeId: existingBuy?.sourceTradeId ?? null,
  };
}
