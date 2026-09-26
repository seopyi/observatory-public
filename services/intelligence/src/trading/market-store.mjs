import { createHash } from 'node:crypto';
import { withTransaction } from '../db.mjs';
import { createMarketTradingReader } from './market-reader.mjs';
import {
  createMarketState,
  marketCommand,
  MARKET_SESSION,
  updateMarketState,
  upgradeEvidenceState,
} from './market-engine.mjs';
import { createMarketProvider } from './market-data.mjs';
import { readUniverse, assetsForCollection } from './universe-store.mjs';
import { universeSummary } from './universe.mjs';

export async function initializeMarketTrading(pool) {
  await withTransaction(pool, async (client) => {
    const result = await client.query(
      `INSERT INTO paper_trading_sessions (id, payload) VALUES ($1, $2::jsonb)
      ON CONFLICT (id) DO NOTHING RETURNING id`,
      [MARKET_SESSION, JSON.stringify(createMarketState())],
    );
    if (result.rows.length) {
      // Keep the historical synthetic balances intact, and stop its autonomous timer.
      await client.query(`UPDATE paper_trading_sessions SET payload=jsonb_set(payload, '{status}', '"paused"'::jsonb)
        WHERE id='default'`);
    }
    const current = (
      await client.query(
        'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
        [MARKET_SESSION],
      )
    ).rows[0].payload;
    const upgraded = upgradeEvidenceState(current);
    if (upgraded !== current)
      await client.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
        [JSON.stringify(upgraded), MARKET_SESSION],
      );
  });
}

async function save(client, before, state) {
  const previousAccounts = [before, ...Object.values(before.comparisons ?? {})];
  const nextAccounts = [state, ...Object.values(state.comparisons ?? {})];
  const previousOrders = new Set(
    previousAccounts.flatMap((item) => item.orders.map((o) => o.id)),
  );
  const previousEvents = new Set(
    previousAccounts.flatMap((item) => item.events.map((o) => o.id)),
  );
  for (const order of nextAccounts
    .flatMap((item) => item.orders)
    .filter((item) => !previousOrders.has(item.id))) {
    await client.query(
      'INSERT INTO paper_trading_orders (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
      [order.id, MARKET_SESSION, JSON.stringify(order)],
    );
  }
  for (const event of nextAccounts
    .flatMap((item) => item.events)
    .filter((item) => !previousEvents.has(item.id))) {
    await client.query(
      'INSERT INTO paper_trading_events (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
      [event.id, MARKET_SESSION, JSON.stringify(event)],
    );
  }
  await client.query(
    'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
    [JSON.stringify(state), MARKET_SESSION],
  );
}

export async function commitMarketFrame(pool, frame, now = Date.now()) {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const before = result.rows[0].payload;
    if (
      before.marketData.checkedAt &&
      Date.parse(frame.collectedAt) <= Date.parse(before.marketData.checkedAt)
    )
      return before;
    const state = updateMarketState(before, frame, now);
    await save(client, before, state);
    return state;
  });
}

export async function commandMarketTrading(pool, command, now = Date.now()) {
  const review = command?.action === 'review';
  const allowedKeys = review
    ? ['action', 'requestId', 'recommendationId', 'verdict', 'note']
    : ['action', 'requestId', 'config'];
  if (
    !command ||
    !['start', 'pause', 'stop', 'configure', 'review'].includes(command.action) ||
    typeof command.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId,
    ) ||
    Object.keys(command).some((key) => !allowedKeys.includes(key)) ||
    (review &&
      (typeof command.recommendationId !== 'string' ||
        !['approve', 'reject', 'hold'].includes(command.verdict) ||
        (command.note !== undefined &&
          (typeof command.note !== 'string' || command.note.length > 500))))
  )
    throw new Error('유효한 매매 명령과 고유 요청 번호가 필요합니다.');
  const orderedConfig =
    command.config &&
    Object.fromEntries(
      Object.entries(command.config).sort(([a], [b]) => a.localeCompare(b)),
    );
  const signature = createHash('sha256')
    .update(
      JSON.stringify({
        session: MARKET_SESSION,
        action: command.action,
        config: orderedConfig,
        recommendationId: command.recommendationId,
        verdict: command.verdict,
        note: command.note,
      }),
    )
    .digest('hex');
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const before = result.rows[0].payload;
    const prior = await client.query(
      'SELECT signature FROM paper_trading_commands WHERE request_id=$1',
      [command.requestId],
    );
    if (prior.rows.length) {
      if (prior.rows[0].signature !== signature)
        throw new Error('같은 요청 번호를 다른 명령에 사용할 수 없습니다.');
      return;
    }
    const state = marketCommand(
      before,
      command,
      Math.max(now, Date.parse(before.updatedAt) + 1),
    );
    await save(client, before, state);
    await client.query(
      'INSERT INTO paper_trading_commands (request_id,signature) VALUES ($1,$2)',
      [command.requestId, signature],
    );
  });
}

export async function marketNews(pool) {
  const news =
    await pool.query(`SELECT i.fingerprint, i.title, i.canonical_url, i.metadata,
      i.published_at, i.first_seen_at, s.name AS source_name
    FROM intelligence_items i JOIN intelligence_sources s ON s.source_id=i.source_id
    WHERE i.kind IN ('news','business-news','disclosure') AND i.first_seen_at > NOW() - INTERVAL '7 days'
    ORDER BY i.first_seen_at DESC LIMIT 500`);
  const seen = new Set();
  return news.rows
    .filter((item) => {
      const key = `${item.source_name}:${item.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((item) => ({
      id: item.fingerprint.trim(),
      title: item.title,
      source: item.source_name,
      url: /^https?:\/\//i.test(item.canonical_url ?? '')
        ? item.canonical_url
        : null,
      stockCode: item.metadata?.stockCode ?? null,
      publishedAt: item.published_at?.toISOString() ?? null,
      firstSeenAt: item.first_seen_at.toISOString(),
    }));
}

export function createMarketRunner(
  pool,
  { collect = createMarketProvider(), now = Date.now } = {},
) {
  let busy = false;
  let nextCheckAt = 0;
  let failures = 0;
  return async function run() {
    if (busy || now() < nextCheckAt) return;
    busy = true;
    let client;
    let locked = false;
    try {
      client = await pool.connect();
      locked = (
        await client.query('SELECT pg_try_advisory_lock(20260912) AS locked')
      ).rows[0].locked;
      if (!locked) {
        nextCheckAt = now() + 5_000;
        return;
      }
      const result = await client.query(
        'SELECT payload FROM paper_trading_sessions WHERE id=$1',
        [MARKET_SESSION],
      );
      const state = result.rows[0]?.payload;
      if (!state) {
        nextCheckAt = now() + 5_000;
        return;
      }
      const checkedAt = Date.parse(state.marketData.checkedAt ?? '');
      if (Number.isFinite(checkedAt) && now() < checkedAt + 60_000) {
        // The database stays authoritative after restarts and across API instances.
        // Between due times, even opening a connection would be wasted work.
        nextCheckAt = Math.min(checkedAt + 60_000, now() + 60_000);
        failures = 0;
        return;
      }
      const universe = await readUniverse(pool);
      const frame = await collect(assetsForCollection(universe, state, now()));
      frame.universe = universeSummary(universe);
      const news = await marketNews(pool);
      for (const instrument of frame.instruments) {
        instrument.relatedNews = news
          .filter((item) =>
            instrument.stockCode
              ? item.stockCode === instrument.stockCode
              : item.title
                  .toLowerCase()
                  .includes(instrument.name.toLowerCase()),
          )
          .slice(0, 3);
      }
      frame.collectedAt = new Date(now()).toISOString();
      const committed = await commitMarketFrame(pool, frame, now());
      const committedAt = Date.parse(committed.marketData.checkedAt ?? '');
      nextCheckAt = Number.isFinite(committedAt)
        ? Math.min(Math.max(now(), committedAt + 60_000), now() + 60_000)
        : now() + 60_000;
      failures = 0;
    } catch {
      failures += 1;
      nextCheckAt =
        now() + Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 4));
      process.stderr.write(
        '[market-paper] Collection or commit failed; no fabricated prices or partial fills saved.\n',
      );
    } finally {
      if (locked)
        await client
          .query('SELECT pg_advisory_unlock(20260912)')
          .catch(() => undefined);
      client?.release();
      busy = false;
    }
  };
}

const readers = new WeakMap();

export function readMarketTrading(pool) {
  let read = readers.get(pool);
  if (!read) {
    read = createMarketTradingReader(pool, {
      loadNews: () => marketNews(pool),
    });
    readers.set(pool, read);
  }
  return read();
}
