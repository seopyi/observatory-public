import { compactObject, isoDate, nullableText } from '../lib/text.mjs';

export function parseFiscalDebt(body) {
  const payload = JSON.parse(body);
  const row = Array.isArray(payload?.data) ? payload.data[0] : null;
  const value = String(row?.tot_pub_debt_out_amt ?? '');
  const observedAt = isoDate(
    /^\d{4}-\d{2}-\d{2}$/.test(row?.record_date ?? '')
      ? `${row.record_date}T00:00:00.000Z`
      : row?.record_date,
  );
  if (!observedAt || !/^-?\d+(?:\.\d+)?$/.test(value)) {
    throw new Error('Fiscal Data response did not contain a current debt value.');
  }
  return {
    items: [],
    events: [],
    metrics: [
      {
        key: 'us_total_public_debt',
        label: 'U.S. total public debt outstanding',
        numericValue: value,
        unit: 'USD',
        observedAt,
        metadata: compactObject({
          recordDate: row.record_date,
          sourceLineCode: nullableText(row.src_line_nbr, 40),
        }),
      },
    ],
  };
}
