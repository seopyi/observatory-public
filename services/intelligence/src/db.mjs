import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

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

export async function waitForDatabase(pool, { attempts = 30, delayMs = 1_000 } = {}) {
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
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(20260910)');
    await client.query(sql);
  } finally {
    await client.query('SELECT pg_advisory_unlock(20260910)').catch(() => undefined);
    client.release();
  }
}

export async function withTransaction(pool, callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
