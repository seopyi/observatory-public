const exactPriorities = new Map([
  ['market_sp500', 1],
  ['market_nasdaq_composite', 2],
  ['market_us_10y_yield', 3],
  ['market_usd_broad', 4],
  ['market_wti_spot', 5],
  ['ecb_eur_usd', 20],
  ['ecb_eur_krw', 21],
  ['us_total_public_debt', 22],
  ['ecb_eur_jpy', 23],
  ['ecb_eur_cny', 24],
]);

function metricPriority(row) {
  const key = String(row?.metric_key ?? '').toLowerCase();
  const searchable = `${key} ${String(row?.label ?? '').toLowerCase()}`;

  if (key.startsWith('krx_') && /(?:kospi|코스피)/u.test(searchable)) return 10;
  if (key.startsWith('krx_') && /(?:kosdaq|코스닥)/u.test(searchable))
    return 11;
  if (exactPriorities.has(key)) return exactPriorities.get(key);
  if (key.startsWith('krx_')) return 40;
  if (key.startsWith('ecb_eur_')) return 100;
  return 200;
}

export function prioritizeMetricRows(rows) {
  return rows
    .map((row, index) => ({ row, index, priority: metricPriority(row) }))
    .sort(
      (left, right) =>
        left.priority - right.priority || left.index - right.index,
    )
    .map(({ row }) => row);
}
