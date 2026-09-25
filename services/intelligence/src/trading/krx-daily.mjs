/**
 * Daily prices for every stock the exchange listed on a given session, pulled
 * from KRX's own open API.
 *
 * This exists for one reason: the quote provider behind `market_daily_bars`
 * removes a ticker when it delists, so a replay built on that table only ever
 * sees the companies that survived to today and reports a return the market
 * never offered. The exchange publishes the whole board as it stood on the day,
 * so the companies that were later merged away or thrown off the market are in
 * it, priced, on every day they traded.
 *
 * Two things about this data differ from the other source and must not be
 * smoothed over:
 *   - Prices are as traded. A close from before a split is the pre-split number,
 *     so these rows are stored apart and adjusted deliberately, never merged.
 *   - The board carries more than common shares. Preferred lines, SPACs and
 *     REITs are labelled here and filtered by whoever reads the table, rather
 *     than dropped at collection, so a later change of mind costs no refetch.
 */

const BASE = 'https://data-dbg.krx.co.kr/svc/apis';
export const MARKETS = Object.freeze({
  KOSPI: { path: 'sto/stk_bydd_trd', suffix: 'KS' },
  KOSDAQ: { path: 'sto/ksq_bydd_trd', suffix: 'KQ' },
});

/** KRX reports every number as a comma-grouped string, and a blank for none. */
function numberOf(value) {
  const text = String(value ?? '')
    .replaceAll(',', '')
    .trim();
  if (!text || !/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  return Number(text);
}

/**
 * What the line actually is, read from the name the exchange prints. A trading
 * rule written for common shares must not fill on a preferred line or a shell
 * company, and the six-digit code alone does not say which it is.
 */
export function kindOf(name) {
  const text = String(name ?? '').trim();
  if (/스팩|기업인수목적/.test(text)) return 'spac';
  if (/리츠|위탁관리부동산투자회사|기업구조조정부동산투자회사/.test(text))
    return 'reit';
  // A preferred line ends with 우 on its own, or 우 plus a series marker, and
  // may carry a leading issue number. 「우리금융」 ends in 융, not 우, so the
  // match is anchored at the end and never mid-word.
  if (/\d*우(?:[BC])?$/.test(text) || /우선주$/.test(text)) return 'preferred';
  if (/(ETN|ETF)/.test(text)) return 'etp';
  return 'common';
}

export function parseKrxDaily(body, market) {
  const spec = MARKETS[market];
  if (!spec) throw new Error(`알 수 없는 시장: ${market}`);
  const payload = typeof body === 'string' ? JSON.parse(body) : body;
  if (payload?.respCode)
    throw new Error(
      `KRX 응답 오류 ${payload.respCode}: ${payload.respMsg ?? ''}`,
    );
  const rows = payload?.OutBlock_1;
  if (!Array.isArray(rows))
    throw new Error('KRX 응답에 OutBlock_1이 없습니다.');
  return rows
    .map((row) => {
      const code = String(row?.ISU_CD ?? '').trim();
      const date = String(row?.BAS_DD ?? '').trim();
      const close = numberOf(row?.TDD_CLSPRC);
      if (!/^\d{6}$/.test(code) || !/^\d{8}$/.test(date) || !(close > 0))
        return null;
      const name = String(row?.ISU_NM ?? '').trim();
      return {
        symbol: `${code}.${spec.suffix}`,
        issueCode: code,
        sessionDate: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
        market,
        name,
        board: String(row?.SECT_TP_NM ?? '').trim() || null,
        kind: kindOf(name),
        open: numberOf(row?.TDD_OPNPRC),
        high: numberOf(row?.TDD_HGPRC),
        low: numberOf(row?.TDD_LWPRC),
        close,
        prevChange: numberOf(row?.CMPPREVDD_PRC),
        changePct: numberOf(row?.FLUC_RT),
        volume: numberOf(row?.ACC_TRDVOL),
        tradingValue: numberOf(row?.ACC_TRDVAL),
        marketCap: numberOf(row?.MKTCAP),
        listedShares: numberOf(row?.LIST_SHRS),
      };
    })
    .filter(Boolean);
}

/**
 * A response that claims a different session than the one asked for is refused.
 * A silent date shift would write a whole day of prices under the wrong label,
 * and nothing downstream could tell.
 */
export function assertSession(bars, sessionDate) {
  const wrong = bars.find((bar) => bar.sessionDate !== sessionDate);
  if (wrong)
    throw new Error(
      `요청한 ${sessionDate}와 다른 날짜(${wrong.sessionDate})가 돌아왔습니다.`,
    );
  return bars;
}

export function createKrxFetcher({
  authKey = process.env.KRX_AUTH_KEY,
  fetchImpl = fetch,
  baseUrl = BASE,
} = {}) {
  if (!authKey) throw new Error('KRX_AUTH_KEY가 필요합니다.');
  return async function fetchDay(sessionDate, market) {
    const spec = MARKETS[market];
    if (!spec) throw new Error(`알 수 없는 시장: ${market}`);
    const basDd = sessionDate.replaceAll('-', '');
    const response = await fetchImpl(`${baseUrl}/${spec.path}?basDd=${basDd}`, {
      headers: { AUTH_KEY: authKey },
    });
    if (response.status === 429) {
      const error = new Error('KRX 호출 한도에 걸렸습니다.');
      error.rateLimited = true;
      throw error;
    }
    if (!response.ok) throw new Error(`KRX 응답 오류 (${response.status})`);
    return assertSession(
      parseKrxDaily(await response.text(), market),
      sessionDate,
    );
  };
}

/** Every weekday in the range; holidays answer with zero rows and are recorded. */
export function sessionDatesBetween(from, to) {
  const out = [];
  for (
    let at = Date.parse(`${from}T00:00:00Z`);
    at <= Date.parse(`${to}T00:00:00Z`);
    at += 86_400_000
  ) {
    const day = new Date(at);
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    out.push(day.toISOString().slice(0, 10));
  }
  return out;
}
