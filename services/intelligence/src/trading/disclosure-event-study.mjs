import { classifyByRules } from './disclosure-classify.mjs';

/**
 * Does any kind of DART filing still pay after it is public?
 *
 * The rules are fixed in docs/disclosure-event-study-preregistration-2026-09-29.md
 * before a single return was computed; every constant here is copied from that
 * document, not chosen by looking at a result.
 *
 * A slow participant is assumed throughout: DART gives the filing date but not
 * the time, so the earliest honest entry is the next session's open. Whatever
 * the market did on the filing day itself is given away.
 */
export const EVENT_STUDY = Object.freeze({
  horizons: Object.freeze([1, 5, 20]),
  primaryHorizon: 5,
  // 0.015% fee each way, 0.20% sell tax, 0.15% adverse fill each way.
  roundTripCost: 0.0055,
  minPrice: 1_000,
  minTradingValue20: 1e9,
  dedupeSessions: 5,
  tThreshold: 3,
  buyMinEvents: 200,
  riskMinEvents: 100,
  maxTopSymbolShare: 0.2,
  tested: Object.freeze([
    'dilution',
    'buyback',
    'contract',
    'contractCancel',
    'distress',
    'liability',
    'earnings',
    'governance',
    'investment',
    'rumor',
  ]),
  controls: Object.freeze(['ownership', 'routine']),
});

export const INDEX_FOR_MARKET = Object.freeze({
  KOSPI: '^KS11',
  KOSDAQ: '^KQ11',
});

const studied = new Set([...EVENT_STUDY.tested, ...EVENT_STUDY.controls]);
const positive = (value) => Number.isFinite(value) && value > 0;

/** First index position whose date is strictly after `date`. */
function nextSession(calendar, date) {
  let low = 0;
  let high = calendar.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (calendar[middle].date <= date) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Last position at or before `date` in a date-sorted list, or -1. */
function lastAtOrBefore(bars, date) {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (bars[middle].date <= date) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * Turn filings into measured events.
 *
 * `bars` maps a six-digit stock code to that common stock's date-sorted daily
 * bars ({ date, market, open, adjustedOpen, adjustedClose, tradingValue });
 * `indexBars` maps an index symbol to one row per exchange session
 * ({ date, open, close }), with null prices where the index source has none.
 * `periodEnd` is the last date the period may read: an event whose longest
 * holding would end after it is dropped, never truncated.
 */
export function measureEvents(disclosures, { bars, indexBars, periodEnd }) {
  const excluded = {};
  const skip = (reason) => {
    excluded[reason] = (excluded[reason] ?? 0) + 1;
  };
  const longest = Math.max(...EVENT_STUDY.horizons);
  const lastEntry = new Map();
  const events = [];
  const ordered = [...disclosures].sort(
    (a, b) =>
      a.rceptDt.localeCompare(b.rceptDt) || a.rceptNo.localeCompare(b.rceptNo),
  );
  for (const filing of ordered) {
    if (filing.reportNm.startsWith('[')) {
      skip('amendment');
      continue;
    }
    const category = classifyByRules(filing.reportNm);
    if (!studied.has(category)) {
      skip('category');
      continue;
    }
    const history = bars.get(filing.stockCode);
    if (!history?.length) {
      skip('not_common_stock');
      continue;
    }
    const known = lastAtOrBefore(history, filing.rceptDt);
    const market = history[Math.max(0, known)].market;
    const calendar = indexBars.get(INDEX_FOR_MARKET[market]);
    if (!calendar?.length) {
      skip('no_index');
      continue;
    }
    const entryAt = nextSession(calendar, filing.rceptDt);
    const exitAt = entryAt + longest - 1;
    if (exitAt >= calendar.length || calendar[exitAt].date > periodEnd) {
      skip('beyond_period');
      continue;
    }
    const dedupeKey = `${filing.stockCode}:${category}`;
    if (
      lastEntry.has(dedupeKey) &&
      entryAt - lastEntry.get(dedupeKey) < EVENT_STUDY.dedupeSessions
    ) {
      skip('duplicate');
      continue;
    }
    lastEntry.set(dedupeKey, entryAt);
    const entryDate = calendar[entryAt].date;
    const entryIndex = lastAtOrBefore(history, entryDate);
    const entry = history[entryIndex];
    if (
      entry?.date !== entryDate ||
      !positive(entry.open) ||
      !positive(entry.adjustedOpen) ||
      !positive(entry.adjustedClose)
    ) {
      skip('untradable');
      events.push({ category, untradable: true, entryDate });
      continue;
    }
    if (entry.open < EVENT_STUDY.minPrice) {
      skip('price');
      continue;
    }
    const prior = history.slice(Math.max(0, entryIndex - 20), entryIndex);
    const tradingValue =
      prior.length === 20
        ? prior.reduce((sum, bar) => sum + (bar.tradingValue ?? 0), 0) / 20
        : null;
    if (tradingValue == null) {
      skip('history');
      continue;
    }
    if (tradingValue < EVENT_STUDY.minTradingValue20) {
      skip('liquidity');
      continue;
    }
    // The calendar is the exchange's own; the index source misses a few of its
    // sessions, and an event touching one is dropped rather than re-dated.
    const indexOpen = calendar[entryAt].open;
    if (
      !positive(indexOpen) ||
      EVENT_STUDY.horizons.some(
        (horizon) => !positive(calendar[entryAt + horizon - 1].close),
      )
    ) {
      skip('index_missing');
      continue;
    }
    const abnormal = {};
    const raw = {};
    let delisted = false;
    for (const horizon of EVENT_STUDY.horizons) {
      const exitDate = calendar[entryAt + horizon - 1].date;
      const last = lastAtOrBefore(history, exitDate);
      const exitBar = history[last];
      if (exitBar.date !== exitDate) delisted = true;
      const stock = exitBar.adjustedClose / entry.adjustedOpen - 1;
      const index = calendar[entryAt + horizon - 1].close / indexOpen - 1;
      raw[horizon] = stock;
      abnormal[horizon] = stock - index;
    }
    events.push({
      category,
      rceptNo: filing.rceptNo,
      stockCode: filing.stockCode,
      corpName: filing.corpName,
      rceptDt: filing.rceptDt,
      entryDate,
      year: entryDate.slice(0, 4),
      market,
      raw,
      abnormal,
      stoppedTrading: delisted,
    });
  }
  return { events, excluded };
}

const mean = (values) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : null;

/** Mean and its standard error clustered by entry date. */
export function clusteredMean(values, clusters) {
  const average = mean(values);
  if (values.length < 2)
    return { mean: average, se: null, t: null, clusters: 0 };
  const sums = new Map();
  values.forEach((value, index) =>
    sums.set(
      clusters[index],
      (sums.get(clusters[index]) ?? 0) + value - average,
    ),
  );
  const count = sums.size;
  if (count < 2) return { mean: average, se: null, t: null, clusters: count };
  const variance =
    ((count / (count - 1)) *
      [...sums.values()].reduce((sum, value) => sum + value * value, 0)) /
    (values.length * values.length);
  const se = Math.sqrt(variance);
  return {
    mean: average,
    se,
    t: se > 0 ? average / se : null,
    clusters: count,
  };
}

function concentration(events, horizon) {
  const bySymbol = new Map();
  let gross = 0;
  for (const event of events) {
    const value = event.abnormal[horizon];
    if (!(value > 0)) continue;
    gross += value;
    bySymbol.set(event.stockCode, (bySymbol.get(event.stockCode) ?? 0) + value);
  }
  if (!(gross > 0)) return { topSymbol: null, topShare: null };
  const [topSymbol, top] = [...bySymbol].sort((a, b) => b[1] - a[1])[0];
  return { topSymbol, topShare: top / gross };
}

/**
 * One category's figures and both verdicts, exactly as the pre-registration
 * states them. `years` are the calendar years that must each hold the sign.
 */
export function summarizeCategory(allEvents, category, { years }) {
  const horizon = EVENT_STUDY.primaryHorizon;
  const cost = EVENT_STUDY.roundTripCost;
  const rows = allEvents.filter((event) => event.category === category);
  const entered = rows.filter((event) => !event.untradable);
  const values = entered.map((event) => event.abnormal[horizon]);
  const clusters = entered.map((event) => event.entryDate);
  const gross = clusteredMean(values, clusters);
  const net = clusteredMean(
    values.map((value) => value - cost),
    clusters,
  );
  const byYear = Object.fromEntries(
    years.map((year) => [
      year,
      mean(
        entered
          .filter((event) => event.year === year)
          .map((event) => event.abnormal[horizon]),
      ),
    ]),
  );
  const horizons = Object.fromEntries(
    EVENT_STUDY.horizons.map((h) => [
      h,
      clusteredMean(
        entered.map((event) => event.abnormal[h]),
        clusters,
      ),
    ]),
  );
  const { topSymbol, topShare } = concentration(entered, horizon);
  const netDouble = gross.mean == null ? null : gross.mean - 2 * cost;
  const buyChecks = {
    events: entered.length >= EVENT_STUDY.buyMinEvents,
    netPositive: net.mean > 0 && net.t >= EVENT_STUDY.tThreshold,
    everyYear: years.every(
      (year) => byYear[year] != null && byYear[year] - cost > 0,
    ),
    doubleCost: netDouble > 0,
    concentration: topShare != null && topShare < EVENT_STUDY.maxTopSymbolShare,
  };
  const riskChecks = {
    events: entered.length >= EVENT_STUDY.riskMinEvents,
    grossNegative: gross.mean < 0 && gross.t <= -EVENT_STUDY.tThreshold,
    everyYear: years.every((year) => byYear[year] != null && byYear[year] < 0),
  };
  return {
    category,
    control: EVENT_STUDY.controls.includes(category),
    events: rows.length,
    entered: entered.length,
    untradable: rows.length - entered.length,
    stoppedTrading: entered.filter((event) => event.stoppedTrading).length,
    gross,
    net,
    netDouble,
    byYear,
    horizons,
    topSymbol,
    topShare,
    buyChecks,
    riskChecks,
    buyPass:
      !EVENT_STUDY.controls.includes(category) &&
      Object.values(buyChecks).every(Boolean),
    riskPass:
      !EVENT_STUDY.controls.includes(category) &&
      Object.values(riskChecks).every(Boolean),
  };
}
