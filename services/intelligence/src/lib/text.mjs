const ENTITY_MAP = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

export function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

export function scalarText(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(scalarText).filter(Boolean).join(' ');
  }
  if (typeof value === 'object') {
    return scalarText(value['#text'] ?? value.__cdata ?? value.value ?? '');
  }
  return '';
}

export function decodeEntities(input) {
  return String(input ?? '').replace(
    /&(#x?[\da-f]+|[a-z]+);/gi,
    (whole, entity) => {
      if (entity[0] === '#') {
        const hexadecimal = entity[1]?.toLowerCase() === 'x';
        const value = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
        if (Number.isInteger(value) && value > 0 && value <= 0x10ffff) {
          return String.fromCodePoint(value);
        }
        return whole;
      }
      return ENTITY_MAP.get(entity.toLowerCase()) ?? whole;
    },
  );
}

export function plainText(input, maxLength = 1_200) {
  const text = decodeEntities(scalarText(input))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function nullableText(input, maxLength = 1_200) {
  const result = plainText(input, maxLength);
  return result || null;
}

export function isoDate(value) {
  if (value == null || value === '') return null;
  const normalized = scalarText(value).trim();
  const date =
    value instanceof Date
      ? value
      : /^\d{4}-\d{2}-\d{2}$/.test(normalized)
        ? new Date(`${normalized}T00:00:00.000Z`)
        : new Date(normalized);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function compactObject(input) {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => {
      if (value == null || value === '') return false;
      if (Array.isArray(value)) return value.length > 0;
      return true;
    }),
  );
}
