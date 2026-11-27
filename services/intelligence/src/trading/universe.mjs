export const UNIVERSE_REFRESH_MS = 15 * 60_000;
export const CANDIDATES_PER_MARKET = 20;
export const UNIVERSE_SOURCES = {
  kr: 'https://m.stock.naver.com/marketindex/home/major',
  kind: 'https://kind.krx.co.kr/corpgeneral/corpList.do?method=download&searchType=13',
  us: 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=0&download=true',
  nasdaq: 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt',
  other: 'https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt',
};
const numeric = (value) => {
  if (value == null || value === '' || /N\/A|^--$/.test(String(value)))
    return null;
  const n = Number(String(value).replace(/[$,%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const plain = (s) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();

export function parseKind(html) {
  const result = new Map();
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(
      (m) => plain(m[1]),
    );
    if (cells.length >= 6 && /^[A-Z0-9]{6}$/.test(cells[2]))
      result.set(cells[2], {
        name: cells[0],
        market: cells[1],
        industry: cells[3],
        listedAt: cells[5],
      });
  }
  if (!result.size) throw new Error('KRX 상장법인 목록을 해석하지 못했습니다.');
  return result;
}

export function parseDirectory(text, nasdaq = false) {
  const lines = text.trim().split(/\r?\n/),
    headers = lines.shift().split('|');
  if (!headers.includes('Test Issue') || !headers.includes('ETF'))
    throw new Error('상장 목록 형식 불일치');
  return lines
    .filter((line) => line && !line.startsWith('File Creation Time:'))
    .map((line) => {
      const row = Object.fromEntries(
        headers.map((h, i) => [h, line.split('|')[i]]),
      );
      const rawSymbol = nasdaq ? row.Symbol : row['ACT Symbol'];
      const exchange = nasdaq
        ? 'NASDAQ'
        : ({
            N: 'NYSE',
            A: 'NYSE American',
            P: 'NYSE Arca',
            Z: 'Cboe',
            V: 'IEX',
          }[row.Exchange] ?? row.Exchange);
      const name = row['Security Name'];
      const reason =
        row['Test Issue'] !== 'N'
          ? '테스트 종목'
          : row.ETF !== 'N'
            ? 'ETF 제외'
            : !['NASDAQ', 'NYSE', 'NYSE American'].includes(exchange)
              ? '현재 지원 거래소 밖'
              : /warrant|\bunits?\b|\brights?\b|preferred|notes due|debenture|when.issued|acquisition corp/i.test(
                    name,
                  )
                ? '워런트·우선주·유닛·스팩 등 제외'
                : !/^[A-Z][A-Z0-9]*(?:\.[A-Z])?$/.test(rawSymbol ?? '')
                  ? '종목 코드 매핑 확인 필요'
                  : nasdaq && row['Financial Status'] !== 'N'
                    ? '상장 재무 상태 확인 필요'
                    : null;
      return {
        rawSymbol,
        symbol: rawSymbol?.replace('.', '-'),
        name,
        exchangeLabel: exchange,
        exchangeCodes: nasdaq
          ? ['NMS', 'NGM', 'NCM']
          : row.Exchange === 'A'
            ? ['ASE']
            : ['NYQ'],
        currency: 'USD',
        market: '미국',
        benchmark: '^GSPC',
        excludedReason: reason,
      };
    });
}

export function normalizeKorean(stocks, market, companies, now) {
  return stocks.map((row) => {
    const company = companies.get(row.itemCode),
      kosdaq = market === 'KOSDAQ';
    const suspended =
      row.tradeStopType?.name !== 'TRADING' ||
      row.tradableStatus !== 'tradable';
    const excludedReason = !company
      ? '상장법인 보통주 매칭 없음'
      : /스팩|기업인수목적/.test(row.stockName)
        ? '기업인수목적회사 제외'
        : suspended
          ? '거래정지·거래 제한'
          : null;
    return {
      symbol: `${row.itemCode}.${kosdaq ? 'KQ' : 'KS'}`,
      stockCode: row.itemCode,
      name: row.stockName,
      currency: 'KRW',
      market: '한국',
      exchangeLabel: market,
      exchangeCodes: kosdaq ? ['KOE'] : ['KSC'],
      benchmark: kosdaq ? '^KQ11' : '^KS11',
      sector: company?.industry ?? '업종 미확인',
      listedAt: company?.listedAt ?? null,
      price: numeric(row.closePriceRaw ?? row.closePrice),
      volume: numeric(
        row.accumulatedTradingVolumeRaw ?? row.accumulatedTradingVolume,
      ),
      tradingValue:
        numeric(row.accumulatedTradingValueRaw) ??
        (numeric(row.accumulatedTradingValue) ?? 0) * 1e6,
      tradingValueKind: '공급자 누적 거래대금',
      changePct: numeric(row.fluctuationsRatio),
      marketCap:
        numeric(row.marketValueRaw) ?? (numeric(row.marketValue) ?? 0) * 1e8,
      marketAt: row.localTradedAt ?? null,
      receivedAt: new Date(now).toISOString(),
      source: 'NAVER 증권 · KRX KIND 종목 목록',
      sourceUrl: `https://stock.naver.com/domestic/stock/${row.itemCode}`,
      excludedReason,
    };
  });
}

export function normalizeAmerican(directory, quotes, now) {
  const bySymbol = new Map(quotes.map((row) => [row.symbol, row]));
  return directory.map((asset) => {
    const row = bySymbol.get(asset.rawSymbol),
      price = numeric(row?.lastsale),
      volume = numeric(row?.volume);
    return {
      ...asset,
      price,
      volume,
      tradingValue: price != null && volume != null ? price * volume : null,
      tradingValueKind: '최근 가격 × 누적 거래량 근사',
      changePct: numeric(row?.pctchange),
      marketCap: numeric(row?.marketCap),
      sector: row?.sector || '업종 미확인',
      industry: row?.industry || null,
      marketAt: null,
      receivedAt: new Date(now).toISOString(),
      source: 'Nasdaq Screener · Nasdaq Trader 종목 목록',
      sourceUrl: `https://www.nasdaq.com/market-activity/stocks/${encodeURIComponent(asset.rawSymbol.toLowerCase())}`,
      excludedReason:
        asset.excludedReason ??
        (!row || !(price > 0) ? '일괄 시세 미수신' : null),
    };
  });
}

export function selectCandidates(rows, count = CANDIDATES_PER_MARKET) {
  const result = [];
  for (const currency of ['KRW', 'USD']) {
    const eligible = rows.filter(
      (r) =>
        r.currency === currency &&
        !r.excludedReason &&
        r.price >= (currency === 'KRW' ? 1000 : 5) &&
        r.tradingValue >= (currency === 'KRW' ? 1e9 : 1e7) &&
        Number.isFinite(r.changePct),
    );
    const liquidity = [...eligible].sort(
      (a, b) =>
        b.tradingValue - a.tradingValue || a.symbol.localeCompare(b.symbol),
    );
    const movers = [...eligible]
      .filter((r) => r.changePct > 0)
      .sort(
        (a, b) => b.changePct - a.changePct || b.tradingValue - a.tradingValue,
      );
    const selected = new Map();
    liquidity.slice(0, Math.ceil(count / 2)).forEach((r) =>
      selected.set(r.symbol, {
        ...r,
        selectionReason: '시장 내 거래대금 상위',
      }),
    );
    for (const r of movers) {
      if (selected.size >= count) break;
      if (!selected.has(r.symbol))
        selected.set(r.symbol, {
          ...r,
          selectionReason: '거래대금 기준 통과 · 상승률 상위',
        });
    }
    for (const r of liquidity) {
      if (selected.size >= count) break;
      if (!selected.has(r.symbol))
        selected.set(r.symbol, {
          ...r,
          selectionReason: '시장 내 거래대금 상위',
        });
    }
    result.push(...selected.values());
  }
  return result;
}

export function createUniverseCollector({
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  const listingCache = new Map();
  async function requestListing(url, format) {
    const cached = listingCache.get(url);
    if (cached && now() - cached.at < UNIVERSE_REFRESH_MS) return cached.value;
    const value = await request(url, format);
    listingCache.set(url, { at: now(), value });
    return value;
  }
  async function request(url, format = 'json') {
    const response = await fetchImpl(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (PersonalWorldObservatory local paper research)',
        Accept: 'application/json, text/plain, */*',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok)
      throw new Error(`종목 목록 공급자 응답 ${response.status}`);
    if (format === 'euc-kr')
      return new TextDecoder('euc-kr').decode(await response.arrayBuffer());
    return format === 'text' ? response.text() : response.json();
  }
  async function koreanMarket(market) {
    const url = `https://m.stock.naver.com/api/stocks/marketValue/${market}`,
      unique = new Map();
    let totalCount;
    // Live market-cap changes can move a stock across a page boundary. Re-read
    // the complete list with shifted boundaries, never accepting a partial set.
    for (const pageSize of [100, 99, 98]) {
      for (
        let page = 1;
        page <= Math.ceil((totalCount ?? 1) / pageSize);
        page++
      ) {
        const next = await request(`${url}?page=${page}&pageSize=${pageSize}`);
        if (
          !Array.isArray(next.stocks) ||
          !Number.isInteger(next.totalCount) ||
          next.totalCount <= 0 ||
          next.totalCount > 10000
        )
          throw new Error('시장 전체 개수 확인 실패');
        if (totalCount !== undefined && next.totalCount !== totalCount)
          throw new Error('조회 중 종목 목록 변경 · 다음 주기 재시도');
        totalCount = next.totalCount;
        if (
          next.stocks.length !==
            Math.min(pageSize, totalCount - (page - 1) * pageSize) ||
          next.stocks.some((row) => !/^[A-Z0-9]{6}$/.test(row?.itemCode ?? ''))
        )
          throw new Error('시장 목록 일부 누락 · 재시도 필요');
        for (const row of next.stocks) {
          const previous = unique.get(row.itemCode),
            previousAt = Date.parse(previous?.localTradedAt),
            nextAt = Date.parse(row.localTradedAt);
          if (!Number.isFinite(previousAt) || nextAt >= previousAt)
            unique.set(row.itemCode, row);
        }
      }
      // Check only after every page: a changed membership may exceed the total
      // even if it briefly appeared complete halfway through a retry.
      if (unique.size === totalCount) return unique;
      if (unique.size > totalCount)
        throw new Error('조회 중 종목 목록 변경 · 다음 주기 재시도');
    }
    throw new Error('시장 목록 일부 누락 · 재시도 필요');
  }
  return async () => {
    const startedAt = new Date(now()).toISOString(),
      markets = [];
    let rows = [];
    try {
      const companies = parseKind(
        await requestListing(UNIVERSE_SOURCES.kind, 'euc-kr'),
      );
      for (const market of ['KOSPI', 'KOSDAQ']) {
        try {
          const unique = await koreanMarket(market);
          const normalized = normalizeKorean(
            [...unique.values()],
            market,
            companies,
            now(),
          );
          rows.push(...normalized);
          markets.push({
            name: market,
            status: 'complete',
            listed: unique.size,
            withPrice: normalized.filter((r) => r.price > 0).length,
            sourceUrl: `https://stock.naver.com/domestic/market_cap/${market.toLowerCase()}`,
            note: '현재 상장 목록 · 거래정지·우선주·스팩은 후보에서 제외',
          });
        } catch (error) {
          markets.push({
            name: market,
            status: 'error',
            listed: 0,
            withPrice: 0,
            note: error.message,
          });
        }
      }
    } catch (error) {
      markets.push({
        name: '한국',
        status: 'error',
        listed: 0,
        withPrice: 0,
        note: error.message,
      });
    }
    try {
      const [nasdaq, other, quotes] = await Promise.all([
        requestListing(UNIVERSE_SOURCES.nasdaq, 'text'),
        requestListing(UNIVERSE_SOURCES.other, 'text'),
        request(UNIVERSE_SOURCES.us),
      ]);
      const directory = [
        ...parseDirectory(nasdaq, true),
        ...parseDirectory(other),
      ];
      if (!Array.isArray(quotes.data?.rows) || quotes.data.rows.length < 100)
        throw new Error('미국 일괄 시세 확인 실패');
      const normalized = normalizeAmerican(directory, quotes.data.rows, now());
      rows.push(...normalized);
      for (const name of [
        'NASDAQ',
        'NYSE',
        'NYSE American',
        'NYSE Arca',
        'Cboe',
        'IEX',
      ]) {
        const group = normalized.filter((r) => r.exchangeLabel === name);
        if (!group.length) continue;
        markets.push({
          name,
          status: 'complete',
          listed: group.length,
          withPrice: group.filter((r) => r.price > 0).length,
          sourceUrl: 'https://www.nasdaqtrader.com/Trader.aspx?id=symbollookup',
          note: 'ETF·특수증권 제외 · 스크리너 가격의 거래 시각 미제공, 후보 선별에만 사용',
        });
      }
    } catch (error) {
      markets.push({
        name: '미국',
        status: 'error',
        listed: 0,
        withPrice: 0,
        note: error.message,
      });
    }
    const unique = new Map(rows.map((r) => [r.symbol, r]));
    rows = [...unique.values()];
    const candidates = selectCandidates(rows);
    return {
      version: 1,
      startedAt,
      checkedAt: new Date(now()).toISOString(),
      status: markets.every((m) => m.status === 'error')
        ? 'error'
        : markets.some((m) => m.status === 'error')
          ? 'partial'
          : 'complete',
      markets,
      rows,
      candidates,
      totalCount: rows.length,
      eligibleCount: rows.filter((r) => !r.excludedReason && r.price > 0)
        .length,
      excludedCount: rows.filter((r) => r.excludedReason).length,
      refreshSeconds: UNIVERSE_REFRESH_MS / 1000,
      scope:
        '한국 KOSPI·KOSDAQ / 미국 상장 목록. KONEX·장외·해외 다른 국가는 미포함. ETF·우선주·워런트 등은 조회되더라도 매매 후보에서 제외.',
      priceNote:
        '목록의 일괄 가격은 후보 선별용입니다. 별도 Yahoo 시세·일봉·거래시간 검증 후에만 모의 주문합니다.',
    };
  };
}

export function universeSummary(universe) {
  if (!universe)
    return {
      status: 'waiting',
      totalCount: 0,
      eligibleCount: 0,
      candidateCount: 0,
      markets: [],
      checkedAt: null,
      refreshSeconds: 900,
    };
  const { rows: _rows, candidates, ...summary } = universe;
  return { ...summary, candidateCount: candidates.length };
}
