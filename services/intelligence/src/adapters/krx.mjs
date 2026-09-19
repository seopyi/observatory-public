import { compactObject, nullableText, plainText } from '../lib/text.mjs';

const normalizeNumber = (value) => String(value ?? '').replaceAll(',', '').trim();

export function parseKrxIndex(body) {
  const payload = JSON.parse(body);
  const rows = Array.isArray(payload?.OutBlock_1)
    ? payload.OutBlock_1
    : Array.isArray(payload?.data)
      ? payload.data
      : [];
  const metrics = rows
    .map((row) => {
      const date = plainText(row?.BAS_DD ?? row?.basDd, 20);
      const name = plainText(row?.IDX_NM ?? row?.idxNm, 100);
      const close = normalizeNumber(row?.CLSPRC_IDX ?? row?.close);
      if (!/^\d{8}$/.test(date) || !name || !/^-?\d+(?:\.\d+)?$/.test(close)) return null;
      const observedAt = new Date(
        `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T15:30:00+09:00`,
      ).toISOString();
      const key = `krx_${name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_')}`;
      return {
        key,
        label: `${name} closing index`,
        numericValue: close,
        unit: 'index points',
        observedAt,
        metadata: compactObject({
          change: nullableText(row.CMPPREVDD_IDX, 40),
          changeRate: nullableText(row.FLUC_RT, 40),
          marketCap: nullableText(row.MKTCAP, 80),
        }),
      };
    })
    .filter(Boolean);
  if (rows.length > 0 && metrics.length === 0) {
    throw new Error('KRX response rows did not match the configured index dataset.');
  }
  return { items: [], events: [], metrics };
}
