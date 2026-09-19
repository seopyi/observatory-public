import { collectDueSources, registerSources } from './src/collector.mjs';
import { loadConfig } from './src/config.mjs';
import { createPool, initializeSchema, waitForDatabase } from './src/db.mjs';
import { sourceRegistry } from './src/sources.mjs';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const sources = sourceRegistry();
const once = process.argv.includes('--once') || config.runOnce;
let stopping = false;

async function run() {
  await waitForDatabase(pool);
  await initializeSchema(pool);
  await registerSources(pool, sources);

  do {
    try {
      const results = await collectDueSources(pool, sources, config, { all: once });
      if (results.length > 0) {
        const summary = results
          .map((result) => `${result.sourceId}:${result.outcome}`)
          .join(', ');
        process.stdout.write(`[collector] ${new Date().toISOString()} ${summary}\n`);
      }
    } catch (error) {
      if (once) throw error;
      process.stderr.write(
        `[collector] cycle failed; retrying: ${String(error?.message ?? error).slice(0, 300)}\n`,
      );
    }
    if (once || stopping) break;
    await new Promise((resolve) => setTimeout(resolve, config.pollTickMs));
  } while (!stopping);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
  });
}

try {
  await run();
} catch (error) {
  process.stderr.write(`[collector] fatal: ${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
