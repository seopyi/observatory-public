import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const failedClients = new WeakSet();
const clientErrorHandlers = new WeakMap();

// Checked-out clients are outside Pool's idle error listener. A DB restart
// during an external HTTP wait must fail that cycle, not crash the process.
export async function acquireClient(pool) {
  const client = await pool.connect();
  if (client.on) {
    const onError = () => failedClients.add(client);
    client.on('error', onError);
    clientErrorHandlers.set(client, onError);
  }
  return client;
}
export function releaseClient(client, discard = false) {
  if (!client) return;
  const handler = clientErrorHandlers.get(client);
  if (handler) client.removeListener('error', handler);
  clientErrorHandlers.delete(client);
  client.release(discard || failedClients.has(client));
  failedClients.delete(client);
}

export function createPool(databaseUrl) {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 8,
    application_name: 'personal-world-observatory',
  });
  pool.on('error', (error) => {
    process.stderr.write(
      `[database] idle connection error: ${String(error?.message ?? error).slice(0, 300)}\n`,
    );
  });
  return pool;
}

export async function waitForDatabase(
  pool,
  { attempts = 30, delayMs = 1_000 } = {},
) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export async function initializeSchema(pool) {
  const schemaUrl = new URL('../schema.sql', import.meta.url);
  const sql = await readFile(fileURLToPath(schemaUrl), 'utf8');
  const client = await acquireClient(pool);
  try {
    await client.query('SELECT pg_advisory_lock(20260910)');
    await client.query(sql);
  } finally {
    await client
      .query('SELECT pg_advisory_unlock(20260910)')
      .catch(() => undefined);
    releaseClient(client);
  }
}

export async function withTransaction(pool, callback) {
  const client = await acquireClient(pool);
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    releaseClient(client);
  }
}
