import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { withTransaction } from '../db.mjs';
import { decodeDartDocument } from './dart-event-facts.mjs';
import { readCollectionUniverse } from './collection-universe.mjs';

export const EARNINGS_PROVIDERS = Object.freeze({
  calendar: 'nasdaq-earnings-calendar',
  usForecast: 'nasdaq-earnings-forecast',
  krForecast: 'naver-earnings-forecast',
  krCalendar: 'dart-earnings-calendar',
});
const months = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
const number = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '')
    .trim()
    .replaceAll(',', '')
    .replace(/^\$/, '');
  return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
};
function periodMonth(value) {
  const match = /^(\w{3})[ /](\d{4})$/.exec(String(value ?? '').trim());
  const month = match && months.indexOf(match[1].toLowerCase());
  return match && month >= 0
    ? `${match[2]}-${String(month + 1).padStart(2, '0')}`
    : null;
}
function calendarDate(year, month, day, timeZone) {
  const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
    throw new Error('invalid_calendar_date');
  // A date-only value anchors the beginning of its own local day.
  let guess = Date.parse(`${date}T00:00:00Z`);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(
      formatter
        .formatToParts(new Date(guess))
        .filter((p) => p.type !== 'literal')
        .map((p) => [p.type, Number(p.value)]),
    );
    guess +=
      Date.parse(`${date}T00:00:00Z`) -
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
      );
  }
  return { date, startsAt: new Date(guess).toISOString() };
}
function nasdaqData(body, symbol, field) {
  const payload = typeof body === 'string' ? JSON.parse(body) : body;
  if (
    payload.status?.rCode !== 200 ||
    !payload.data ||
    !(field in payload.data)
  )
    throw new Error('invalid_nasdaq_schema');
  const claimed = payload.data.symbol ?? payload.data.heading?.split(' ')[0];
  if (String(claimed ?? '').toUpperCase() !== symbol)
    throw new Error('earnings_symbol_mismatch');
  return payload.data;
}

export function parseNasdaqEarningsDate(body, symbol) {
  const data = nasdaqData(body, symbol, 'reportText');
  const text = String(data.reportText ?? '');
  const match = /report earnings on\s+(\d{2})\/(\d{2})\/(\d{4})/i.exec(text);
  if (!match) {
    if (
      text &&
      !/not available|no data|not scheduled|hasn't provided|report earnings on\s+TBA/i.test(
        text,
      )
    )
      throw new Error('unknown_nasdaq_date_format');
    return {
      status: 'no-data',
      startsAt: null,
      date: null,
      forecasts: [],
      reason: /TBA/i.test(text)
        ? '본문 발표일 미정 · 다른 표시 날짜로 확정하지 않음'
        : '공개 공급자에 실적 날짜 없음',
    };
  }
  const value = calendarDate(
    Number(match[3]),
    Number(match[1]),
    Number(match[2]),
    'America/New_York',
  );
  // Nasdaq explicitly describes this date as an algorithmic estimate. It must
  // never become a company-confirmed time, even when the feed says "announcement".
  return {
    ...value,
    status: 'observed',
    title: `${symbol} 실적 발표 · 공급자 예상 날짜`,
    timeCertainty: 'provider-estimated',
    provider: 'Nasdaq / Zacks Investment Research',
    sourceUrl: `https://www.nasdaq.com/market-activity/stocks/${symbol.toLowerCase()}/earnings`,
    forecasts: [],
    evidence: text.slice(0, 1000),
  };
}

export function parseNasdaqEarningsForecast(body, symbol) {
  const data = nasdaqData(body, symbol, 'quarterlyForecast');
  const rows = data.quarterlyForecast?.rows;
  if (rows == null)
    return {
      status: 'no-data',
      forecasts: [],
      reason: '공개 공급자에 분기 예상치 없음',
    };
  if (!Array.isArray(rows) || rows.length > 20)
    throw new Error('invalid_nasdaq_forecasts');
  const forecasts = rows.flatMap((row) => {
    const period = periodMonth(row.fiscalEnd),
      value = number(row.consensusEPSForecast),
      analysts = number(row.noOfEstimates);
    if (value === null) return [];
    if (!period || !(analysts > 0))
      throw new Error('invalid_forecast_period_or_count');
    return [
      {
        metric: 'eps',
        periodLabel: row.fiscalEnd,
        periodEndMonth: period,
        value,
        unit: 'USD/share',
        analysts,
        scope: 'unknown',
        accountingBasis: 'unknown',
        comparisonEligible: false,
        reason: '정확한 분기 시작·종료일과 GAAP/조정 기준·연결 범위 확인 필요',
      },
    ];
  });
  return {
    status: forecasts.length ? 'observed' : 'no-data',
    provider: 'Nasdaq / Zacks Investment Research',
    sourceUrl: `https://www.nasdaq.com/market-activity/stocks/${symbol.toLowerCase()}/earnings`,
    publishedAt: null,
    asOf: null,
    forecasts,
  };
}

export function parseNaverEarningsForecast(body, symbol) {
  const data = typeof body === 'string' ? JSON.parse(body) : body;
  const code = symbol.split('.')[0];
  if (
    data.itemCode !== code ||
    data.financePeriodType !== 'quarter' ||
    !Array.isArray(data.financeInfo?.trTitleList) ||
    !Array.isArray(data.financeInfo?.rowList)
  )
    throw new Error('invalid_naver_forecasts');
  const definitions = {
    매출액: 'revenue',
    영업이익: 'operating_income',
    EPS: 'eps',
  };
  const forecasts = data.financeInfo.trTitleList
    .filter((column) => column.isConsensus === 'Y')
    .flatMap((column) => {
      if (!/^\d{4}(?:0[1-9]|1[0-2])$/.test(column.key))
        throw new Error('invalid_forecast_period');
      return data.financeInfo.rowList.flatMap((row) => {
        const metric = definitions[row.title],
          value = number(row.columns?.[column.key]?.value);
        if (!metric || value === null) return [];
        // The JSON does not declare a monetary scale or consolidation basis.
        // Keep original units until a cited provider schema establishes them.
        return [
          {
            metric,
            periodLabel: column.title,
            periodEndMonth: `${column.key.slice(0, 4)}-${column.key.slice(4)}`,
            value,
            unit: 'provider-unit',
            scope: 'unknown',
            accountingBasis: 'unknown',
            comparisonEligible: false,
            reason: '원문 단위·연결 범위·정확한 분기 기간 확인 필요',
          },
        ];
      });
    });
  return {
    status: forecasts.length ? 'observed' : 'no-data',
    provider: 'Npay 증권 공개 분기 예상치',
    sourceUrl: `https://stock.naver.com/domestic/stock/${code}/analysis`,
    publishedAt: null,
    asOf: null,
    forecasts,
  };
}

export function parseDartEarningsSchedule(
  xml,
  { symbol, sourceUrl, now = Date.now() },
) {
  if (
    !/^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d+$/.test(
      sourceUrl,
    )
  )
    throw new Error('invalid_dart_original');
  const $ = load(xml);
  const rows = $('tr')
    .toArray()
    .map((row) =>
      $(row)
        .children('td,th,te')
        .toArray()
        .map((cell) => $(cell).text().replace(/\s+/g, ' ').trim()),
    );
  const purpose = rows
    .filter((cells) =>
      cells.some((cell) =>
        /목적|주요설명회내용/.test(cell.replaceAll(' ', '')),
      ),
    )
    .map((cells) => cells.join(' '))
    .join(' ');
  if (
    !/(?:분기|반기|연간|결산).*(?:실적|경영성과)|(?:실적|경영성과).*발표/.test(
      purpose,
    )
  )
    return null;
  const dates = rows
    .filter((cells) =>
      cells.some((cell) =>
        /^(?:\d+\.)?(?:일시|일자|날짜)$/.test(cell.replaceAll(' ', '')),
      ),
    )
    .flatMap((cells) => [
      ...cells
        .join(' ')
        .matchAll(/(20\d{2})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})(?:일)?/g),
    ]);
  if (dates.length !== 1) return null;
  const local = calendarDate(
    Number(dates[0][1]),
    Number(dates[0][2]),
    Number(dates[0][3]),
    'Asia/Seoul',
  );
  const times = rows
    .filter((cells) =>
      cells.some((cell) =>
        /^(?:\d+\.)?(?:시간|시각)$/.test(cell.replaceAll(' ', '')),
      ),
    )
    .flatMap((cells) => [
      ...cells
        .join(' ')
        .matchAll(/(?:^|\s)([01]?\d|2[0-3]):([0-5]\d)(?:\s|$)/g),
    ]);
  if (times.length > 1) return null;
  const startsAt = times.length
    ? new Date(
        Date.parse(
          `${local.date}T${times[0][1].padStart(2, '0')}:${times[0][2]}:00+09:00`,
        ),
      ).toISOString()
    : local.startsAt;
  if (
    Date.parse(startsAt) < now - 2 * 86400000 ||
    Date.parse(startsAt) > now + 365 * 86400000
  )
    return null;
  return {
    status: 'observed',
    title: `${symbol} 실적 발표 기업설명회`,
    date: local.date,
    startsAt,
    timeCertainty: times.length ? 'company-confirmed' : 'date-only',
    provider: 'OpenDART 기업설명회 원문',
    sourceUrl,
    forecasts: [],
    evidence: purpose.slice(0, 1000),
  };
}

export async function saveEarningsObservation(
  pool,
  { sourceId, symbol, kind, payload, knownAt },
) {
  const known = Date.parse(knownAt);
  if (
    !Object.values(EARNINGS_PROVIDERS).includes(sourceId) ||
    !/^[A-Z0-9.^-]{1,24}$/.test(symbol) ||
    !['schedule', 'forecast'].includes(kind) ||
    !Number.isFinite(known) ||
    !['observed', 'no-data'].includes(payload.status)
  )
    throw new Error('invalid_earnings_observation');
  const id = createHash('sha256')
    .update(JSON.stringify([sourceId, symbol, kind, knownAt, payload]))
    .digest('hex');
  return withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO market_earnings_observations (id,source_id,symbol,kind,payload,known_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (id) DO NOTHING`,
      [id, sourceId, symbol, kind, JSON.stringify(payload), new Date(known)],
    );
    await client.query(
      `INSERT INTO market_earnings_coverage (source_id,symbol,kind,status,reason,checked_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (source_id,symbol,kind) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,checked_at=EXCLUDED.checked_at WHERE market_earnings_coverage.checked_at<=EXCLUDED.checked_at`,
      [
        sourceId,
        symbol,
        kind,
        payload.status === 'observed' ? 'connected' : 'no-data',
        payload.reason ?? null,
        new Date(known),
      ],
    );
    return { id, knownAt: new Date(known).toISOString() };
  });
}

export async function earningsSymbols(pool, currency) {
  const state = await readCollectionUniverse(pool);
  const accounts = [state, ...Object.values(state?.comparisons ?? {})].filter(
    Boolean,
  );
  const rows = [
    ...(state?.instruments ?? []),
    ...accounts.flatMap((account) => [
      ...(account.positions ?? []),
      ...(account.pending ?? []),
    ]),
  ];
  return [
    ...new Set(
      rows.filter((row) => row.currency === currency).map((row) => row.symbol),
    ),
  ].filter((symbol) =>
    currency === 'USD'
      ? /^[A-Z][A-Z0-9.-]{0,15}$/.test(symbol)
      : /^\d{6}\.(?:KS|KQ)$/.test(symbol),
  );
}

export async function collectPublicEarnings(
  {
    pool,
    fetchPage,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  },
  { sourceId, currency, kind, parser, path },
) {
  const symbols = await earningsSymbols(pool, currency);
  let bytes = 0,
    failures = 0;
  for (const symbol of symbols) {
    try {
      const response = await fetchPage(path(symbol));
      bytes += response.bytes ?? 0;
      const payload = parser(response.body, symbol);
      await saveEarningsObservation(pool, {
        sourceId,
        symbol,
        kind,
        payload,
        knownAt: new Date(now()).toISOString(),
      });
    } catch (error) {
      failures++;
      await pool.query(
        `INSERT INTO market_earnings_coverage (source_id,symbol,kind,status,reason,checked_at) VALUES ($1,$2,$3,'unavailable',$4,$5) ON CONFLICT (source_id,symbol,kind) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,checked_at=EXCLUDED.checked_at WHERE market_earnings_coverage.checked_at<=EXCLUDED.checked_at`,
        [
          sourceId,
          symbol,
          kind,
          String(error?.code ?? 'provider_response_invalid').slice(0, 100),
          new Date(now()),
        ],
      );
    }
    // One serialized request per second. No retry burst or extra KIS requests.
    await sleep(1000);
  }
  if (failures)
    throw new Error(
      `earnings_provider_partial_failure:${failures}/${symbols.length}`,
    );
  return {
    response: { status: 200, bytes },
    parsed: { items: [], events: [], metrics: [] },
  };
}

export async function collectDartEarningsCalendar(
  { pool, fetchPage },
  { apiKey, now = Date.now },
) {
  const symbols = await earningsSymbols(pool, 'KRW');
  const codes = symbols.map((symbol) => symbol.slice(0, 6));
  const rows = (
    await pool.query(
      `SELECT BTRIM(fingerprint) id,external_id,canonical_url,metadata FROM intelligence_items WHERE source_id='opendart-disclosures' AND metadata->>'stockCode'=ANY($1::text[]) AND metadata->>'reportName' ~ '기업설명회' AND first_seen_at>NOW()-INTERVAL '30 days' AND NOT EXISTS (SELECT 1 FROM market_earnings_observations o WHERE o.source_id=$2 AND o.payload->>'filingId'=BTRIM(intelligence_items.fingerprint)) ORDER BY first_seen_at LIMIT 5`,
      [codes, EARNINGS_PROVIDERS.krCalendar],
    )
  ).rows;
  let bytes = 0;
  for (const row of rows) {
    const url = new URL('https://opendart.fss.or.kr/api/document.xml');
    url.searchParams.set('crtfc_key', apiKey);
    url.searchParams.set('rcept_no', row.external_id);
    const response = await fetchPage(url.toString(), {
      responseType: 'binary',
    });
    bytes += response.bytes ?? 0;
    const symbol = symbols.find((value) =>
      value.startsWith(row.metadata.stockCode + '.'),
    );
    const parsed = parseDartEarningsSchedule(
      decodeDartDocument(response.body),
      { symbol, sourceUrl: row.canonical_url, now: now() },
    );
    const payload = {
      ...(parsed ?? {
        status: 'no-data',
        startsAt: null,
        forecasts: [],
        reason: '명시된 실적 발표 날짜·시각을 추출할 수 없음',
      }),
      filingId: row.id,
    };
    await saveEarningsObservation(pool, {
      sourceId: EARNINGS_PROVIDERS.krCalendar,
      symbol,
      kind: 'schedule',
      payload,
      knownAt: new Date(now()).toISOString(),
    });
  }
  // A successful connection is distinct from having a published release date.
  // Unprocessed IR originals remain unknown rather than being counted as absent.
  await pool.query(
    `WITH targets AS (SELECT unnest($1::text[]) symbol), flags AS (
    SELECT t.symbol,
      EXISTS (SELECT 1 FROM intelligence_items i WHERE i.source_id='opendart-disclosures' AND i.metadata->>'stockCode'=split_part(t.symbol,'.',1) AND i.metadata->>'reportName' ~ '기업설명회' AND i.first_seen_at>$3::timestamptz-INTERVAL '30 days' AND NOT EXISTS (SELECT 1 FROM market_earnings_observations o WHERE o.source_id=$2 AND o.payload->>'filingId'=BTRIM(i.fingerprint))) pending,
      EXISTS (SELECT 1 FROM market_earnings_observations o WHERE o.source_id=$2 AND o.symbol=t.symbol AND o.payload->>'status'='observed' AND (o.payload->>'startsAt')::timestamptz>$3) published
    FROM targets t)
    INSERT INTO market_earnings_coverage (source_id,symbol,kind,status,reason,checked_at)
    SELECT $2,symbol,'schedule',CASE WHEN pending THEN 'unavailable' WHEN published THEN 'connected' ELSE 'no-data' END,CASE WHEN pending THEN '기업설명회 원문 확인 대기' WHEN published THEN NULL ELSE '수집된 공시에 명시된 향후 실적 발표 일정 없음' END,$3 FROM flags
    ON CONFLICT (source_id,symbol,kind) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,checked_at=EXCLUDED.checked_at WHERE market_earnings_coverage.checked_at<=EXCLUDED.checked_at`,
    [symbols, EARNINGS_PROVIDERS.krCalendar, new Date(now())],
  );
  return {
    response: { status: 200, bytes },
    parsed: { items: [], events: [], metrics: [] },
  };
}
