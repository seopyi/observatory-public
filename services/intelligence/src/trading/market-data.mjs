// Public informational quotes for local forward paper research. Not an exchange
// order feed: timestamp/delay/absence are retained and never replaced with demos.
import { marketFeatures } from './features.mjs';
import { krxPriceLimits, priceLimitState } from './price-limits.mjs';
import { withDeadline } from '../lib/deadline.mjs';
import { domesticSession } from './kis-domestic-session.mjs';
import { usSession } from './kis-us-session.mjs';
export const WATCHLIST = Object.freeze(
  [
    {
      symbol: '005930.KS',
      name: '삼성전자',
      currency: 'KRW',
      exchange: 'KSC',
      market: '한국',
      stockCode: '005930',
    },
    {
      symbol: '000660.KS',
      name: 'SK하이닉스',
      currency: 'KRW',
      exchange: 'KSC',
      market: '한국',
      stockCode: '000660',
    },
    {
      symbol: '035420.KS',
      name: 'NAVER',
      currency: 'KRW',
      exchange: 'KSC',
      market: '한국',
      stockCode: '035420',
    },
    {
      symbol: '005380.KS',
      name: '현대차',
      currency: 'KRW',
      exchange: 'KSC',
      market: '한국',
      stockCode: '005380',
    },
    {
      symbol: 'AAPL',
      name: 'Apple',
      currency: 'USD',
      exchange: 'NMS',
      market: '미국',
    },
    {
      symbol: 'MSFT',
      name: 'Microsoft',
      currency: 'USD',
      exchange: 'NMS',
      market: '미국',
    },
    {
      symbol: 'NVDA',
      name: 'NVIDIA',
      currency: 'USD',
      exchange: 'NMS',
      market: '미국',
    },
    {
      symbol: 'AMZN',
      name: 'Amazon',
      currency: 'USD',
      exchange: 'NMS',
      market: '미국',
    },
  ].map((asset) => ({
    ...asset,
    benchmark: asset.currency === 'KRW' ? '^KS11' : '^GSPC',
    sector: ['005380.KS', 'AMZN'].includes(asset.symbol)
      ? '경기소비재'
      : ['035420.KS'].includes(asset.symbol)
        ? '커뮤니케이션'
        : '정보기술',
  })),
);

export const BENCHMARKS = [
  {
    symbol: 'SPY',
    name: 'S&P 500 추종 SPY · 한투 전략 기준',
    currency: 'USD',
    exchange: 'AMEX',
    market: '미국',
    isIndex: true,
  },
  {
    symbol: '^KS11',
    name: 'KOSPI',
    currency: 'KRW',
    exchange: 'KSC',
    market: '한국',
    isIndex: true,
  },
  {
    symbol: '^KQ11',
    name: 'KOSDAQ',
    currency: 'KRW',
    exchange: 'KOE',
    market: '한국',
    isIndex: true,
  },
  {
    symbol: '^GSPC',
    name: 'S&P 500',
    currency: 'USD',
    exchange: 'SNP',
    market: '미국',
    isIndex: true,
  },
  {
    symbol: '^IXIC',
    name: 'NASDAQ',
    currency: 'USD',
    exchange: 'NIM',
    market: '미국',
    isIndex: true,
  },
];

const mean = (values) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const iso = (epoch) => new Date(epoch * 1000).toISOString();
const dateAt = (at, timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));
const positive = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

function resultOf(payload, asset) {
  const result = payload?.chart?.result?.[0];
  if (
    payload?.chart?.error ||
    !result?.meta ||
    result.meta.symbol !== asset.symbol ||
    result.meta.currency !== asset.currency ||
    !(asset.exchangeCodes ?? [asset.exchange]).includes(
      result.meta.exchangeName,
    )
  )
    throw new Error('종목·거래소·통화가 일치하는 시세를 받지 못했습니다.');
  return result;
}

/**
 * Completed daily bars only, ascending and unique by session date. The live
 * engine and the history backfill both go through here so a backtest reads the
 * exact bars the engine traded on: today's forming bar is dropped, duplicate
 * session dates collapse, and a row missing price or volume is not a bar.
 */
export function parseDailyBars(
  history,
  { timezone, today, requireVolume = true },
) {
  const rows = history?.indicators?.quote?.[0];
  const adjusted = history?.indicators?.adjclose?.[0]?.adjclose;
  const seenDates = new Set();
  return (history?.timestamp ?? [])
    .map((timestamp, index) => ({
      date: dateAt(timestamp * 1000, timezone),
      at: iso(timestamp),
      close: rows?.close?.[index],
      high: rows?.high?.[index],
      low: rows?.low?.[index],
      open: rows?.open?.[index],
      adjustedClose: adjusted?.[index],
      volume: rows?.volume?.[index],
    }))
    .filter((bar) => {
      if (
        bar.date >= today ||
        seenDates.has(bar.date) ||
        !positive(bar.close) ||
        !positive(bar.adjustedClose) ||
        (requireVolume && !positive(bar.volume))
      )
        return false;
      seenDates.add(bar.date);
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Completed regular-session one-minute bars. Missing minutes stay missing. */
export function parseIntradayBars(history, regular, receivedAt) {
  const rows = history?.indicators?.quote?.[0];
  const seen = new Set();
  return (history?.timestamp ?? [])
    .map((timestamp, index) => ({
      at: timestamp * 1000,
      open: rows?.open?.[index],
      high: rows?.high?.[index],
      low: rows?.low?.[index],
      close: rows?.close?.[index],
      volume: rows?.volume?.[index],
    }))
    .filter((bar) => {
      if (
        bar.at < regular.start * 1000 ||
        bar.at >= regular.end * 1000 ||
        bar.at + 60_000 > receivedAt ||
        seen.has(bar.at) ||
        ![bar.open, bar.high, bar.low, bar.close].every(positive) ||
        !Number.isFinite(bar.volume) ||
        bar.volume < 0 ||
        bar.high < Math.max(bar.open, bar.close, bar.low) ||
        bar.low > Math.min(bar.open, bar.close, bar.high)
      )
        return false;
      seen.add(bar.at);
      return true;
    })
    .sort((a, b) => a.at - b.at)
    .map((bar) => ({ ...bar, at: new Date(bar.at).toISOString() }));
}

/** Aggregate only five consecutive one-minute bars; never fill a missing minute. */
export function aggregateFiveMinuteBars(oneMinute, sessionStart) {
  const start = Date.parse(sessionStart);
  if (!Number.isFinite(start)) return [];
  const groups = new Map();
  for (const bar of oneMinute) {
    const at = Date.parse(bar.at);
    if (!Number.isFinite(at) || at < start) continue;
    const bucket = start + Math.floor((at - start) / 300_000) * 300_000;
    const group = groups.get(bucket) ?? [];
    group.push(bar);
    groups.set(bucket, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, bars]) => {
      if (bars.length !== 5) return false;
      const times = bars.map((bar) => Date.parse(bar.at)).sort((a, b) => a - b);
      return times.every((time, index) => time === times[0] + index * 60_000);
    })
    .map(([bucket, bars]) => ({
      at: new Date(bucket).toISOString(),
      open: bars[0].open,
      high: Math.max(...bars.map((bar) => bar.high)),
      low: Math.min(...bars.map((bar) => bar.low)),
      close: bars.at(-1).close,
      volume: bars.reduce((sum, bar) => sum + bar.volume, 0),
    }));
}

export function parseMarketData(
  dailyPayload,
  quotePayload,
  asset,
  receivedAt = Date.now(),
) {
  const history = resultOf(dailyPayload, asset);
  const current = resultOf(quotePayload, asset);
  const meta = current.meta;
  const regular = meta.currentTradingPeriod?.regular;
  if (
    !positive(meta.regularMarketPrice) ||
    !positive(meta.regularMarketTime) ||
    !positive(regular?.start) ||
    !positive(regular?.end) ||
    regular.end <= regular.start ||
    !meta.exchangeTimezoneName
  )
    throw new Error('시세의 가격·기준 시각·거래시간이 불완전합니다.');
  const today = dateAt(receivedAt, meta.exchangeTimezoneName);
  const bars = parseDailyBars(history, {
    timezone: meta.exchangeTimezoneName,
    today,
    requireVolume: !asset.isIndex,
  });
  if (bars.length < 65)
    throw new Error('확정된 일별 가격·거래량 65개 이상이 필요합니다.');
  const last = bars.at(-1);
  const closes = bars.map((bar) => bar.adjustedClose);
  const sma20 = mean(closes.slice(-20));
  const sma60 = mean(closes.slice(-60));
  const priorSma20 = mean(closes.slice(-25, -5));
  const volumeAverage = mean(bars.slice(-21, -1).map((bar) => bar.volume));
  const marketAt = meta.regularMarketTime * 1000;
  const ageSeconds = Math.floor((receivedAt - marketAt) / 1000);
  const openNow =
    receivedAt >= regular.start * 1000 && receivedAt < regular.end * 1000;
  const maxAgeSeconds = asset.currency === 'KRW' ? 1800 : 180;
  const stale = ageSeconds > maxAgeSeconds || ageSeconds < 0;
  const historyStale = receivedAt - Date.parse(last.at) > 10 * 86_400_000;
  const sessionDate = dateAt(regular.start * 1000, meta.exchangeTimezoneName);
  const state = !openNow ? 'closed' : stale || historyStale ? 'stale' : 'ready';
  const lastMinute = (current.timestamp ?? [])
    .map((timestamp, index) => ({
      at: timestamp * 1000,
      volume: current.indicators?.quote?.[0]?.volume?.[index],
    }))
    .filter(
      (bar) =>
        bar.at + 60_000 <= receivedAt &&
        bar.at >= regular.start * 1000 &&
        bar.at <= marketAt &&
        positive(bar.volume),
    )
    .at(-1);
  const oneMinute = parseIntradayBars(current, regular, receivedAt);
  const fiveMinute = aggregateFiveMinuteBars(oneMinute, iso(regular.start));
  // A small fraction of observed one-minute volume, not a claim about displayed depth.
  const availableQuantity =
    lastMinute && receivedAt - lastMinute.at <= (maxAgeSeconds + 120) * 1000
      ? Math.floor(lastMinute.volume * 0.01)
      : 0;
  // The reference is the last completed session's raw close, the same price
  // KRX sets the band from. Adjusted closes would shift it on dividend dates.
  const priceLimits =
    asset.currency === 'KRW' && last.date < sessionDate
      ? krxPriceLimits(last.close, meta.regularMarketPrice)
      : null;
  // At a locked upper limit sellers are scarce, so traded volume is thin while
  // the bid queue is deep: a sell there still fills. Buys stay blocked by the
  // engine, so thin volume cannot become fabricated entry depth.
  const limitLocked =
    priceLimitState({ price: meta.regularMarketPrice, priceLimits }) ===
    'upper';
  const splits = Object.values(history.events?.splits ?? {})
    .map((split) => ({
      at: iso(split.date),
      ratio: split.splitRatio,
    }))
    .filter((split) => Number.isFinite(Date.parse(split.at)));
  return {
    ...asset,
    provider: 'Yahoo Finance',
    sourceUrl: `https://finance.yahoo.com/quote/${encodeURIComponent(asset.symbol)}/`,
    synthetic: false,
    price: meta.regularMarketPrice,
    at: iso(meta.regularMarketTime),
    receivedAt: new Date(receivedAt).toISOString(),
    state,
    ageSeconds,
    maxAgeSeconds,
    sessionDate,
    sessionStart: iso(regular.start),
    sessionEnd: iso(regular.end),
    tradable: state === 'ready' && (availableQuantity > 0 || limitLocked),
    priceLimits,
    availableQuantity,
    priceKind: 'observed-last-trade',
    exchangeTimezone: meta.exchangeTimezoneName,
    delayNote: '공개 참고 시세 · 지연 가능 · 실제 호가 아님',
    splits,
    indicators: {
      sma20,
      sma60,
      priorSma20,
      volumeRatio: volumeAverage > 0 ? last.volume / volumeAverage : 0,
      lastClose: last.close,
      lastVolume: last.volume,
      volumeAverage,
      asOf: last.date,
      priceAboveSmaPct: (meta.regularMarketPrice / sma20 - 1) * 100,
      historyCount: bars.length,
      adjustedHistory: true,
    },
    features: marketFeatures(bars, meta.regularMarketPrice),
    bars: bars.slice(-65),
    intraday: {
      provider: 'Yahoo Finance',
      receivedAt: new Date(receivedAt).toISOString(),
      delayNote: '공개 참고 분봉 · 지연·누락 가능 · 주문용 시세 아님',
      oneMinute: oneMinute.slice(-420),
      fiveMinute: fiveMinute.slice(-84),
    },
    detail:
      state === 'closed'
        ? '정규장 종료 · 다음 개장 후 새 시세 대기'
        : state === 'stale'
          ? '오래된 시세 또는 이력 · 신규 주문 보류'
          : limitLocked
            ? '상한가 · 매수 보류, 보유분 매도만 체결'
            : !availableQuantity
              ? '최근 분당 거래량이 없어 체결 보류'
              : '시세 수신 정상',
  };
}

export function createMarketProvider({
  fetchImpl = fetch,
  now = Date.now,
  requestTimeoutMs = 12_000,
  providerTimeoutMs = 90_000,
  kisProvider = null,
} = {}) {
  const dailyCache = new Map();
  let blockedUntil = 0;
  async function request(asset, interval, range, signal) {
    if (now() < blockedUntil)
      throw new Error('공급자 요청 제한 · 잠시 후 자동 재시도');
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(asset.symbol)}?interval=${interval}&range=${range}&events=splits&includeAdjustedClose=true`;
    return withDeadline(
      async (requestSignal) => {
        const response = await fetchImpl(url, {
          headers: {
            'User-Agent': 'PersonalWorldObservatory/0.2 (local-paper-research)',
            accept: 'application/json',
          },
          signal: requestSignal,
        });
        requestSignal.throwIfAborted();
        if (response.status === 429) blockedUntil = now() + 15 * 60_000;
        if (!response.ok)
          throw new Error(`시세 공급자 응답 오류 (${response.status})`);
        const payload = await response.json();
        requestSignal.throwIfAborted();
        return payload;
      },
      {
        timeoutMs: requestTimeoutMs,
        signal,
        message: '시세 공급자 응답 시간 초과 · 자동 재시도',
      },
    );
  }
  return async function collect(
    selected = WATCHLIST,
    { signal, onProgress } = {},
  ) {
    const collected = new Map();
    // Bound concurrency and cache slow-changing history to avoid excessive polling.
    const assets = [
      ...new Map(
        [
          ...selected,
          ...WATCHLIST.filter(
            (asset) =>
              kisProvider?.symbols.includes(asset.symbol) &&
              !selected.some((item) => item.symbol === asset.symbol),
          ),
          ...BENCHMARKS,
        ].map((asset) => [asset.symbol, asset]),
      ).values(),
    ];
    const roundAt = now();
    const priority = (asset) => {
      const open =
        asset.currency === 'USD'
          ? usSession(roundAt).orderAllowed
          : domesticSession(roundAt).orderAllowed;
      const reference = asset.isIndex || asset.symbol === 'SPY';
      return (
        (open ? 0 : 4) +
        (reference ? 0 : kisProvider?.symbols.includes(asset.symbol) ? 1 : 2)
      );
    };
    const providerAssets = {
      public: assets.filter((asset) => !kisProvider?.supports(asset)),
      kis: assets
        .filter((asset) => kisProvider?.supports(asset))
        .sort((a, b) => priority(a) - priority(b)),
    };
    const progress = {
      public: { completed: 0, usable: 0, total: providerAssets.public.length },
      kis: { completed: 0, usable: 0, total: providerAssets.kis.length },
    };
    const kisRound = {};
    const missing = (asset, provider, detail) => ({
      symbol: asset.symbol,
      name: asset.name,
      currency: asset.currency,
      market: asset.market,
      exchange: asset.exchange,
      exchangeCodes: asset.exchangeCodes,
      exchangeLabel: asset.exchangeLabel,
      benchmark: asset.benchmark,
      sector: asset.sector,
      stockCode: asset.stockCode,
      isIndex: asset.isIndex,
      entryUniverseAllowed: asset.entryUniverseAllowed,
      selectionReason: asset.selectionReason,
      brokerPositionCandidate: asset.brokerPositionCandidate,
      synthetic: false,
      state: 'error',
      detail,
      tradable: false,
      brokerPaperEligible: false,
      provider:
        provider === 'kis' ? 'KIS Open API paper REST' : 'Yahoo Finance',
    });
    onProgress?.(structuredClone(progress));
    await Promise.all(
      Object.entries(providerAssets).map(async ([provider, selectedAssets]) => {
        if (!selectedAssets.length) return;
        try {
          await withDeadline(
            async (providerSignal) => {
              let next = 0;
              const worker = async () => {
                while (next < selectedAssets.length) {
                  providerSignal.throwIfAborted();
                  const asset = selectedAssets[next++];
                  let result;
                  try {
                    if (provider === 'kis') {
                      result = await kisProvider.collect(asset, {
                        signal: providerSignal,
                        round: kisRound,
                      });
                    } else {
                      let cached = dailyCache.get(asset.symbol);
                      if (!cached || now() - cached.at > 15 * 60_000) {
                        cached = {
                          payload: await request(
                            asset,
                            '1d',
                            '2y',
                            providerSignal,
                          ),
                          at: now(),
                        };
                        providerSignal.throwIfAborted();
                        dailyCache.set(asset.symbol, cached);
                        if (dailyCache.size > 200)
                          dailyCache.delete(dailyCache.keys().next().value);
                      }
                      const quote = await request(
                        asset,
                        '1m',
                        '1d',
                        providerSignal,
                      );
                      result = parseMarketData(
                        cached.payload,
                        quote,
                        asset,
                        now(),
                      );
                    }
                  } catch (error) {
                    providerSignal.throwIfAborted();
                    result = missing(
                      asset,
                      provider,
                      String(error.message).slice(0, 180),
                    );
                  }
                  providerSignal.throwIfAborted();
                  collected.set(asset.symbol, result);
                  progress[provider].completed++;
                  if (
                    ['ready', 'closed'].includes(result.state) &&
                    result.price > 0
                  )
                    progress[provider].usable++;
                  onProgress?.(structuredClone(progress));
                }
              };
              await Promise.all([worker(), worker()]);
            },
            {
              timeoutMs: providerTimeoutMs,
              signal,
              message: 'market_provider_timeout',
            },
          );
        } catch (error) {
          signal?.throwIfAborted();
          if (
            error?.name !== 'TimeoutError' ||
            error.message !== 'market_provider_timeout'
          )
            throw error;
          progress[provider].timedOut = true;
          for (const asset of selectedAssets)
            if (!collected.has(asset.symbol))
              collected.set(
                asset.symbol,
                missing(asset, provider, '공급자 수집 시간 초과 · 주문 불가'),
              );
          onProgress?.(structuredClone(progress));
        }
      }),
    );
    signal?.throwIfAborted();
    const ordered = assets.map((asset) => collected.get(asset.symbol));
    return {
      collectedAt: new Date(now()).toISOString(),
      provider: kisProvider
        ? 'KIS 국내·미국 모의 시세 · Yahoo Finance 연구 시세'
        : 'Yahoo Finance',
      collectionCoverage: structuredClone(progress),
      instruments: ordered.filter((asset) => !asset.isIndex),
      benchmarks: ordered.filter((asset) => asset.isIndex),
    };
  };
}
