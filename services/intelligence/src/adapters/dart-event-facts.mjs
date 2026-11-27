import { load } from 'cheerio';
import { unzipSync, strFromU8 } from 'fflate';
import { createHash } from 'node:crypto';
import { fetchWithPolicy } from '../lib/http-client.mjs';
import { saveEventEvidence } from '../trading/event-intelligence-store.mjs';
import { proposeEventFacts } from './event-ai-extraction.mjs';
import { readCollectionUniverse } from './collection-universe.mjs';

export const DART_FACT_PARSER_VERSION = 'dart-facts-v2';

const clean = (text) => String(text).replace(/\s+/g, '').trim();
function number(text) {
  const value = clean(text).replaceAll(',', '');
  return /^\(?-?\d+(?:\.\d+)?\)?$/.test(value)
    ? Number(value.replace(/[()]/g, '')) * (value.startsWith('(') ? -1 : 1)
    : null;
}

/** Deliberately narrow: extract only unambiguous rows with explicit units.
 * Dates, quarter/YTD selection, and missing monetary units are never guessed. */
export function extractDartEventFacts(xml, { eventId, publishedAt, url }) {
  const $ = load(xml);
  const rows = $('tr')
    .toArray()
    .map((row) =>
      $(row)
        .children('td,th,te')
        .toArray()
        .map((cell) => $(cell).text().replace(/\s+/g, ' ').trim()),
    );
  const definitions = {
    contract_value: {
      labels: [/^(?:2\.(?:계약내역)?)?계약금액\(원\)$/],
      unit: 'KRW',
    },
    annual_revenue: { labels: [/^최근매출액\(원\)$/], unit: 'KRW' },
    existing_shares: {
      labels: [/^(?:2\.)?증자전발행주식총수(?:보통주식)?\(주\)$/],
      unit: 'shares',
    },
    new_shares: {
      labels: [
        /^(?:1\.)?신주의종류와수.*보통주식\(주\)$/,
        /^신주발행주식수\(주\)$/,
      ],
      unit: 'shares',
    },
  };
  const facts = [];
  for (const [metric, definition] of Object.entries(definitions)) {
    const matches = rows.flatMap((cells) => {
      const label = clean(
        cells.filter((cell) => number(cell) === null).join(''),
      );
      if (!definition.labels.some((pattern) => pattern.test(label))) return [];
      const values = cells
        .slice(1)
        .map(number)
        .filter((value) => value !== null);
      return values.length === 1
        ? [{ value: values[0], evidence: cells.join(' | ').slice(0, 1200) }]
        : [];
    });
    if (matches.length !== 1) continue;
    facts.push({
      metric,
      ...matches[0],
      role: 'actual',
      unit: definition.unit,
      period: eventId,
      scope: 'as-reported',
      publishedAt,
      asOf: publishedAt,
      sourceUrl: url,
      provider: 'OpenDART 공시 원본',
      method: 'official-api',
      timestampCertainty: 'date-only',
    });
  }
  // Earnings rows are accepted only if the table explicitly gives the exact
  // period, the current column, the currency multiplier, and reporting scope.
  for (const table of $('table').toArray()) {
    const tableText = $(table).text();
    const scope = /연결/.test(tableText)
      ? 'consolidated'
      : /별도/.test(tableText)
        ? 'standalone'
        : null;
    const units = tableText.match(/단위\s*[:：]\s*(백만원|천원|원)/);
    if (!scope || !units) continue;
    const multiplier =
      units[1] === '백만원' ? 1_000_000 : units[1] === '천원' ? 1000 : 1;
    const tableRows = $(table)
      .find('tr')
      .toArray()
      .map((row) =>
        $(row)
          .children('td,th,te')
          .toArray()
          .map((cell) => $(cell).text().trim()),
      );
    const header = tableRows.find((cells) =>
      cells.some((cell) => /당기실적|당해사업연도/.test(cell)),
    );
    if (!header) continue;
    const currentColumn = header.findIndex((cell) =>
      /당기실적|당해사업연도/.test(cell),
    );
    const dates = header[currentColumn].match(
      /(20\d{2})[./-](\d{2})[./-](\d{2})\s*[~～]\s*(20\d{2})[./-](\d{2})[./-](\d{2})/,
    );
    if (!dates) continue;
    const period = `${dates[1]}-${dates[2]}-${dates[3]}/${dates[4]}-${dates[5]}-${dates[6]}`;
    for (const [metric, label] of [
      ['revenue', '매출액'],
      ['operating_income', '영업이익'],
    ]) {
      const matches = tableRows.filter(
        (cells) =>
          clean(cells[0] ?? '') === label && cells.length === header.length,
      );
      if (matches.length !== 1 || currentColumn <= 0) continue;
      const value = number(matches[0][currentColumn]);
      if (value === null) continue;
      facts.push({
        metric,
        value: value * multiplier,
        role: 'actual',
        unit: 'KRW',
        period,
        scope,
        publishedAt,
        asOf: publishedAt,
        sourceUrl: url,
        evidence: `${period}; 단위 ${units[1]}; ${matches[0].join(' | ')}`,
        provider: 'OpenDART 공시 원본',
        method: 'official-api',
        timestampCertainty: 'date-only',
      });
    }
  }
  // Conflicting extractions need review; never choose the more attractive one.
  return facts.filter(
    (fact, index) =>
      facts.findIndex(
        (other) => other.metric === fact.metric && other.period === fact.period,
      ) === index &&
      !facts.some(
        (other) =>
          other.metric === fact.metric &&
          other.period === fact.period &&
          other.value !== fact.value,
      ),
  );
}

export function decodeDartDocument(binary) {
  if (binary[0] !== 0x50 || binary[1] !== 0x4b)
    throw new Error('OpenDART document did not return a ZIP');
  // Bound uncompressed size using central-directory sizes before inflate.
  const view = new DataView(
    binary.buffer,
    binary.byteOffset,
    binary.byteLength,
  );
  let uncompressed = 0;
  for (let offset = 0; offset + 46 <= binary.length; offset++) {
    if (view.getUint32(offset, true) !== 0x02014b50) continue;
    uncompressed += view.getUint32(offset + 24, true);
    if (uncompressed > 20 * 1024 * 1024)
      throw new Error('OpenDART uncompressed document is too large');
    offset +=
      45 +
      view.getUint16(offset + 28, true) +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true);
  }
  if (!uncompressed) throw new Error('OpenDART ZIP directory is missing');
  const files = unzipSync(binary);
  return Object.entries(files)
    .filter(([name]) => /\.xml$/i.test(name))
    .map(([, bytes]) => strFromU8(bytes))
    .join('\n');
}

export async function refreshDartEventFacts(
  pool,
  config,
  { apiKey = process.env.DART_API_KEY, fetchDocument = fetchWithPolicy } = {},
) {
  if (!apiKey) return { checked: 0, extracted: 0 };
  const state = await readCollectionUniverse(pool);
  const instruments = state?.instruments ?? [];
  const codes = instruments.map((item) => item.stockCode).filter(Boolean);
  if (!codes.length) return { checked: 0, extracted: 0 };
  const result = await pool.query(
    `SELECT i.fingerprint,i.external_id,i.metadata,i.canonical_url,i.published_at
    FROM intelligence_items i LEFT JOIN market_event_extractions x ON x.item_id=BTRIM(i.fingerprint)
    WHERE i.source_id='opendart-disclosures' AND i.metadata->>'stockCode'=ANY($1::text[])
    AND i.first_seen_at > NOW() - INTERVAL '7 days'
    AND (i.metadata->>'reportName' ~ '영업실적|매출액|공급계약|증자결정')
    AND (x.item_id IS NULL OR x.parser_version <> $2 OR (x.status='error' AND x.checked_at < NOW() - INTERVAL '6 hours'))
    ORDER BY i.first_seen_at DESC LIMIT 3`,
    [codes, DART_FACT_PARSER_VERSION],
  );
  let extracted = 0;
  for (const row of result.rows) {
    let status = 'error',
      digest = null;
    let proposals = [];
    try {
      const url = new URL('https://opendart.fss.or.kr/api/document.xml');
      url.searchParams.set('crtfc_key', apiKey);
      url.searchParams.set('rcept_no', row.external_id);
      const response = await fetchDocument(url.toString(), {
        userAgent: config.userAgent,
        timeoutMs: config.fetchTimeoutMs,
        retries: 0,
        responseType: 'binary',
        maxBytes: 6 * 1024 * 1024,
      });
      const xml = decodeDartDocument(response.body);
      digest = createHash('sha256').update(xml).digest('hex');
      const facts = extractDartEventFacts(xml, {
        eventId: row.external_id,
        publishedAt: new Date(row.published_at).toISOString(),
        url: row.canonical_url,
      });
      status = facts.length ? 'extracted' : 'requires_review';
      if (!facts.length)
        proposals = await proposeEventFacts(load(xml).text(), {
          publishedAt: new Date(row.published_at).toISOString(),
          url: row.canonical_url,
        });
      if (facts.length) {
        const symbol = instruments.find(
          (item) => item.stockCode === row.metadata.stockCode,
        )?.symbol;
        await saveEventEvidence(pool, {
          symbol,
          eventId: row.fingerprint.trim(),
          kind: 'facts',
          facts,
        });
        extracted++;
      }
    } catch {
      /* API errors are recorded without keys or document contents. */
    }
    await pool.query(
      `INSERT INTO market_event_extractions (item_id,status,document_hash,proposals,checked_at,parser_version)
      VALUES ($1,$2,$3,$4::jsonb,NOW(),$5) ON CONFLICT (item_id) DO UPDATE
      SET status=EXCLUDED.status,document_hash=EXCLUDED.document_hash,proposals=EXCLUDED.proposals,checked_at=EXCLUDED.checked_at,parser_version=EXCLUDED.parser_version`,
      [
        row.fingerprint.trim(),
        status,
        digest,
        JSON.stringify(proposals),
        DART_FACT_PARSER_VERSION,
      ],
    );
  }
  return { checked: result.rows.length, extracted };
}
