import { selectCandidates, CANDIDATES_PER_MARKET } from './universe.mjs';

/**
 * Rebuild a past Korean session's candidate list from the exchange's own board.
 *
 * Same ranking as everywhere else - `selectCandidates` is called, not copied -
 * but from a source that contains the companies that later left the market. The
 * reconstruction built on the quote provider can only ever rank the survivors,
 * so comparing the two lists for the same session says how much of the ranking
 * was decided by names the replay was never shown.
 *
 * Three inputs are better here than in the other reconstruction, and one is
 * worse:
 *  - trading value is the exchange's own accumulated figure, not close x volume;
 *  - the day's move is the exchange's reported change, measured from the
 *    adjusted reference, so an ex-rights day does not read as a crash;
 *  - preferred lines, SPACs, REITs and ETPs are labelled at collection and are
 *    excluded here by type rather than guessed at from a name;
 *  - and there is no US board, so this covers Korea only.
 */
export const KRX_EXCLUDED_KINDS = Object.freeze([
  'preferred',
  'spac',
  'reit',
  'etp',
]);

/**
 * `Number(null)` is zero, and zero is a real day's move, so a missing value has
 * to be rejected before the conversion rather than after it. Reading a missing
 * change as flat would put untraded lines into the ranking.
 */
const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const EXCLUSION_LABEL = Object.freeze({
  preferred: '우선주 제외',
  spac: '기업인수목적회사 제외',
  reit: '부동산투자회사 제외',
  etp: 'ETF·ETN 제외',
});

export async function reconstructKrxUniverse(
  pool,
  sessionDate,
  { count = CANDIDATES_PER_MARKET } = {},
) {
  const rows = (
    await pool.query(
      `SELECT symbol, name, kind, close, volume, trading_value, change_pct
       FROM krx_daily_bars WHERE session_date = $1`,
      [sessionDate],
    )
  ).rows;
  const mapped = rows.map((row) => ({
    symbol: row.symbol,
    name: row.name,
    currency: 'KRW',
    market: '한국',
    price: numberOrNull(row.close),
    tradingValue: numberOrNull(row.trading_value),
    changePct: numberOrNull(row.change_pct),
    excludedReason: EXCLUSION_LABEL[row.kind] ?? null,
  }));
  return {
    sessionDate,
    rows: mapped,
    candidates: selectCandidates(mapped, count).filter(
      (row) => row.currency === 'KRW',
    ),
    listedCount: mapped.length,
    excludedCount: mapped.filter((row) => row.excludedReason).length,
    limitations: [
      // The one bias this source removes is the one worth naming.
      '상장폐지 종목이 포함됩니다. 생존편향이 없습니다.',
      '관리종목·거래정지 상태는 아직 반영하지 않습니다.',
      '미국 시장은 이 자료원에 없습니다.',
    ],
  };
}

/**
 * What the older reconstruction could not see on this session. `missing` are the
 * candidates the exchange's board puts in the list that the quote provider has
 * no bars for at all - the names that died. `slots` is how much of the list they
 * took, which is the number that says whether the bias changed any decision.
 */
export function compareCandidates(krxCandidates, knownSymbols) {
  const missing = krxCandidates.filter((row) => !knownSymbols.has(row.symbol));
  return {
    total: krxCandidates.length,
    missing,
    slots: krxCandidates.length ? missing.length / krxCandidates.length : 0,
  };
}
