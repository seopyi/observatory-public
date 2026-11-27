import { withTransaction } from '../db.mjs';
import {
  eventFingerprint,
  safeEventUrl,
  validateEventFact,
} from './event-intelligence.mjs';

const instant = (value) =>
  value instanceof Date ? value.toISOString() : value;

export function validateEventEvidence(input, now = Date.now()) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !/^[A-Z0-9.^-]{1,24}$/.test(input.symbol ?? '') ||
    typeof input.eventId !== 'string' ||
    !/^[\w.:-]{1,150}$/.test(input.eventId) ||
    !['facts', 'schedule'].includes(input.kind)
  )
    throw new Error('종목·사건 식별자·근거 종류가 필요합니다.');
  let payload;
  if (input.kind === 'facts') {
    if (
      !Array.isArray(input.facts) ||
      !input.facts.length ||
      input.facts.length > 20
    )
      throw new Error('1~20개의 수치 근거가 필요합니다.');
    payload = {
      facts: input.facts.map((fact) => validateEventFact(fact, now)),
    };
  } else {
    const start = Date.parse(input.startsAt ?? '');
    const published = Date.parse(input.publishedAt ?? '');
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(published) ||
      published > now ||
      !safeEventUrl(input.sourceUrl) ||
      typeof input.title !== 'string' ||
      !input.title.trim() ||
      input.title.length > 500 ||
      !['official', 'company-confirmed', 'date-only'].includes(
        input.timeCertainty,
      )
    )
      throw new Error('발표 일정의 시각·출처·확정 수준을 확인해 주세요.');
    payload = {
      title: input.title,
      startsAt: new Date(start).toISOString(),
      category: 'earnings',
      sourceUrl: safeEventUrl(input.sourceUrl),
      publishedAt: new Date(published).toISOString(),
      timeCertainty: input.timeCertainty,
      firstSeenAt: new Date(now).toISOString(),
    };
  }
  const stable =
    input.kind === 'facts'
      ? payload.facts.map(({ knownAt: _knownAt, ...fact }) => fact)
      : { ...payload, firstSeenAt: undefined };
  return {
    id: eventFingerprint([input.symbol, input.eventId, input.kind, stable]),
    symbol: input.symbol,
    eventId: input.eventId,
    kind: input.kind,
    payload,
    knownAt: new Date(now).toISOString(),
  };
}

// Immutable versions; repeating an import retains its original observation time.
export async function saveEventEvidence(pool, input, now = Date.now()) {
  const row = validateEventEvidence(input, now);
  return withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO market_event_evidence (id,symbol,event_id,kind,payload,known_at)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (id) DO NOTHING`,
      [
        row.id,
        row.symbol,
        row.eventId,
        row.kind,
        JSON.stringify(row.payload),
        row.knownAt,
      ],
    );
    const result = await client.query(
      'SELECT id,known_at FROM market_event_evidence WHERE id=$1',
      [row.id],
    );
    return {
      id: result.rows[0].id,
      knownAt: instant(result.rows[0].known_at),
      accepted: true,
    };
  });
}

export async function readEventInputs(pool, symbols, now = Date.now()) {
  const [
    calendar,
    sources,
    evidence,
    stockCoverage,
    earningsSources,
    earningsCoverage,
    earningsObservations,
  ] = await Promise.all([
    pool.query(
      `SELECT e.fingerprint,e.title,e.starts_at,e.canonical_url,e.first_seen_at,e.metadata,e.source_id
      FROM intelligence_events e JOIN intelligence_sources s ON s.source_id=e.source_id
      WHERE s.enabled AND e.metadata->>'eventType'='economic'
      AND e.starts_at BETWEEN $1::timestamptz - INTERVAL '2 days' AND $1::timestamptz + INTERVAL '8 days'`,
      [new Date(now)],
    ),
    pool.query(`SELECT source_id,enabled,last_success_at,interval_seconds,consecutive_failures,status_reason
      FROM intelligence_sources WHERE source_id IN ('opendart-disclosures','sec-filings','fed-fomc-calendar','bea-economic-calendar','bok-calendar','kostat-calendar')
      OR (kind='economic-calendar' AND source_id NOT IN ('boj-calendar','ecb-calendar','nbs-calendar'))`),
    pool.query(
      `SELECT id,symbol,event_id,kind,payload,known_at FROM market_event_evidence
      WHERE symbol=ANY($1::text[]) AND known_at <= $2 AND known_at >= $2::timestamptz - INTERVAL '180 days'
      ORDER BY known_at DESC LIMIT 4000`,
      [symbols, new Date(now)],
    ),
    pool.query(
      'SELECT symbol,source_id,status,checked_at FROM market_event_coverage WHERE symbol=ANY($1::text[])',
      [symbols],
    ),
    pool.query(
      "SELECT source_id,name,enabled,last_success_at,interval_seconds FROM intelligence_sources WHERE kind='earnings-data'",
    ),
    pool.query(
      'SELECT * FROM market_earnings_coverage WHERE symbol=ANY($1::text[]) AND checked_at<=$2',
      [symbols, new Date(now)],
    ),
    pool.query(
      `SELECT DISTINCT ON (source_id,symbol,kind,COALESCE(payload->>'filingId','')) * FROM market_earnings_observations WHERE symbol=ANY($1::text[]) AND known_at<=$2 AND known_at>=$2::timestamptz-INTERVAL '180 days' ORDER BY source_id,symbol,kind,COALESCE(payload->>'filingId',''),known_at DESC`,
      [symbols, new Date(now)],
    ),
  ]);
  const calendarCountries = {
    'fed-fomc-calendar': 'US',
    'bea-economic-calendar': 'US',
    'bls-release-calendar': 'US',
    'bok-mpb-calendar': 'KR',
    'kostat-release-calendar': 'KR',
  };
  const coverage = sources.rows.flatMap((source) => {
    const countryCode =
      source.source_id === 'opendart-disclosures'
        ? 'KR'
        : source.source_id === 'sec-filings'
          ? 'US'
          : calendarCountries[source.source_id];
    if (!countryCode) return [];
    const success = Date.parse(source.last_success_at ?? '');
    const maxAge =
      source.source_id === 'opendart-disclosures'
        ? 15 * 60_000
        : source.source_id === 'sec-filings'
          ? 30 * 60_000
          : Math.max(86_400_000, Number(source.interval_seconds) * 2000);
    return [
      {
        sourceId: source.source_id,
        countryCode,
        role:
          source.source_id === 'opendart-disclosures' ||
          source.source_id === 'sec-filings'
            ? 'disclosure'
            : 'calendar',
        status:
          source.enabled &&
          Number.isFinite(success) &&
          success <= now &&
          now - success <= maxAge &&
          Number(source.consecutive_failures) === 0
            ? 'connected'
            : 'unavailable',
        checkedAt: Number.isFinite(success)
          ? new Date(success).toISOString()
          : null,
        reason: source.status_reason ?? null,
      },
    ];
  });
  for (const row of stockCoverage.rows) {
    const parent = coverage.find((source) => source.sourceId === row.source_id);
    const checked = Date.parse(row.checked_at ?? '');
    coverage.push({
      sourceId: row.source_id,
      symbol: row.symbol,
      countryCode: 'US',
      role: 'stock-disclosure',
      status:
        parent?.status === 'connected' &&
        row.status === 'connected' &&
        checked <= now &&
        now - checked <= 30 * 60_000
          ? 'connected'
          : 'unavailable',
      checkedAt: instant(row.checked_at),
    });
  }
  const schedules = calendar.rows.map((event) => ({
    id: event.fingerprint.trim(),
    title: event.title,
    startsAt: instant(event.starts_at),
    firstSeenAt: instant(event.first_seen_at),
    url: safeEventUrl(event.canonical_url),
    countryCode: event.metadata.countryCode,
    importance: event.metadata.importance,
    category: 'macro',
    timeCertainty: event.metadata.timeCertainty,
    sourceId: event.source_id,
  }));
  const facts = new Map();
  const scheduleVersions = new Map();
  for (const row of evidence.rows) {
    if (row.kind === 'facts') {
      const existing = facts.get(row.symbol) ?? [];
      existing.push(
        ...row.payload.facts.map((fact) => ({
          ...fact,
          eventId: row.event_id,
          knownAt: instant(row.known_at),
        })),
      );
      facts.set(row.symbol, existing);
    } else {
      const key = `${row.symbol}:${row.event_id}`;
      if (!scheduleVersions.has(key))
        scheduleVersions.set(key, {
          ...row.payload,
          id: row.id,
          symbol: row.symbol,
          url: row.payload.sourceUrl,
          firstSeenAt: instant(row.known_at),
        });
    }
  }
  schedules.push(...scheduleVersions.values());
  const earningsRows = earningsObservations.rows.map((row) => ({
    id: row.id,
    sourceId: row.source_id,
    symbol: row.symbol,
    kind: row.kind,
    knownAt: instant(row.known_at),
    ...row.payload,
  }));
  const feedCoverage = earningsCoverage.rows.map((row) => {
    const source = earningsSources.rows.find(
      (source) => source.source_id === row.source_id,
    );
    const checked = Date.parse(row.checked_at);
    const fresh =
      source?.enabled &&
      checked <= now &&
      now - checked <= Number(source.interval_seconds) * 2000;
    return {
      ...row,
      sourceId: row.source_id,
      checkedAt: instant(row.checked_at),
      status: fresh ? row.status : 'unavailable',
    };
  });
  const providers = earningsSources.rows.map((source) => {
    const rows = feedCoverage.filter(
      (row) => row.sourceId === source.source_id,
    );
    const success = Date.parse(source.last_success_at ?? '');
    const fresh =
      source.enabled &&
      success <= now &&
      now - success <= Number(source.interval_seconds) * 2000;
    return {
      sourceId: source.source_id,
      label: source.name,
      checkedAt: instant(source.last_success_at),
      status: !source.enabled
        ? 'disabled'
        : rows.some((row) => row.status === 'unavailable')
          ? 'partial'
          : fresh
            ? 'connected'
            : 'unavailable',
      connectedSymbols: rows.filter((row) => row.status === 'connected').length,
      noDataSymbols: rows.filter((row) => row.status === 'no-data').length,
      unavailableSymbols: rows.filter((row) => row.status === 'unavailable')
        .length,
      refreshSeconds: Number(source.interval_seconds),
    };
  });
  for (const row of earningsRows) {
    if (row.kind !== 'schedule' || row.status !== 'observed' || !row.startsAt)
      continue;
    schedules.push({
      ...row,
      url: row.sourceUrl,
      category: 'earnings',
      firstSeenAt: row.knownAt,
    });
  }
  return {
    schedules,
    coverage,
    facts,
    earnings: {
      mode: 'observation',
      automaticPositiveEntry: false,
      providers,
      coverage: feedCoverage.map(
        ({ sourceId, symbol, kind, status, checkedAt, reason }) => ({
          sourceId,
          symbol,
          kind,
          status,
          checkedAt,
          reason,
        }),
      ),
      rows: earningsRows,
    },
  };
}
