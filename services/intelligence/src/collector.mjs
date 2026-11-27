import { fetchWithPolicy } from './lib/http-client.mjs';
import { safeSourceUrl } from './sources.mjs';
import { withTransaction } from './db.mjs';

const policyCheckedAt = '2026-09-10';

function nextPoll(intervalSeconds, failures = 0) {
  const multiplier = failures ? Math.min(8, 2 ** Math.min(3, failures)) : 1;
  return new Date(Date.now() + intervalSeconds * multiplier * 1_000);
}

function errorInfo(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : 'collector_error',
    status: Number.isInteger(error?.status) ? error.status : null,
    message: String(error?.message ?? 'Unknown collection error').slice(0, 800),
  };
}

export async function registerSources(pool, sources) {
  for (const source of sources) {
    await pool.query(
      `INSERT INTO intelligence_sources (
        source_id, name, owner_name, kind, adapter, canonical_url,
        fetch_method, official, enabled, status, status_reason,
        interval_seconds, parser_version, allowed_fields, policy_note,
        policy_checked_at, next_poll_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
      ON CONFLICT (source_id) DO UPDATE SET
        name=EXCLUDED.name,
        owner_name=EXCLUDED.owner_name,
        kind=EXCLUDED.kind,
        adapter=EXCLUDED.adapter,
        canonical_url=EXCLUDED.canonical_url,
        fetch_method=EXCLUDED.fetch_method,
        enabled=EXCLUDED.enabled,
        status=CASE
          WHEN EXCLUDED.enabled = FALSE THEN EXCLUDED.status
          WHEN intelligence_sources.status = 'missing_configuration' THEN 'idle'
          ELSE intelligence_sources.status
        END,
        status_reason=CASE
          WHEN EXCLUDED.enabled = FALSE THEN EXCLUDED.status_reason
          ELSE intelligence_sources.status_reason
        END,
        interval_seconds=EXCLUDED.interval_seconds,
        etag=CASE
          WHEN intelligence_sources.parser_version IS DISTINCT FROM EXCLUDED.parser_version
          THEN NULL ELSE intelligence_sources.etag
        END,
        last_modified=CASE
          WHEN intelligence_sources.parser_version IS DISTINCT FROM EXCLUDED.parser_version
          THEN NULL ELSE intelligence_sources.last_modified
        END,
        parser_version=EXCLUDED.parser_version,
        allowed_fields=EXCLUDED.allowed_fields,
        policy_note=EXCLUDED.policy_note,
        policy_checked_at=EXCLUDED.policy_checked_at,
        next_poll_at=CASE
          WHEN EXCLUDED.enabled = TRUE
            AND intelligence_sources.parser_version IS DISTINCT FROM EXCLUDED.parser_version
          THEN NOW()
          WHEN EXCLUDED.enabled = TRUE AND intelligence_sources.next_poll_at IS NULL THEN NOW()
          ELSE intelligence_sources.next_poll_at
        END,
        updated_at=NOW()`,
      [
        source.id,
        source.name,
        source.owner,
        source.kind,
        source.adapter,
        safeSourceUrl(source),
        source.method,
        source.enabled,
        source.enabled ? 'idle' : 'missing_configuration',
        source.missingReason ?? null,
        source.interval,
        source.parserVersion,
        source.allowedFields,
        source.policy,
        policyCheckedAt,
        source.enabled ? new Date() : null,
      ],
    );
  }
  if (sources.length) {
    await pool.query(
      `UPDATE intelligence_sources
          SET enabled=FALSE, status='retired', status_reason='source removed from registry',
              next_poll_at=NULL, updated_at=NOW()
        WHERE NOT (source_id = ANY($1::text[]))`,
      [sources.map((source) => source.id)],
    );
  }
}

export async function dueSourceIds(pool, { all = false, limit = 100 } = {}) {
  const result = await pool.query(
    `SELECT source_id
       FROM intelligence_sources
      WHERE enabled = TRUE
        AND ($1::boolean OR next_poll_at IS NULL OR next_poll_at <= NOW())
      ORDER BY COALESCE(next_poll_at, '-infinity'::timestamptz), source_id
      LIMIT $2`,
    [all, limit],
  );
  return result.rows.map((row) => row.source_id);
}

async function beginRun(pool, sourceId) {
  const result = await pool.query(
    `INSERT INTO intelligence_poll_runs (source_id)
     VALUES ($1)
     RETURNING run_id`,
    [sourceId],
  );
  await pool.query(
    `UPDATE intelligence_sources
        SET status='running', status_reason=NULL, last_polled_at=NOW(), updated_at=NOW()
      WHERE source_id=$1`,
    [sourceId],
  );
  return result.rows[0].run_id;
}

async function completeNotModified(pool, source, runId, response) {
  await withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE intelligence_poll_runs
          SET finished_at=NOW(), outcome='not_modified', http_status=304
        WHERE run_id=$1`,
      [runId],
    );
    await client.query(
      `UPDATE intelligence_sources
          SET status='ok', status_reason=NULL, etag=$2, last_modified=$3,
              last_success_at=NOW(), next_poll_at=$4, consecutive_failures=0,
              last_error_code=NULL, last_error_message=NULL, updated_at=NOW()
        WHERE source_id=$1`,
      [
        source.id,
        response.etag,
        response.lastModified,
        nextPoll(source.interval),
      ],
    );
  });
}

async function persistResult(pool, source, runId, response, parsed) {
  const now = new Date();
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  const events = Array.isArray(parsed.events) ? parsed.events : [];
  const metrics = Array.isArray(parsed.metrics) ? parsed.metrics : [];

  await withTransaction(pool, async (client) => {
    for (const item of items) {
      await client.query(
        `INSERT INTO intelligence_items (
          fingerprint, source_id, external_id, kind, title, summary,
          canonical_url, published_at, observed_at, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
        ON CONFLICT (fingerprint) DO UPDATE SET
          title=EXCLUDED.title,
          summary=EXCLUDED.summary,
          canonical_url=EXCLUDED.canonical_url,
          published_at=COALESCE(EXCLUDED.published_at, intelligence_items.published_at),
          metadata=EXCLUDED.metadata,
          last_seen_at=NOW(),
          updated_at=CASE
            WHEN intelligence_items.title IS DISTINCT FROM EXCLUDED.title
              OR intelligence_items.summary IS DISTINCT FROM EXCLUDED.summary
              OR intelligence_items.metadata IS DISTINCT FROM EXCLUDED.metadata
            THEN NOW() ELSE intelligence_items.updated_at END`,
        [
          item.fingerprint,
          source.id,
          item.externalId,
          item.kind ?? source.kind,
          item.title,
          item.summary,
          item.url,
          item.publishedAt,
          now,
          JSON.stringify(item.metadata ?? {}),
        ],
      );
    }

    for (const event of events) {
      await client.query(
        `INSERT INTO intelligence_events (
          fingerprint, source_id, external_id, title, category, venue,
          starts_at, ends_at, canonical_url, observed_at, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
        ON CONFLICT (fingerprint) DO UPDATE SET
          title=EXCLUDED.title,
          category=EXCLUDED.category,
          venue=EXCLUDED.venue,
          starts_at=EXCLUDED.starts_at,
          ends_at=EXCLUDED.ends_at,
          canonical_url=EXCLUDED.canonical_url,
          metadata=EXCLUDED.metadata,
          last_seen_at=NOW(),
          updated_at=CASE
            WHEN intelligence_events.title IS DISTINCT FROM EXCLUDED.title
              OR intelligence_events.starts_at IS DISTINCT FROM EXCLUDED.starts_at
              OR intelligence_events.ends_at IS DISTINCT FROM EXCLUDED.ends_at
              OR intelligence_events.metadata IS DISTINCT FROM EXCLUDED.metadata
            THEN NOW() ELSE intelligence_events.updated_at END`,
        [
          event.fingerprint,
          source.id,
          event.externalId,
          event.title,
          event.category,
          event.venue,
          event.startsAt,
          event.endsAt,
          event.url,
          now,
          JSON.stringify(event.metadata ?? {}),
        ],
      );
    }

    if (source.kind === 'economic-calendar' && events.length) {
      await client.query(
        `DELETE FROM intelligence_events
          WHERE source_id=$1
            AND metadata->>'eventType'='economic'
            AND starts_at >= NOW()
            AND NOT (BTRIM(fingerprint::text) = ANY($2::text[]))`,
        [source.id, events.map((event) => event.fingerprint)],
      );
    }

    for (const metric of metrics) {
      await client.query(
        `INSERT INTO intelligence_metrics (
          source_id, metric_key, observed_at, label, numeric_value,
          text_value, unit, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
        ON CONFLICT (source_id, metric_key, observed_at) DO UPDATE SET
          label=EXCLUDED.label,
          numeric_value=EXCLUDED.numeric_value,
          text_value=EXCLUDED.text_value,
          unit=EXCLUDED.unit,
          metadata=EXCLUDED.metadata,
          fetched_at=NOW()`,
        [
          source.id,
          metric.key,
          metric.observedAt,
          metric.label,
          metric.numericValue ?? null,
          metric.textValue ?? null,
          metric.unit,
          JSON.stringify(metric.metadata ?? {}),
        ],
      );
    }

    if (source.id === 'sec-filings' && parsed.stockCoverage?.length)
      await client.query(
        `INSERT INTO market_event_coverage (symbol,source_id,status,checked_at)
        SELECT symbol,$1,status,CAST("checkedAt" AS timestamptz)
        FROM jsonb_to_recordset($2::jsonb) AS r(symbol text,status text,"checkedAt" text)
        ON CONFLICT (symbol,source_id) DO UPDATE SET
          status=EXCLUDED.status,checked_at=EXCLUDED.checked_at
        WHERE market_event_coverage.checked_at <= EXCLUDED.checked_at`,
        [source.id, JSON.stringify(parsed.stockCoverage)],
      );
    await client.query(
      `UPDATE intelligence_poll_runs
          SET finished_at=NOW(), outcome='success', http_status=$2,
              fetched_bytes=$3, item_count=$4, event_count=$5, metric_count=$6
        WHERE run_id=$1`,
      [
        runId,
        response.status,
        response.bytes,
        items.length,
        events.length,
        metrics.length,
      ],
    );
    await client.query(
      `UPDATE intelligence_sources
          SET status='ok', status_reason=NULL, etag=$2, last_modified=$3,
              last_success_at=NOW(), next_poll_at=$4, consecutive_failures=0,
              last_error_code=NULL, last_error_message=NULL,
              last_item_count=$5, updated_at=NOW()
        WHERE source_id=$1`,
      [
        source.id,
        response.etag,
        response.lastModified,
        nextPoll(source.interval),
        items.length + events.length + metrics.length,
      ],
    );
  });
  return {
    items: items.length,
    events: events.length,
    metrics: metrics.length,
  };
}

async function failRun(pool, source, runId, error) {
  const info = errorInfo(error);
  await withTransaction(pool, async (client) => {
    const failure = await client.query(
      `UPDATE intelligence_sources
          SET status='error', status_reason=$2, last_failure_at=NOW(),
              consecutive_failures=consecutive_failures+1,
              last_error_code=$3, last_error_message=$2, updated_at=NOW()
        WHERE source_id=$1
        RETURNING consecutive_failures`,
      [source.id, info.message, info.code],
    );
    const failures = failure.rows[0]?.consecutive_failures ?? 1;
    await client.query(
      `UPDATE intelligence_sources SET next_poll_at=$2 WHERE source_id=$1`,
      [source.id, nextPoll(source.interval, failures)],
    );
    await client.query(
      `UPDATE intelligence_poll_runs
          SET finished_at=NOW(), outcome='error', http_status=$2,
              error_code=$3, error_message=$4
        WHERE run_id=$1`,
      [runId, info.status, info.code, info.message],
    );
  });
}

export async function collectSource(pool, source, config) {
  const runId = await beginRun(pool, source.id);
  try {
    const state = await pool.query(
      `SELECT etag, last_modified FROM intelligence_sources WHERE source_id=$1`,
      [source.id],
    );
    // A source that has to walk pages fetches them itself, through the same
    // timeout, retry and size policy, and returns one merged result. It is told
    // which ids are already stored so it can stop at the first page with none new.
    if (typeof source.collect === 'function') {
      const known = await pool.query(
        `SELECT external_id FROM intelligence_items
          WHERE source_id=$1 AND external_id IS NOT NULL
            AND published_at >= NOW() - INTERVAL '10 days'`,
        [source.id],
      );
      const { parsed, response } = await source.collect({
        pool,
        knownIds: new Set(known.rows.map((row) => row.external_id)),
        fetchPage: (url, options = {}) =>
          fetchWithPolicy(url, {
            timeoutMs: config.fetchTimeoutMs,
            retries: config.fetchRetries,
            userAgent: config.userAgent,
            headers: source.headers,
            ...(source.userAgent ? { userAgent: source.userAgent } : {}),
            ...source.fetchPolicy,
            ...options,
          }),
      });
      const counts = await persistResult(pool, source, runId, response, parsed);
      return { sourceId: source.id, outcome: 'success', ...counts };
    }
    const resolvedUrl =
      typeof source.resolveUrl === 'function'
        ? source.resolveUrl()
        : source.url;
    const response = await fetchWithPolicy(resolvedUrl, {
      timeoutMs: config.fetchTimeoutMs,
      retries: config.fetchRetries,
      userAgent: config.userAgent,
      etag: state.rows[0]?.etag,
      lastModified: state.rows[0]?.last_modified,
      headers: source.headers,
    });
    if (response.notModified) {
      await completeNotModified(pool, source, runId, response);
      return { sourceId: source.id, outcome: 'not_modified' };
    }
    const parsed = source.parse(response.body, {
      sourceId: source.id,
      url: resolvedUrl,
    });
    const counts = await persistResult(pool, source, runId, response, parsed);
    return { sourceId: source.id, outcome: 'success', ...counts };
  } catch (error) {
    await failRun(pool, source, runId, error);
    return { sourceId: source.id, outcome: 'error', error: errorInfo(error) };
  }
}

export async function collectDueSources(
  pool,
  sources,
  config,
  { all = false } = {},
) {
  const dueIds = new Set(await dueSourceIds(pool, { all }));
  const due = sources.filter(
    (source) => source.enabled && dueIds.has(source.id),
  );
  const results = [];
  for (let index = 0; index < due.length; index += config.workerConcurrency) {
    const batch = due.slice(index, index + config.workerConcurrency);
    results.push(
      ...(await Promise.all(
        batch.map((source) => collectSource(pool, source, config)),
      )),
    );
  }
  return results;
}
