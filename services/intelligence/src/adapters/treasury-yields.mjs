import { compactObject } from '../lib/text.mjs';

export function parseTreasuryYields(body) {
  const entries = [...String(body).matchAll(/<entry\b[\s\S]*?<\/entry>/gi)];
  const rows = entries
    .map(([entry]) => {
      const date = entry.match(
        /<d:NEW_DATE\b[^>]*>(\d{4}-\d{2}-\d{2})T[^<]*<\/d:NEW_DATE>/i,
      )?.[1];
      const value = entry.match(
        /<d:BC_10YEAR\b[^>]*>(-?\d+(?:\.\d+)?)<\/d:BC_10YEAR>/i,
      )?.[1];
      return { date, value };
    })
    .filter((row) => row.date && row.value)
    .slice(-260);

  if (!rows.length) {
    throw new Error('Treasury yield feed did not contain 10-year values.');
  }
  return {
    items: [],
    events: [],
    metrics: rows.map((row) => ({
      key: 'market_us_10y_yield',
      label: 'U.S. 10-Year Treasury Yield',
      numericValue: row.value,
      unit: '%',
      observedAt: `${row.date}T00:00:00.000Z`,
      metadata: compactObject({
        provider: 'U.S. Treasury',
        group: 'market',
        country: 'US',
        calculation: 'level',
        seriesId: 'BC_10YEAR',
      }),
    })),
  };
}
