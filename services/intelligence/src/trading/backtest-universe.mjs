import { selectCandidates, CANDIDATES_PER_MARKET } from './universe.mjs';
import { readListingStatus } from './history-store.mjs';

/**
 * Rebuild the candidate list for a past session from stored bars.
 *
 * The point is to run the *same* selection the live engine runs, so this calls
 * `selectCandidates` rather than reimplementing the ranking. Everything the
 * rules need comes from the bars themselves: the day's close is the price, the
 * close against the prior close is the move, and close x volume is the trading
 * value the ranking sorts on.
 *
 * Two inputs cannot be derived from bars, and both are reported rather than
 * guessed:
 *  - exclusions are only known for dates where listing status was recorded;
 *  - a symbol delisted before the backfill ran has no bars at all, so a
 *    reconstructed day is missing whatever died before today. That bias makes
 *    results look better than reality, never worse.
 */
export async function reconstructUniverse(
  pool,
  sessionDate,
  { count = CANDIDATES_PER_MARKET } = {},
) {
  const bars = (
    await pool.query(
      `WITH window_bars AS (
         SELECT symbol, currency, session_date, close, volume, trading_value,
                LAG(close) OVER (
                  PARTITION BY symbol ORDER BY session_date
                ) AS prev_close
         FROM market_daily_bars
         WHERE session_date <= $1
           AND session_date > $1::date - INTERVAL '14 days'
       )
       SELECT symbol, currency, close, volume, trading_value, prev_close
       FROM window_bars WHERE session_date = $1`,
      [sessionDate],
    )
  ).rows;
  const listingStatus = await readListingStatus(pool, sessionDate);
  const excluded = listingStatus.excluded;
  const listingKnown = listingStatus.recordedCount > 0;
  const rows = bars.map((row) => ({
    symbol: row.symbol,
    currency: row.currency,
    market: row.currency === 'KRW' ? '한국' : '미국',
    price: row.close,
    tradingValue: row.trading_value,
    changePct:
      Number.isFinite(row.prev_close) && row.prev_close > 0
        ? (row.close / row.prev_close - 1) * 100
        : null,
    excludedReason: excluded.get(row.symbol) ?? null,
  }));
  return {
    sessionDate,
    rows,
    candidates: selectCandidates(rows, count),
    listedCount: rows.length,
    excludedCount: rows.filter((row) => row.excludedReason).length,
    // A replay that silently drops these caveats is not a backtest.
    limitations: [
      listingKnown
        ? null
        : '이 날짜의 관리종목·거래정지 기록이 없어 상태 기반 제외를 적용하지 못했습니다.',
      '상장폐지된 종목은 일봉 자체가 없어 후보에서 빠집니다. 생존편향으로 결과가 실제보다 좋게 나옵니다.',
    ].filter(Boolean),
    listingStatusKnown: listingKnown,
  };
}

/**
 * Coverage check before a replay. A day where most listings are missing bars
 * cannot rank by trading value honestly, so the caller must be able to see the
 * thin dates instead of silently backtesting on them.
 */
export async function universeCoverage(
  pool,
  { from, to, minimumSymbols = 200 },
) {
  const rows = (
    await pool.query(
      `SELECT session_date::text AS session_date, currency,
              COUNT(*)::int AS symbols
       FROM market_daily_bars
       WHERE ($1::date IS NULL OR session_date >= $1)
         AND ($2::date IS NULL OR session_date <= $2)
       GROUP BY 1, 2 ORDER BY 1, 2`,
      [from ?? null, to ?? null],
    )
  ).rows;
  return rows.map((row) => ({
    ...row,
    usable: row.symbols >= minimumSymbols,
  }));
}
