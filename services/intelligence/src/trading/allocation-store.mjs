import { withTransaction } from '../db.mjs';
import { ASSETS, FX_SYMBOL, buildMarket } from './allocation.mjs';

/**
 * Daily prices for the allocation paper account and its research, kept in
 * `research_daily_prices`.
 *
 * Every refresh replaces a symbol's whole history. Yahoo restates past adjusted
 * closes on each distribution, so topping up only the newest rows would splice
 * two adjustment bases into one series and invent a return on the seam.
 */

const localDate = (seconds, timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(seconds * 1000));

export const RESEARCH_SYMBOLS = Object.freeze([
  ...Object.keys(ASSETS),
  FX_SYMBOL,
]);

export async function fetchDailyHistory(
  symbol,
  fetchImpl = fetch,
  now = Date.now(),
) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=946684800&period2=${Math.floor(now / 1000)}&events=div%2Csplit`;
  const response = await fetchImpl(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (research; allocation-prices)' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${symbol}: HTTP ${response.status}`);
  const result = (await response.json())?.chart?.result?.[0];
  if (!result?.timestamp) throw new Error(`${symbol}: 빈 응답`);
  const zone = result.meta.exchangeTimezoneName;
  const closes = result.indicators.quote[0].close;
  const adjusted = result.indicators.adjclose?.[0]?.adjclose ?? closes;
  const byDate = new Map();
  result.timestamp.forEach((seconds, index) => {
    const close = closes[index];
    const adjustedClose = adjusted[index];
    if (close > 0 && adjustedClose > 0)
      byDate.set(localDate(seconds, zone), { close, adjustedClose });
  });
  return { currency: result.meta.currency, rows: byDate };
}

export async function storeHistory(pool, symbol, { currency, rows }) {
  const dates = [...rows.keys()].sort((a, b) => a.localeCompare(b));
  if (!dates.length) throw new Error(`${symbol}: 저장할 가격이 없습니다.`);
  await withTransaction(pool, async (client) => {
    await client.query('DELETE FROM research_daily_prices WHERE symbol = $1', [
      symbol,
    ]);
    await client.query(
      `INSERT INTO research_daily_prices (symbol, session_date, currency, close, adjusted_close)
       SELECT $1, d, $2, c, a FROM UNNEST($3::date[], $4::float8[], $5::float8[]) AS t(d, c, a)`,
      [
        symbol,
        currency,
        dates,
        dates.map((date) => rows.get(date).close),
        dates.map((date) => rows.get(date).adjustedClose),
      ],
    );
  });
  return {
    symbol,
    currency,
    days: dates.length,
    first: dates[0],
    last: dates.at(-1),
  };
}

/**
 * Refresh every symbol; one failure does not stop the others, and a symbol that
 * fails keeps its previous history rather than being emptied.
 */
export async function refreshResearchPrices(
  pool,
  { fetchImpl = fetch, spacingMs = 500, log = () => {} } = {},
) {
  const results = [];
  for (const symbol of RESEARCH_SYMBOLS) {
    try {
      const stored = await storeHistory(
        pool,
        symbol,
        await fetchDailyHistory(symbol, fetchImpl),
      );
      results.push(stored);
      log(`${symbol} ${stored.days}일 ~ ${stored.last}`);
    } catch (error) {
      results.push({ symbol, error: String(error?.message ?? error) });
      log(`${symbol} 실패: ${error?.message ?? error}`);
    }
    await new Promise((resolve) => setTimeout(resolve, spacingMs));
  }
  return results;
}

export async function loadResearchMarket(pool, { to = null } = {}) {
  const rows = (
    await pool.query(
      `SELECT symbol, session_date::text AS date, adjusted_close AS "adjustedClose"
         FROM research_daily_prices
        WHERE ($1::date IS NULL OR session_date <= $1::date)`,
      [to],
    )
  ).rows;
  return buildMarket(rows);
}
