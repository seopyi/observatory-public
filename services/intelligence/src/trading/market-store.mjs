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
import { classifyByRules } from './disclosure-classify.mjs';
import { marketItemMatchBasis } from './event-linking.mjs';
import { assessEventRisk } from './event-risk.mjs';
import {
  configureBrokerPaper,
  ensureBrokerPaperBook,
  establishBrokerPaperBaseline,
  releaseKillSwitch,
  resolveUnknownBrokerCancellation,
} from './broker-paper.mjs';
import {
  applyBrokerPaperAccountSnapshots,
  collectBrokerPaperAccountSnapshots,
} from './broker-paper-runtime.mjs';

export async function initializeMarketTrading(
  pool,
  { brokerPaperReadiness = null } = {},
) {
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
    let changed = upgraded !== current;
    if (brokerPaperReadiness) {
      const book = ensureBrokerPaperBook(upgraded);
      const before = JSON.stringify(book.readiness);
      configureBrokerPaper(book, brokerPaperReadiness);
      changed ||= before !== JSON.stringify(book.readiness);
    }
    if (changed)
      await client.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
        [JSON.stringify(upgraded), MARKET_SESSION],
      );
  });
}

export async function updateBrokerPaperReadiness(
  pool,
  readiness,
  now = Date.now(),
) {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const state = result.rows[0]?.payload;
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const before = JSON.stringify({
      readiness: book.readiness,
      killSwitches: book.killSwitches,
      audit: book.audit,
    });
    configureBrokerPaper(book, readiness, now);
    const after = JSON.stringify({
      readiness: book.readiness,
      killSwitches: book.killSwitches,
      audit: book.audit,
    });
    if (before !== after)
      await client.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
        [JSON.stringify(state), MARKET_SESSION],
      );
    return book.readiness;
  });
}

export async function refreshBrokerPaperState(pool, adapter, now = Date.now()) {
  const initial = await pool.query(
    'SELECT payload FROM paper_trading_sessions WHERE id=$1',
    [MARKET_SESSION],
  );
  const initialState = initial.rows[0]?.payload;
  if (!initialState) return [];
  const initialBook = ensureBrokerPaperBook(initialState, now);
  const snapshots = await collectBrokerPaperAccountSnapshots(adapter, {
    baselines: initialBook.accountBaselines,
    now,
  });
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const state = result.rows[0]?.payload;
    if (!state) return [];
    const book = ensureBrokerPaperBook(state, now);
    const reconciliation = applyBrokerPaperAccountSnapshots(
      book,
      snapshots,
      now,
    );
    await client.query(
      'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
      [JSON.stringify(state), MARKET_SESSION],
    );
    return reconciliation;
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

export function validateMarketTradingCommand(command) {
  const review = command?.action === 'review';
  const allowedKeys =
    command?.action === 'configure'
      ? ['action', 'requestId', 'config']
      : review
        ? ['action', 'requestId', 'recommendationId', 'verdict', 'note']
        : ['action', 'requestId'];
  if (
    !command ||
    typeof command !== 'object' ||
    Array.isArray(command) ||
    !['start', 'pause', 'stop', 'configure', 'review'].includes(
      command.action,
    ) ||
    typeof command.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId,
    ) ||
    Object.keys(command).some((key) => !allowedKeys.includes(key)) ||
    (command.action === 'configure' &&
      (!command.config ||
        typeof command.config !== 'object' ||
        Array.isArray(command.config))) ||
    (review &&
      (typeof command.recommendationId !== 'string' ||
        !command.recommendationId.trim() ||
        command.recommendationId.length > 1_000 ||
        !['approve', 'reject', 'hold'].includes(command.verdict) ||
        (command.note !== undefined &&
          (typeof command.note !== 'string' || command.note.length > 500))))
  )
    throw new Error('유효한 매매 명령과 고유 요청 번호가 필요합니다.');
  return command;
}

export function validateBrokerPaperCommand(command) {
  const baseline = command?.action === 'broker_baseline';
  const release = command?.action === 'broker_release_kill_switch';
  const resolveCancel = command?.action === 'broker_resolve_unknown_cancel';
  const allowedKeys = baseline
    ? ['action', 'requestId', 'accountId', 'actor', 'reason']
    : release
      ? ['action', 'requestId', 'scope', 'targetId', 'actor', 'reason']
      : resolveCancel
        ? ['action', 'requestId', 'clientOrderId', 'actor', 'reason']
        : [];
  const validText = (value, maximum) =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximum;
  if (
    !command ||
    typeof command !== 'object' ||
    Array.isArray(command) ||
    (!baseline && !release && !resolveCancel) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId ?? '',
    ) ||
    Object.keys(command).some((key) => !allowedKeys.includes(key)) ||
    !validText(command.actor, 100) ||
    !validText(command.reason, 500) ||
    (baseline && !['paper-krw', 'paper-usd'].includes(command.accountId)) ||
    (release && !['system', 'account', 'strategy'].includes(command.scope)) ||
    (release &&
      command.scope !== 'system' &&
      !validText(command.targetId, 200)) ||
    (release && command.scope === 'system' && command.targetId != null) ||
    (resolveCancel && !validText(command.clientOrderId, 200))
  )
    throw new Error('broker paper 안전 명령 형식이 올바르지 않습니다.');
  return true;
}

export function marketTradingCommandSignature(command) {
  validateMarketTradingCommand(command);
  const orderedConfig =
    command.config &&
    Object.fromEntries(
      Object.entries(command.config).sort(([a], [b]) => a.localeCompare(b)),
    );
  return createHash('sha256')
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
}

export async function commandMarketTrading(pool, command, now = Date.now()) {
  validateMarketTradingCommand(command);
  const signature = marketTradingCommandSignature(command);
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

export function brokerPaperCommandSignature(command) {
  validateBrokerPaperCommand(command);
  return createHash('sha256')
    .update(
      JSON.stringify({
        session: MARKET_SESSION,
        action: command.action,
        accountId: command.accountId,
        scope: command.scope,
        targetId: command.targetId,
        clientOrderId: command.clientOrderId,
        actor: command.actor,
        reason: command.reason,
      }),
    )
    .digest('hex');
}

export async function commandBrokerPaper(pool, command, now = Date.now()) {
  validateBrokerPaperCommand(command);
  const signature = brokerPaperCommandSignature(command);
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const state = result.rows[0]?.payload;
    if (!state) throw new Error('broker paper 원장을 찾을 수 없습니다.');
    const prior = await client.query(
      'SELECT signature FROM paper_trading_commands WHERE request_id=$1',
      [command.requestId],
    );
    if (prior.rows.length) {
      if (prior.rows[0].signature !== signature)
        throw new Error('같은 요청 번호를 다른 명령에 사용할 수 없습니다.');
      return;
    }
    const book = ensureBrokerPaperBook(state, now);
    if (command.action === 'broker_baseline')
      establishBrokerPaperBaseline(
        book,
        {
          accountId: command.accountId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    else if (command.action === 'broker_release_kill_switch')
      releaseKillSwitch(
        book,
        {
          scope: command.scope,
          id: command.targetId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    else
      resolveUnknownBrokerCancellation(
        book,
        {
          clientOrderId: command.clientOrderId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    await client.query(
      'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
      [JSON.stringify(state), MARKET_SESSION],
    );
    await client.query(
      'INSERT INTO paper_trading_commands (request_id,signature) VALUES ($1,$2)',
      [command.requestId, signature],
    );
  });
}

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
  category:
    item.kind === 'disclosure'
      ? classifyByRules(item.metadata?.reportName ?? item.title)
      : null,
  publishedAt: item.published_at?.toISOString() ?? null,
  firstSeenAt: item.first_seen_at.toISOString(),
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

export async function marketEventsForStocks(pool, stockCodes) {
  const codes = [...new Set(stockCodes.filter(Boolean))];
  if (!codes.length) return [];
  const result = await pool.query(
    `SELECT i.fingerprint, i.source_id, i.kind, i.title,
      i.canonical_url, i.metadata, i.published_at, i.first_seen_at,
      s.name AS source_name, s.official
    FROM intelligence_items i JOIN intelligence_sources s ON s.source_id=i.source_id
    WHERE i.source_id='opendart-disclosures'
      AND i.kind='disclosure'
      AND i.metadata->>'stockCode' = ANY($1::text[])
      AND i.first_seen_at > NOW() - INTERVAL '7 days'
    ORDER BY i.first_seen_at DESC`,
    [codes],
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
      const [news, eventCoverage, officialEvents] = await Promise.all([
        marketNews(pool),
        marketEventCoverage(pool, now()),
        marketEventsForStocks(
          pool,
          frame.instruments.map((item) => item.stockCode),
        ),
      ]);
      frame.eventCoverage = eventCoverage;
      for (const instrument of frame.instruments) {
        const relatedNews = news.flatMap((item) => {
          const matchBasis = marketItemMatchBasis(item, instrument);
          return matchBasis ? [{ ...item, matchBasis }] : [];
        });
        const relatedEvents = officialEvents
          .filter((item) => item.stockCode === instrument.stockCode)
          .map((item) => ({ ...item, matchBasis: 'stock-code' }));
        const evidence = [
          ...new Map(
            [...relatedEvents, ...relatedNews].map((item) => [item.id, item]),
          ).values(),
        ];
        instrument.relatedNews = evidence.slice(0, 3);
        instrument.eventRisk = assessEventRisk(evidence, eventCoverage, now());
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
