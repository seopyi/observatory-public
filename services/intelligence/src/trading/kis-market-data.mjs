import { marketFeatures } from './features.mjs';
import { aggregateFiveMinuteBars } from './market-data.mjs';
import { krxPriceLimits } from './price-limits.mjs';
import {
  usSession,
  usSessionDate,
  usTradingMinuteIsValid,
} from './kis-us-session.mjs';
import {
  domesticSession,
  domesticTradingMinuteIsValid,
} from './kis-domestic-session.mjs';

export const KIS_TEST_SYMBOLS = Object.freeze(['005930.KS', '000660.KS']);
export const KIS_US_TEST_SYMBOLS = Object.freeze(['AAPL', 'MSFT', 'NVDA']);
export const KIS_MARKET_PROVIDER = 'KIS Open API paper REST';
const mean = (values) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const iso = (at) => new Date(at).toISOString();
const sessionDay = (at) =>
  new Date(at + 9 * 3_600_000).toISOString().slice(0, 10);

export function parseKisMarketData({
  asset,
  bars,
  quote,
  minutes = [],
  marketStatus,
  receivedAt,
}) {
  const today = sessionDay(receivedAt);
  const daily = bars.filter((bar) => bar.date < today);
  if (daily.length < 65 || !(quote.price > 0))
    throw new Error('KIS 가격과 확정 일봉 65개 이상이 필요합니다.');
  const sessionStart = `${today}T09:00:00+09:00`;
  const sessionEnd = `${today}T15:30:00+09:00`;
  const start = Date.parse(sessionStart);
  const end = Date.parse(sessionEnd);
  const oneMinute = minutes.filter((bar) => {
    const at = Date.parse(bar.at);
    return at >= start && at < end && at + 60_000 <= receivedAt;
  });
  const lastMinute = oneMinute.at(-1);
  const quoteAge = receivedAt - Date.parse(quote.at);
  const last = daily.at(-1);
  const historyStale = receivedAt - Date.parse(last.at) > 10 * 86_400_000;
  const stale =
    historyStale ||
    quoteAge < 0 ||
    quoteAge > 30_000 ||
    (!asset.isIndex &&
      !domesticTradingMinuteIsValid(lastMinute?.at, receivedAt));
  const state =
    !domesticSession(receivedAt).orderAllowed ||
    marketStatus.regularSession === false
      ? 'closed'
      : !marketStatus.verified
        ? 'error'
        : !marketStatus.open
          ? 'closed'
          : stale
            ? 'stale'
            : 'ready';
  const closes = daily.map((bar) => bar.adjustedClose);
  const sma20 = mean(closes.slice(-20));
  const volumeAverage = mean(daily.slice(-21, -1).map((bar) => bar.volume));
  const availableQuantity =
    state === 'ready' && lastMinute ? Math.floor(lastMinute.volume * 0.01) : 0;
  // KIS's session reference price is unadjusted. Do not derive a KRX price
  // band from adjusted history on a split/dividend day.
  const priceLimits =
    !asset.isIndex && quote.referencePrice > 0
      ? krxPriceLimits(quote.referencePrice, quote.price)
      : null;
  return {
    ...asset,
    provider: KIS_MARKET_PROVIDER,
    sourceUrl: 'https://apiportal.koreainvestment.com/',
    synthetic: false,
    price: quote.price,
    at: quote.at,
    timeBasis: 'observed',
    receivedAt: iso(receivedAt),
    state,
    ageSeconds: Math.floor(quoteAge / 1_000),
    // A collection round and account reconciliation share the same 1/s
    // budget. These are signal snapshots; orders still require a new <=10s
    // quote immediately before the POST.
    maxAgeSeconds: asset.isIndex ? 120 : 90,
    sessionDate: today,
    sessionStart: iso(start),
    sessionEnd: iso(end),
    exchangeTimezone: 'Asia/Seoul',
    tradable:
      !asset.isIndex &&
      state === 'ready' &&
      availableQuantity > 0 &&
      Boolean(priceLimits),
    brokerPaperEligible:
      !asset.isIndex &&
      state === 'ready' &&
      availableQuantity > 0 &&
      Boolean(priceLimits),
    priceLimits,
    availableQuantity,
    priceKind: 'observed-last-trade',
    executionPhase: domesticSession(receivedAt).phase,
    delayNote: 'KIS 모의투자 REST 수신 시각 · 확정 분봉 시각 별도 확인',
    splits: [],
    indicators: {
      sma20,
      sma60: mean(closes.slice(-60)),
      priorSma20: mean(closes.slice(-25, -5)),
      volumeRatio: volumeAverage > 0 ? last.volume / volumeAverage : 0,
      lastClose: last.close,
      lastVolume: last.volume,
      volumeAverage,
      asOf: last.date,
      priceAboveSmaPct: (quote.price / sma20 - 1) * 100,
      historyCount: daily.length,
      adjustedHistory: !asset.isIndex,
    },
    features: marketFeatures(daily, quote.price),
    bars: daily.slice(-65),
    intraday: {
      provider: KIS_MARKET_PROVIDER,
      receivedAt: iso(receivedAt),
      delayNote: 'KIS 확정 분봉 · 누락 구간을 채우지 않음',
      oneMinute: oneMinute.slice(-420),
      fiveMinute: aggregateFiveMinuteBars(oneMinute, sessionStart).slice(-84),
    },
    detail:
      state === 'closed'
        ? 'KIS 개장일·주문 안전 시간 밖 · 신규 주문 보류'
        : state === 'error'
          ? 'KIS 개장일 확인 실패 · 신규 주문 보류'
          : state === 'stale'
            ? 'KIS 시세·확정 분봉·일봉 확인 지연 · 신규 주문 보류'
            : !asset.isIndex && !priceLimits
              ? 'KIS 기준가격 확인 실패 · 신규 주문 보류'
              : 'KIS 시세 수집 정상',
  };
}

export function createKisMarketProvider({
  adapter,
  symbols = KIS_TEST_SYMBOLS,
  now = Date.now,
}) {
  const dailyCache = new Map();
  const minuteCache = new Map();
  const minuteReceipts = new Map();
  const closedCache = new Map();
  const stats = { checkedAt: null, successfulSymbols: [], failures: [] };
  const tradingSymbols = [...new Set([...symbols, ...KIS_US_TEST_SYMBOLS])];
  const supports = (asset) =>
    (asset.currency === 'USD' &&
      (KIS_US_TEST_SYMBOLS.includes(asset.symbol) || asset.symbol === 'SPY')) ||
    (asset.currency === 'KRW' &&
      (symbols.includes(asset.symbol) ||
        (asset.brokerPositionCandidate === true &&
          /^\d{6}\.(KS|KQ)$/.test(asset.symbol)) ||
        ['^KS11', '^KQ11'].includes(asset.symbol)));
  return Object.freeze({
    symbols: tradingSymbols,
    supports,
    status: () => ({
      ...stats,
      symbols: [...tradingSymbols],
      provider: KIS_MARKET_PROVIDER,
      dailyCacheSize: dailyCache.size,
    }),
    async collect(asset, { signal, round } = {}) {
      if (!supports(asset))
        throw new Error('KIS 모의테스트 대상 밖의 종목입니다.');
      const us = asset.currency === 'USD';
      const input = {
        ...asset,
        market: us ? 'US' : 'KR',
        exchange: us
          ? asset.symbol === 'SPY'
            ? 'AMEX'
            : 'NASD'
          : asset.exchange,
        signal,
      };
      try {
        const started = now();
        const today = us ? usSessionDate(started) : sessionDay(started);
        const sessionOpen = us
          ? usSession(started).orderAllowed
          : domesticSession(started).orderAllowed;
        const closed = closedCache.get(asset.symbol);
        if (
          !sessionOpen &&
          closed?.day === today &&
          started >= closed.at &&
          started - closed.at < 300_000
        ) {
          // Keep the original quote and minute timestamps. Only a previously
          // validated closed frame can be reused, never a live order input.
          return {
            ...closed.result,
            entryUniverseAllowed: asset.entryUniverseAllowed,
            selectionReason: asset.selectionReason,
            brokerPositionCandidate: asset.brokerPositionCandidate,
          };
        }
        const cached = dailyCache.get(asset.symbol);
        const bars =
          cached?.day === today
            ? cached.bars
            : await (us
                ? adapter.getUsDailyBars(input)
                : asset.isIndex
                  ? adapter.getDomesticIndexDailyBars(input)
                  : adapter.getDomesticDailyBars(input));
        signal?.throwIfAborted();
        if (cached?.day !== today)
          dailyCache.set(asset.symbol, { day: today, bars });
        const readStatus = () =>
          adapter.getMarketStatus({
            ...input,
            symbol: us ? asset.symbol : '005930.KS',
            ...(us ? { includeMinuteBars: true } : {}),
          });
        const marketStatus = await (!us && round
          ? (round.domesticStatus ??= readStatus())
          : readStatus());
        signal?.throwIfAborted();
        const outsideHours =
          marketStatus.regularSession === false &&
          (us
            ? !usSession(now()).orderAllowed
            : !domesticSession(now()).orderAllowed);
        let minutes = [];
        if (us || !asset.isIndex) {
          // Outside the order window, retain the original minute receipt.
          // Neither closed market needs to spend the shared quota on new bars.
          const recent = outsideHours
            ? []
            : await (us
                ? (marketStatus.minuteBars ?? adapter.getUsMinuteBars(input))
                : adapter.getDomesticMinuteBars(input));
          signal?.throwIfAborted();
          if (!outsideHours)
            minuteReceipts.set(asset.symbol, { day: today, at: iso(now()) });
          const merged = new Map();
          for (const bar of [
            ...(minuteCache.get(asset.symbol) ?? []),
            ...recent,
          ])
            if (
              (us
                ? usSessionDate(Date.parse(bar.at))
                : sessionDay(Date.parse(bar.at))) === today
            )
              merged.set(bar.at, bar);
          minutes = [...merged.values()]
            .sort((a, b) => a.at.localeCompare(b.at))
            .slice(-420);
          minuteCache.set(asset.symbol, minutes);
        }
        signal?.throwIfAborted();
        // Fetch the executable mark last, after slower queued historical reads.
        const quote = await (!us && asset.isIndex
          ? adapter.getDomesticIndexQuote(input)
          : adapter.getQuote(input));
        signal?.throwIfAborted();
        const result = (us ? parseKisUsMarketData : parseKisMarketData)({
          asset,
          bars,
          quote,
          minutes,
          marketStatus,
          receivedAt: now(),
        });
        if (outsideHours) {
          const receipt = minuteReceipts.get(asset.symbol);
          result.intraday.receivedAt =
            receipt?.day === today ? receipt.at : null;
          result.intraday.collectionPolicy = 'closed-session-cached-bars';
        }
        if (result.state === 'closed' && outsideHours)
          closedCache.set(asset.symbol, { day: today, at: now(), result });
        stats.checkedAt = iso(now());
        stats.successfulSymbols = [
          ...new Set([...stats.successfulSymbols, asset.symbol]),
        ];
        stats.failures = stats.failures.filter(
          (item) => item.symbol !== asset.symbol,
        );
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        stats.checkedAt = iso(now());
        stats.successfulSymbols = stats.successfulSymbols.filter(
          (symbol) => symbol !== asset.symbol,
        );
        stats.failures = [
          ...stats.failures.filter((item) => item.symbol !== asset.symbol),
          {
            symbol: asset.symbol,
            code: error?.code ?? 'KIS_MARKET_DATA_FAILED',
            at: stats.checkedAt,
          },
        ];
        throw error;
      }
    },
  });
}

export function parseKisUsMarketData({
  asset,
  bars,
  quote,
  minutes = [],
  marketStatus,
  receivedAt,
}) {
  const session = usSession(receivedAt);
  const daily = bars.filter((bar) => bar.date < session.date);
  if (daily.length < 65 || !(quote.price > 0))
    throw new Error('KIS 미국 확정 일봉·현재가가 필요합니다.');
  const oneMinute = minutes.filter(
    (bar) =>
      Date.parse(bar.at) >= session.start &&
      Date.parse(bar.at) < session.end &&
      Date.parse(bar.at) + 60_000 <= receivedAt,
  );
  const lastMinute = oneMinute.at(-1);
  const quoteAge = receivedAt - Date.parse(quote.at);
  const stale =
    quoteAge < 0 ||
    quoteAge > 30_000 ||
    receivedAt - Date.parse(daily.at(-1).at) > 10 * 86_400_000 ||
    !usTradingMinuteIsValid(lastMinute?.at, receivedAt);
  const state = !session.orderAllowed
    ? 'closed'
    : !marketStatus.verified
      ? 'error'
      : !marketStatus.open
        ? 'closed'
        : stale
          ? 'stale'
          : 'ready';
  const closes = daily.map((bar) => bar.adjustedClose);
  const sma20 = mean(closes.slice(-20));
  const volumeAverage = mean(daily.slice(-21, -1).map((bar) => bar.volume));
  const last = daily.at(-1);
  const availableQuantity =
    state === 'ready' && lastMinute ? Math.floor(lastMinute.volume * 0.01) : 0;
  return {
    ...asset,
    benchmark: asset.isIndex ? asset.benchmark : 'SPY',
    benchmarkProxy: asset.isIndex ? 'S&P 500 추종 SPY ETF' : undefined,
    exchange: asset.symbol === 'SPY' ? 'AMEX' : 'NASD',
    provider: KIS_MARKET_PROVIDER,
    sourceUrl: 'https://apiportal.koreainvestment.com/',
    synthetic: false,
    price: quote.price,
    at: quote.at,
    timeBasis: 'observed',
    receivedAt: iso(receivedAt),
    state,
    ageSeconds: Math.floor(quoteAge / 1000),
    maxAgeSeconds: 120,
    sessionDate: session.date,
    sessionStart: iso(session.start),
    sessionEnd: iso(session.end),
    exchangeTimezone: 'America/New_York',
    tradable: !asset.isIndex && state === 'ready' && availableQuantity > 0,
    brokerPaperEligible:
      !asset.isIndex && state === 'ready' && availableQuantity > 0,
    priceLimits: null,
    availableQuantity,
    priceKind: 'observed-last-trade',
    delayNote: 'KIS 미국 REST · 현지 확정 분봉 지연 시 주문 보류',
    splits: [],
    indicators: {
      sma20,
      sma60: mean(closes.slice(-60)),
      priorSma20: mean(closes.slice(-25, -5)),
      volumeRatio: volumeAverage > 0 ? last.volume / volumeAverage : 0,
      lastClose: last.close,
      lastVolume: last.volume,
      volumeAverage,
      asOf: last.date,
      priceAboveSmaPct: (quote.price / sma20 - 1) * 100,
      historyCount: daily.length,
      adjustedHistory: true,
    },
    features: marketFeatures(daily, quote.price),
    bars: daily.slice(-65),
    intraday: {
      provider: KIS_MARKET_PROVIDER,
      receivedAt: iso(receivedAt),
      oneMinute: oneMinute.slice(-420),
      fiveMinute: aggregateFiveMinuteBars(oneMinute, iso(session.start)).slice(
        -84,
      ),
    },
    detail:
      state === 'closed'
        ? '미국 정규장 대기 · 개장 시 자동 재평가'
        : state === 'ready'
          ? 'KIS 미국 시세 수집 정상'
          : '미국 오늘 체결·시세 확인 중 · 주문 보류',
  };
}
