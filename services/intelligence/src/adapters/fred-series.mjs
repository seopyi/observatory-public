import { compactObject } from '../lib/text.mjs';

function validNumber(value) {
  const normalized = String(value ?? '').trim();
  return /^-?\d+(?:\.\d+)?$/.test(normalized) ? normalized : null;
}

export function parseFredSeries(
  body,
  {
    seriesId,
    metricKey,
    label,
    unit,
    group = 'macro',
    country = 'US',
    calculation = 'level',
    maxRows = 420,
  },
) {
  const lines = String(body).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error(`FRED ${seriesId} CSV was empty.`);

  const headers = lines[0].split(',').map((value) => value.trim());
  const dateIndex = headers.findIndex((value) =>
    /^(?:date|observation_date)$/i.test(value),
  );
  const valueIndex = headers.findIndex(
    (value, index) => index !== dateIndex && value.toUpperCase() === seriesId,
  );
  if (dateIndex < 0 || valueIndex < 0) {
    throw new Error(`FRED ${seriesId} CSV columns were not recognized.`);
  }

  const rows = lines
    .slice(1)
    .map((line) => line.split(','))
    .map((columns) => ({
      date: String(columns[dateIndex] ?? '').trim(),
      value: validNumber(columns[valueIndex]),
    }))
    .filter(
      (row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.value !== null,
    )
    .slice(-maxRows);

  if (!rows.length) throw new Error(`FRED ${seriesId} CSV had no valid values.`);
  return {
    items: [],
    events: [],
    metrics: rows.map((row) => ({
      key: metricKey,
      label,
      numericValue: row.value,
      unit,
      observedAt: `${row.date}T00:00:00.000Z`,
      metadata: compactObject({
        provider: 'FRED',
        seriesId,
        group,
        country,
        calculation,
      }),
    })),
  };
}
