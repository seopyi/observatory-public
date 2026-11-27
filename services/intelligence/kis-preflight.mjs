import { loadConfig } from './src/config.mjs';
import { runKisPaperPreflight } from './src/trading/kis-paper-preflight.mjs';
import { createPool } from './src/db.mjs';
import { createCoordinatedKisPaperAdapter } from './src/trading/kis-coordinated-adapter.mjs';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
try {
  const adapter = config.kisPaper.credentialsConfigured
    ? createCoordinatedKisPaperAdapter({ ...config.kisPaper, pool, timeoutMs: config.fetchTimeoutMs, submissionEnabled: false })
    : null;
  const report = await runKisPaperPreflight({ ...config.kisPaper, adapter, submissionEnabled: false });
  process.stdout.write(`${JSON.stringify({ ...report, requestBudget: adapter?.requestBudget() ?? null }, null, 2)}\n`);
  process.exitCode = report.readOnlyReady ? 0 : 2;
} finally {
  await pool.end();
}
