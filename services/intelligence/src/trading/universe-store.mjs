import { acquireClient, releaseClient } from '../db.mjs';
import {
  createUniverseCollector,
  universeSummary,
  UNIVERSE_REFRESH_MS,
} from './universe.mjs';
import { saveListingStatus } from './history-store.mjs';
import { enqueueSymbols } from './history-backfill.mjs';

const universeSnapshots = new WeakMap();
const universeSearchIndexes = new WeakMap();
const UNIVERSE_RETRY_MS = 30_000;
export const UNIVERSE_WORK_LOCK = 20261008;
const UNIVERSE_VERSION_COLUMNS =
  'updated_at::text AS updated_at, xmin::text AS revision';

// Callers share this read-only snapshot. Check the small row version on every
// read so writes committed by another process are visible without rereading JSON.
export async function readUniverse(pool) {
  let cache = universeSnapshots.get(pool);
  if (!cache) {
    cache = { snapshot: undefined, pending: null };
    universeSnapshots.set(pool, cache);
  }
  if (cache.pending) return cache.pending;
  cache.pending = (async () => {
    if (cache.snapshot !== undefined) {
      const version = (
        await pool.query(
          `SELECT ${UNIVERSE_VERSION_COLUMNS} FROM paper_market_universe WHERE id='global'`,
        )
      ).rows[0];
      if (
        version?.updated_at === cache.snapshot?.updated_at &&
        version?.revision === cache.snapshot?.revision
      )
        return cache.snapshot?.payload ?? null;
      if (!version) {
        cache.snapshot = null;
        return null;
      }
    }
    // Fetch the version alongside the payload: a commit may occur between the
    // version probe and this read, and must not label a newer payload as older.
    const snapshot = (
      await pool.query(
        `SELECT payload, ${UNIVERSE_VERSION_COLUMNS} FROM paper_market_universe WHERE id='global'`,
      )
    ).rows[0];
    cache.snapshot = snapshot ?? null;
    return snapshot?.payload ?? null;
  })();
  try {
    return await cache.pending;
  } finally {
    cache.pending = null;
  }
}

/**
 * Stamp today's listing status and keep the backfill queue level with the
 * listing, so a newly listed symbol gets its deep history without a manual
 * re-seed. Both writes are idempotent for the day.
 */
export function listingSessionDate(checkedAt, currency) {
  const instant =
    typeof checkedAt === 'number' ? checkedAt : Date.parse(String(checkedAt));
  if (!Number.isFinite(instant) || !['KRW', 'USD'].includes(currency))
    return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: currency === 'KRW' ? 'Asia/Seoul' : 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instant));
}

async function recordListingHistory(client, universe) {
  const rows = universe?.rows ?? [];
  // A partial market response is not a point-in-time listing snapshot. Saving
  // it would make a later replay treat missing exchanges as genuinely absent.
  if (!rows.length || universe.status !== 'complete') return;
  const groups = new Map();
  for (const row of rows) {
    const date = listingSessionDate(universe.checkedAt, row.currency);
    if (!date) continue;
    const key = `${date}:${row.currency}`;
    const group = groups.get(key) ?? {
      date,
      currency: row.currency,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  // Replacing the date/currency slice makes the rows a snapshot rather than an
  // append-only set that retains listings which disappeared later that day.
  for (const group of groups.values()) {
    await client.query(
      'DELETE FROM market_listing_status WHERE session_date=$1 AND currency=$2',
      [group.date, group.currency],
    );
    await saveListingStatus(client, group.date, group.rows);
  }
  await enqueueSymbols(client, rows);
}

export function createUniverseRunner(
  pool,
  {
    collect = createUniverseCollector(),
    now = Date.now,
    refreshMs = UNIVERSE_REFRESH_MS,
  } = {},
) {
  let busy = false,
    nextCheckAt = 0;
  return async () => {
    if (busy || now() < nextCheckAt) return;
    busy = true;
    nextCheckAt = now() + UNIVERSE_RETRY_MS;
    let client,
      locked = false;
    try {
      client = await acquireClient(pool);
      locked = (
        await client.query(
          `SELECT pg_try_advisory_lock(${UNIVERSE_WORK_LOCK}) AS locked`,
        )
      ).rows[0].locked;
      if (!locked) return;
      const prior = (
        await client.query(
          "SELECT payload->>'checkedAt' AS checked_at FROM paper_market_universe WHERE id='global'",
        )
      ).rows[0];
      const refreshAt = Date.parse(prior?.checked_at) + refreshMs;
      if (refreshAt > now()) {
        nextCheckAt = Math.min(refreshAt, now() + refreshMs);
        return;
      }
      const next = await collect();
      next.refreshSeconds = refreshMs / 1000;
      await client.query(
        "INSERT INTO paper_market_universe (id,payload) VALUES ('global',$1::jsonb) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload, updated_at=NOW()",
        [JSON.stringify(next)],
      );
      // Which symbols were listed, and why any was excluded, is only knowable
      // today. Write each complete snapshot atomically so a failed chunk cannot
      // masquerade as a complete point-in-time listing later.
      if (next?.rows?.length && next.status === 'complete') {
        try {
          await client.query('BEGIN');
          await recordListingHistory(client, next);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          process.stderr.write(
            `[market-universe] listing history skipped: ${String(error?.message ?? error).slice(0, 200)}\n`,
          );
        }
      }
      const completedAt = now(),
        nextRefreshAt = Date.parse(next.checkedAt) + refreshMs;
      nextCheckAt = Math.min(
        completedAt + refreshMs,
        Math.max(
          completedAt + UNIVERSE_RETRY_MS,
          Number.isFinite(nextRefreshAt) ? nextRefreshAt : completedAt,
        ),
      );
    } catch {
      nextCheckAt = now() + UNIVERSE_RETRY_MS;
      process.stderr.write(
        '[market-universe] Refresh failed; no replacement quotes generated.\n',
      );
    } finally {
      if (locked)
        await client
          .query(`SELECT pg_advisory_unlock(${UNIVERSE_WORK_LOCK})`)
          .catch(() => {});
      releaseClient(client);
      busy = false;
    }
  };
}

export async function searchUniverse(pool, params) {
  const universe = await readUniverse(pool);
  if (!universe)
    return { ...universeSummary(null), rows: [], total: 0, page: 1, pages: 0 };
  const query = (params.get('q') ?? '').trim().toLowerCase().slice(0, 80),
    market = params.get('market') ?? 'all';
  let index = universeSearchIndexes.get(universe);
  if (!index) {
    index = {
      selected: new Map(
        universe.candidates.map((r) => [r.symbol, r.selectionReason]),
      ),
      rows: universe.rows
        .map((row) => ({
          row,
          text: `${row.name} ${row.symbol} ${row.stockCode ?? ''}`.toLowerCase(),
        }))
        .sort((a, b) => (b.row.tradingValue ?? 0) - (a.row.tradingValue ?? 0)),
    };
    universeSearchIndexes.set(universe, index);
  }
  const { selected } = index;
  const rows = index.rows.filter(
    ({ row: r, text }) =>
      (market === 'all' ||
        (market === 'KR' ? r.currency === 'KRW' : r.currency === 'USD')) &&
      (!query || text.includes(query)),
  );
  const pages = Math.ceil(rows.length / 20),
    page = Math.min(
      Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1),
      Math.max(1, pages),
    );
  return {
    ...universeSummary(universe),
    total: rows.length,
    page,
    pages,
    rows: rows.slice((page - 1) * 20, page * 20).map(({ row: r }) => ({
      ...r,
      selected: selected.has(r.symbol),
      selectionReason: selected.get(r.symbol) ?? null,
    })),
  };
}

// Position, pending-order and open hybrid-outcome monitoring survives candidate
// rotation. A recommendation must keep receiving future bars even after it is no
// longer an entry candidate, otherwise its shadow result would be selectively
// missing exactly when the setup weakens.
export function assetsForCollection(universe, state, now = Date.now()) {
  const fresh =
    universe && now - Date.parse(universe.checkedAt) <= 2 * UNIVERSE_REFRESH_MS;
  const assets = new Map(
    (fresh ? universe.candidates : []).map((r) => [
      r.symbol,
      { ...r, entryUniverseAllowed: true },
    ]),
  );
  const listed = new Map((universe?.rows ?? []).map((r) => [r.symbol, r]));
  for (const account of [state, ...Object.values(state.comparisons ?? {})]) {
    for (const item of [...account.positions, ...account.pending]) {
      if (assets.has(item.symbol)) continue;
      const metadata =
        listed.get(item.symbol) ??
        account.instruments?.find((r) => r.symbol === item.symbol);
      if (metadata)
        assets.set(item.symbol, {
          ...metadata,
          entryUniverseAllowed: false,
          selectionReason: '기존 보유·대기 주문 추적',
        });
    }
  }
  const hybridRows = [
    ...(state.hybridExperiment?.recommendations ?? state.recommendations ?? []),
    ...(state.hybridExperiment?.autoPaperTrades ?? []),
  ];
  for (const recommendation of hybridRows) {
    // A closed outcome with an unsettled hole still needs the next daily bar.
    if (
      recommendation.outcome?.status !== 'open' &&
      recommendation.outcome?.coverage?.status !== 'pending' &&
      recommendation.status !== 'awaiting_entry'
    )
      continue;
    if (assets.has(recommendation.symbol)) continue;
    const metadata =
      listed.get(recommendation.symbol) ??
      state.instruments?.find((item) => item.symbol === recommendation.symbol);
    if (metadata)
      assets.set(recommendation.symbol, {
        ...metadata,
        entryUniverseAllowed: false,
        selectionReason:
          recommendation.route === 'AUTO_PAPER'
            ? '자동 모의매매 진입·결과 추적'
            : '하이브리드 추천 사후 결과 추적',
      });
  }
  return [...assets.values()];
}
