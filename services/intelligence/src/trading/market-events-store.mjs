import { classifyByRules } from './disclosure-classify.mjs';

const marketItem = (item) => ({
  id: item.fingerprint.trim(),
  sourceId: item.source_id,
  kind: item.kind,
  title: item.title,
  source: item.source_name,
  official: item.official,
  url: /^https?:\/\//i.test(item.canonical_url ?? '')
    ? item.canonical_url
    : null,
  stockCode: item.metadata?.stockCode ?? null,
  reportName: item.metadata?.reportName ?? null,
  symbol: item.metadata?.symbol ?? null,
  facts: item.metadata?.facts ?? [],
  proposals: item.proposals ?? [],
  extractionStatus: item.extraction_status ?? null,
  eventKey: item.metadata?.accession ?? item.external_id ?? null,
  publishedTimeKnown:
    item.source_id === 'opendart-disclosures'
      ? false
      : item.metadata?.publishedTimeKnown !== false,
  category:
    item.kind === 'disclosure'
      ? (item.metadata?.category ??
        classifyByRules(item.metadata?.reportName ?? item.title))
      : null,
  publishedAt: item.published_at
    ? new Date(item.published_at).toISOString()
    : null,
  firstSeenAt: new Date(item.first_seen_at).toISOString(),
});

export async function marketNews(pool) {
  const news =
    await pool.query(`SELECT i.fingerprint, i.source_id, i.kind, i.title,
      i.canonical_url, i.metadata, i.published_at, i.first_seen_at,
      s.name AS source_name, s.official
    FROM intelligence_items i JOIN intelligence_sources s ON s.source_id=i.source_id
    WHERE i.kind IN ('news','business-news','world-news','disclosure') AND i.first_seen_at > NOW() - INTERVAL '7 days'
    ORDER BY i.first_seen_at DESC LIMIT 500`);
  const seen = new Set();
  return news.rows
    .filter((item) => {
      const key = `${item.source_name}:${item.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(marketItem);
}

export async function marketEventsForStocks(pool, stockCodes, symbols = []) {
  const codes = [...new Set(stockCodes.filter(Boolean))];
  if (!codes.length && !symbols.length) return [];
  const result = await pool.query(
    `SELECT i.fingerprint, i.source_id, i.kind, i.title,
      i.canonical_url, i.metadata, i.published_at, i.first_seen_at, i.external_id,
      x.proposals, x.status AS extraction_status,
      s.name AS source_name, s.official
    FROM intelligence_items i JOIN intelligence_sources s ON s.source_id=i.source_id
    LEFT JOIN market_event_extractions x ON x.item_id=BTRIM(i.fingerprint)
    WHERE i.source_id IN ('opendart-disclosures','sec-filings')
      AND i.kind='disclosure'
      AND (i.metadata->>'stockCode' = ANY($1::text[]) OR i.metadata->>'symbol' = ANY($2::text[]))
      AND i.first_seen_at > NOW() - INTERVAL '7 days'
    ORDER BY i.first_seen_at DESC`,
    [codes, symbols],
  );
  return result.rows.map(marketItem);
}

export async function marketEventCoverage(pool, now = Date.now()) {
  const row = (
    await pool.query(`SELECT enabled, status, last_success_at,
      consecutive_failures, status_reason
      FROM intelligence_sources WHERE source_id='opendart-disclosures'`)
  ).rows[0];
  const success = Date.parse(row?.last_success_at ?? '');
  const connected =
    row?.enabled === true &&
    Number.isFinite(success) &&
    success <= now &&
    now - success <= 15 * 60_000 &&
    Number(row.consecutive_failures ?? 0) === 0;
  return {
    status: connected
      ? 'connected'
      : row?.enabled === true
        ? 'stale'
        : 'unavailable',
    source: 'OpenDART 최근 공시',
    checkedAt: Number.isFinite(success)
      ? new Date(success).toISOString()
      : null,
    reason: connected
      ? null
      : (row?.status_reason ??
        (row?.enabled === true
          ? 'OpenDART 최근 수집 성공을 확인할 수 없습니다.'
          : 'DART_API_KEY가 없어 공식 공시 위험을 확인할 수 없습니다.')),
  };
}
