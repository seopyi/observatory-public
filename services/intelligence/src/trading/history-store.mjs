/**
 * Stored daily history. Everything a backtest reads comes from here, so the
 * writes are deliberately narrow: completed bars only, keyed by session date,
 * and idempotent so a re-run of the backfill repairs rows instead of doubling
 * them. Adjusted closes move when a split or dividend lands, so an existing row
 * is updated rather than left stale.
 */

const BAR_COLUMNS =
  'symbol, session_date, currency, open, high, low, close, adjusted_close, volume, trading_value, provider';

/**
 * A session date is a calendar label, not an instant. Left as a DATE the driver
 * returns a Date at local midnight, and reading that back as UTC lands on the
 * day before: under TZ=Asia/Seoul every Monday bar read as Sunday and shifted a
 * whole replay by one trading day. Casting in SQL keeps the label a label.
 */
const BAR_SELECT =
  'symbol, session_date::text AS session_date, currency, open, high, low, close, adjusted_close, volume, trading_value, provider';

// Postgres carries the bind parameter count in an int16, so a multi-row insert
// has to stay under 65535 placeholders. A full market listing is far past that.
const MAX_BIND_PARAMETERS = 20_000;

export function chunkForBind(rows, columnsPerRow) {
  const size = Math.max(1, Math.floor(MAX_BIND_PARAMETERS / columnsPerRow));
  const chunks = [];
  for (let offset = 0; offset < rows.length; offset += size)
    chunks.push(rows.slice(offset, offset + size));
  return chunks;
}

export async function saveDailyBars(
  pool,
  { symbol, currency, provider = 'Yahoo Finance', bars },
) {
  const rows = (bars ?? []).filter(
    (bar) =>
      typeof bar?.date === 'string' &&
      Number.isFinite(bar.close) &&
      Number.isFinite(bar.adjustedClose),
  );
  if (!rows.length) return 0;
  let written = 0;
  for (const chunk of chunkForBind(rows, 11)) {
    const values = [];
    const placeholders = chunk.map((bar, index) => {
      const base = index * 11;
      values.push(
        symbol,
        bar.date,
        currency,
        Number.isFinite(bar.open) ? bar.open : null,
        Number.isFinite(bar.high) ? bar.high : null,
        Number.isFinite(bar.low) ? bar.low : null,
        bar.close,
        bar.adjustedClose,
        Number.isFinite(bar.volume) ? bar.volume : null,
        Number.isFinite(bar.volume) ? bar.close * bar.volume : null,
        provider,
      );
      return `(${Array.from({ length: 11 }, (_, i) => `$${base + i + 1}`).join(', ')})`;
    });
    const result = await pool.query(
      `INSERT INTO market_daily_bars (${BAR_COLUMNS})
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (symbol, session_date) DO UPDATE SET
         open = EXCLUDED.open,
         high = EXCLUDED.high,
         low = EXCLUDED.low,
         close = EXCLUDED.close,
         adjusted_close = EXCLUDED.adjusted_close,
         volume = EXCLUDED.volume,
         trading_value = EXCLUDED.trading_value,
         provider = EXCLUDED.provider,
         fetched_at = NOW()`,
      values,
    );
    written += result.rowCount;
  }
  return written;
}

const mapBar = (row) => {
  // Every query above selects session_date::text, so this must already be a
  // calendar string. A Date here means a caller reintroduced the DATE column.
  if (typeof row.session_date !== 'string')
    throw new Error(
      'session_date는 ::text 로 읽어야 합니다. Date 로 오면 시간대에 따라 하루가 밀립니다.',
    );
  return {
    symbol: row.symbol,
    date: row.session_date,
    at: `${row.session_date}T00:00:00.000Z`,
    currency: row.currency,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    adjustedClose: row.adjusted_close,
    volume: row.volume,
    tradingValue: row.trading_value,
  };
};

/** Bars for one symbol, ascending, optionally bounded so a replay cannot peek. */
export async function readDailyBars(pool, symbol, { upTo, limit } = {}) {
  const conditions = ['symbol = $1'];
  const values = [symbol];
  if (upTo) {
    values.push(upTo);
    conditions.push(`session_date <= $${values.length}`);
  }
  const ordered = limit
    ? `SELECT * FROM (
         SELECT ${BAR_SELECT} FROM market_daily_bars
         WHERE ${conditions.join(' AND ')}
         ORDER BY session_date DESC LIMIT ${Number(limit)}
       ) recent ORDER BY session_date ASC`
    : `SELECT ${BAR_SELECT} FROM market_daily_bars
       WHERE ${conditions.join(' AND ')} ORDER BY session_date ASC`;
  return (await pool.query(ordered, values)).rows.map(mapBar);
}

/**
 * Every symbol's bar for one session date. This is the cross-section the
 * universe rules need: ranking by trading value on a past date is only honest
 * if it sees every listing that traded that day, not today's survivors.
 */
export async function readSessionCrossSection(pool, sessionDate, currency) {
  const values = [sessionDate];
  let filter = '';
  if (currency) {
    values.push(currency);
    filter = ' AND currency = $2';
  }
  return (
    await pool.query(
      `SELECT ${BAR_SELECT} FROM market_daily_bars
       WHERE session_date = $1${filter}
       ORDER BY trading_value DESC NULLS LAST, symbol ASC`,
      values,
    )
  ).rows.map(mapBar);
}

/** Session dates that carry bars, ascending. The replay walks exactly these. */
export async function readSessionDates(
  pool,
  { currency, from, to, source = 'provider' } = {},
) {
  // The exchange board is its own table, so a krx replay must take its calendar
  // from there: asking the provider table for sessions would silently replay
  // only the days that source happens to hold.
  const table = source === 'krx' ? 'krx_daily_bars' : 'market_daily_bars';
  const values = [];
  const conditions = [];
  if (currency && source !== 'krx') {
    values.push(currency);
    conditions.push(`currency = $${values.length}`);
  }
  if (from) {
    values.push(from);
    conditions.push(`session_date >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    conditions.push(`session_date <= $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return (
    await pool.query(
      `SELECT DISTINCT session_date::text AS session_date
       FROM ${table} ${where}
       ORDER BY session_date ASC`,
      values,
    )
  ).rows.map((row) => String(row.session_date));
}

export async function historyCoverage(pool) {
  const summary = (
    await pool.query(
      `SELECT currency,
              COUNT(DISTINCT symbol)::int AS symbols,
              COUNT(*)::int AS bars,
              MIN(session_date)::text AS first_date,
              MAX(session_date)::text AS last_date
       FROM market_daily_bars GROUP BY currency ORDER BY currency`,
    )
  ).rows;
  const progress = (
    await pool.query(
      `SELECT state, COUNT(*)::int AS count FROM market_history_backfill
       GROUP BY state ORDER BY state`,
    )
  ).rows;
  return { markets: summary, backfill: progress };
}

/** Record today's listing status; the one input no later backfill can recover. */
export async function saveListingStatus(pool, sessionDate, listings) {
  const rows = (listings ?? []).filter((row) => row?.symbol && row?.currency);
  if (!rows.length) return 0;
  let written = 0;
  for (const chunk of chunkForBind(rows, 7)) {
    const values = [];
    const placeholders = chunk.map((row, index) => {
      const base = index * 7;
      values.push(
        sessionDate,
        row.symbol,
        row.currency,
        row.market ?? null,
        row.name ?? null,
        row.sector ?? null,
        row.excludedReason ?? null,
      );
      return `(${Array.from({ length: 7 }, (_, i) => `$${base + i + 1}`).join(', ')})`;
    });
    const result = await pool.query(
      `INSERT INTO market_listing_status
         (session_date, symbol, currency, market, name, sector, excluded_reason)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (session_date, symbol) DO UPDATE SET
         market = EXCLUDED.market,
         name = EXCLUDED.name,
         sector = EXCLUDED.sector,
         excluded_reason = EXCLUDED.excluded_reason`,
      values,
    );
    written += result.rowCount;
  }
  return written;
}

/**
 * Exclusions known for a date. Dates before recording started return an empty
 * set, and callers must treat that as "unknown", never as "nothing excluded".
 */
export async function readExcludedSymbols(pool, sessionDate) {
  return (await readListingStatus(pool, sessionDate)).excluded;
}

/**
 * A complete listing snapshot may legitimately contain zero excluded names.
 * Keep the row count beside the exclusion map so callers do not mistake that
 * valid empty set for "we never recorded this date".
 */
export async function readListingStatus(pool, sessionDate) {
  const rows = (
    await pool.query(
      `SELECT symbol, excluded_reason FROM market_listing_status
       WHERE session_date = $1`,
      [sessionDate],
    )
  ).rows;
  return {
    recordedCount: rows.length,
    excluded: new Map(
      rows
        .filter((row) => row.excluded_reason != null)
        .map((row) => [row.symbol, row.excluded_reason]),
    ),
  };
}

/**
 * Symbol metadata for a replay: name, sector and benchmark. Bars carry none of
 * this, and it is taken from the current registry, so a sector reclassified
 * since then reads as its present value. Sectors move rarely; the alternative
 * is no sector limit at all in a backtest.
 */
export async function readSymbolRegistry(pool, symbols) {
  if (!symbols?.length) return new Map();
  const rows = (
    await pool.query(
      `SELECT symbol, currency, market, name, sector, benchmark
       FROM market_history_backfill WHERE symbol = ANY($1)`,
      [symbols],
    )
  ).rows;
  return new Map(rows.map((row) => [row.symbol, row]));
}

export async function listingStatusDates(pool) {
  return (
    await pool.query(
      `SELECT MIN(session_date)::text AS first_date,
              MAX(session_date)::text AS last_date,
              COUNT(DISTINCT session_date)::int AS days
       FROM market_listing_status`,
    )
  ).rows[0];
}
