import { createHash } from 'node:crypto';
import { withTransaction } from '../db.mjs';
import {
  advanceState,
  applyCommand,
  createState,
  snapshotState,
} from './engine.mjs';

export async function initializeTrading(pool) {
  await pool.query(
    `INSERT INTO paper_trading_sessions (id, payload) VALUES ('default', $1::jsonb)
    ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(createState())],
  );
}

function commandSignature(command) {
  const config =
    command.config &&
    Object.fromEntries(
      Object.entries(command.config).sort(([a], [b]) => a.localeCompare(b)),
    );
  return createHash('sha256')
    .update(JSON.stringify({ action: command.action, config }))
    .digest('hex');
}

async function persist(client, before, state) {
  for (const order of state.orders.filter(
    (item) => !before.orders.some((old) => old.id === item.id),
  )) {
    await client.query(
      'INSERT INTO paper_trading_orders (id, session_id, payload) VALUES ($1, $2, $3::jsonb)',
      [order.id, 'default', JSON.stringify(order)],
    );
  }
  // Preserve each decision version separately from the bounded dashboard window.
  for (const event of state.events.filter(
    (item) => !before.events.some((old) => old.id === item.id),
  )) {
    await client.query(
      `INSERT INTO paper_trading_events (id, session_id, payload) VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (id) DO NOTHING`,
      [event.id, 'default', JSON.stringify(event)],
    );
  }
  await client.query(
    "UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id='default'",
    [JSON.stringify(state)],
  );
}

export async function tradingCommand(pool, command, now = Date.now()) {
  if (
    !command ||
    typeof command.action !== 'string' ||
    typeof command.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId,
    ) ||
    Object.keys(command).some(
      (key) => !['action', 'requestId', 'config'].includes(key),
    )
  ) {
    throw new Error('명령과 고유 요청 번호가 필요합니다.');
  }
  const signature = commandSignature(command);
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      "SELECT payload FROM paper_trading_sessions WHERE id='default' FOR UPDATE",
    );
    const before = result.rows[0].payload;
    const duplicate = await client.query(
      'SELECT signature FROM paper_trading_commands WHERE request_id=$1',
      [command.requestId],
    );
    if (duplicate.rows.length) {
      if (duplicate.rows[0].signature !== signature)
        throw new Error('같은 요청 번호를 다른 명령에 사용할 수 없습니다.');
      return snapshotState(before);
    }
    const state = applyCommand(
      before,
      command,
      Math.max(now, Date.parse(before.updatedAt) + 1),
    );
    await persist(client, before, state);
    await client.query(
      'INSERT INTO paper_trading_commands (request_id, signature) VALUES ($1, $2)',
      [command.requestId, signature],
    );
    return snapshotState(state);
  });
}

export async function tickTrading(pool, now = Date.now()) {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      "SELECT payload FROM paper_trading_sessions WHERE id='default' FOR UPDATE",
    );
    if (!result.rows.length) return;
    const before = result.rows[0].payload;
    if (
      before.status !== 'running' ||
      now - Date.parse(before.lastTickAt ?? '1970-01-01') < 5000
    )
      return;
    const state = advanceState(before, now);
    await persist(client, before, state);
  });
}

export async function readTrading(pool) {
  const result = await pool.query(
    "SELECT payload FROM paper_trading_sessions WHERE id='default'",
  );
  const state = snapshotState(result.rows[0].payload);
  const news =
    await pool.query(`SELECT i.fingerprint, i.title, i.canonical_url, s.name AS source_name
    FROM intelligence_items i JOIN intelligence_sources s ON s.source_id=i.source_id
    WHERE i.kind IN ('news','business-news','disclosure') ORDER BY i.last_seen_at DESC LIMIT 4`);
  return {
    ...state,
    collector: {
      connected: true,
      checkedAt: new Date().toISOString(),
      items: news.rows.map((item) => ({
        id: item.fingerprint.trim(),
        title: item.title,
        source: item.source_name,
        url: /^https?:\/\//i.test(item.canonical_url ?? '')
          ? item.canonical_url
          : null,
      })),
    },
  };
}
