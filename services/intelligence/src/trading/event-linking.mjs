const CORPORATE_SUFFIX =
  /(?:,?\s+(?:incorporated|inc|corporation|corp|limited|ltd|plc|company|co|holdings|group))+\.?$/i;
const GENERIC_BRAND_WORDS = new Set([
  'american',
  'first',
  'global',
  'international',
  'new',
  'united',
]);

const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');

const latinPhrase = (value) => /^[a-z0-9 ]+$/.test(value);
const usableAlias = (value) =>
  value &&
  (latinPhrase(value)
    ? value.replaceAll(' ', '').length >= 4
    : value.length >= 2);

function aliases(name) {
  const raw = String(name ?? '')
    .normalize('NFKC')
    .trim();
  if (!raw) return [];
  const securityBase = raw.split(/\s+-\s+/)[0].trim();
  const companyBase = securityBase.replace(CORPORATE_SUFFIX, '').trim();
  const normalized = [raw, securityBase, companyBase].map(normalize);
  const words = normalize(companyBase).split(' ').filter(Boolean);
  if (
    words.length === 2 &&
    words[0].length >= 5 &&
    !GENERIC_BRAND_WORDS.has(words[0])
  )
    normalized.push(words[0]);
  return [...new Set(normalized.filter(usableAlias))].sort(
    (a, b) => b.length - a.length,
  );
}

function containsPhrase(title, alias) {
  if (!latinPhrase(alias)) return normalize(title).includes(alias);
  const haystack = ` ${normalize(title)} `;
  return haystack.includes(` ${alias} `);
}

function hasExplicitTicker(title, symbol) {
  const ticker = String(symbol ?? '')
    .split('.')[0]
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9]{3,6}$/.test(ticker)) return false;
  const escaped = ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?:\\$${escaped}\\b|\\(${escaped}\\)|(?:NASDAQ|NYSE|AMEX)\\s*:\\s*${escaped}\\b)`,
  ).test(String(title ?? '').toUpperCase());
}

/**
 * Links an already collected metadata item to one instrument without semantic
 * guessing. A direct stock code wins; otherwise require a whole company-name
 * phrase or an explicit ticker notation such as $NVDA or (NVDA).
 */
export function marketItemMatchBasis(item, instrument) {
  if (item?.symbol && item.symbol === instrument?.symbol) return 'ticker-tag';
  const itemStockCode = String(item?.stockCode ?? '').trim();
  const instrumentStockCode = String(instrument?.stockCode ?? '').trim();
  if (
    itemStockCode &&
    instrumentStockCode &&
    itemStockCode === instrumentStockCode
  )
    return 'stock-code';
  const title = String(item?.title ?? '').trim();
  if (!title) return null;
  if (aliases(instrument?.name).some((alias) => containsPhrase(title, alias)))
    return 'company-name';
  if (hasExplicitTicker(title, instrument?.symbol)) return 'ticker-tag';
  return null;
}
