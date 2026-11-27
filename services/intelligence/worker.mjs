import { collectDueSources, registerSources } from './src/collector.mjs';
import { loadConfig } from './src/config.mjs';
import { createPool, initializeSchema, waitForDatabase } from './src/db.mjs';
import { sourceRegistry } from './src/sources.mjs';
import { refreshResearchPrices } from './src/trading/allocation-store.mjs';
import { refreshDartEventFacts } from './src/adapters/dart-event-facts.mjs';

// ETF and FX closes for the allocation paper account. Daily bars settle once a
// day, so a few refreshes are plenty; a failed one waits for the next turn.
const RESEARCH_REFRESH_MS = 6 * 60 * 60_000;
let researchRefreshedAt = 0;
let researchRefreshing = false;
function refreshResearchInBackground() {
  if (researchRefreshing || Date.now() - researchRefreshedAt < RESEARCH_REFRESH_MS)
    return;
  researchRefreshing = true;
  researchRefreshedAt = Date.now();
  refreshResearchPrices(pool)
    .then((results) => {
      const failed = results.filter((result) => result.error);
      process.stdout.write(
        `[allocation] ${new Date().toISOString()} prices ${results.length - failed.length}/${results.length}${failed.length ? ` failed: ${failed.map((result) => result.symbol).join(',')}` : ''}\n`,
      );
    })
    .catch((error) =>
      process.stderr.write(
        `[allocation] price refresh failed: ${String(error?.message ?? error).slice(0, 300)}\n`,
      ),
    )
    .finally(() => {
      researchRefreshing = false;
    });
}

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
    if (!once) refreshResearchInBackground();
    try {
      const results = await collectDueSources(pool, sources, config, { all: once });
      await refreshDartEventFacts(pool, config);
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
