import { readFile } from 'node:fs/promises';
import { loadConfig } from './src/config.mjs';
import { createPool, initializeSchema } from './src/db.mjs';
import {
  saveEventEvidence,
  validateEventEvidence,
} from './src/trading/event-intelligence-store.mjs';

const path = process.argv.find(
  (arg, index) => index > 1 && !arg.startsWith('--'),
);
if (!path)
  throw new Error(
    'Usage: node event-import.mjs /absolute/evidence.json [--validate]',
  );
const payload = JSON.parse(await readFile(path, 'utf8'));
const rows = Array.isArray(payload) ? payload : (payload.evidence ?? [payload]);
const now = Date.now();
if (rows.length > 100)
  throw new Error('At most 100 evidence bundles per import');
for (const row of rows) validateEventEvidence(row, now);
if (process.argv.includes('--validate'))
  process.stdout.write(`Validated ${rows.length} bundles; nothing saved.\n`);
else {
  const pool = createPool(loadConfig().databaseUrl);
  try {
    await initializeSchema(pool);
    for (const row of rows) await saveEventEvidence(pool, row, now);
    process.stdout.write(
      `Saved ${rows.length} bundles with first receipt ${new Date(now).toISOString()}.\n`,
    );
  } finally {
    await pool.end();
  }
}
