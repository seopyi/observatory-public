import { loadConfig } from './src/config.mjs';
import { runKisPaperPreflight } from './src/trading/kis-paper-preflight.mjs';

const config = loadConfig();
const report = await runKisPaperPreflight({
  ...config.kisPaper,
  timeoutMs: config.fetchTimeoutMs,
  submissionEnabled: false,
});

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.readOnlyReady ? 0 : 2;
