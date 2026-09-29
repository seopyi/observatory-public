/**
 * Pull daily adjusted closes for the asset-allocation research into
 * `research_daily_prices`.
 *
 *   node allocation-prices.mjs
 *
 * The worker runs the same refresh on its own schedule; this is for a manual
 * pull. See src/trading/allocation-store.mjs.
 */
import { createPool, initializeSchema } from './src/db.mjs';
import { refreshResearchPrices } from './src/trading/allocation-store.mjs';

const pool = createPool(process.env.DATABASE_URL);
try {
  await initializeSchema(pool);
  const results = await refreshResearchPrices(pool, {
    log: (line) => process.stdout.write(`${line}\n`),
  });
  if (results.some((result) => result.error)) process.exitCode = 1;
} finally {
  await pool.end();
}
