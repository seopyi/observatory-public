import { loadConfig } from './src/config.mjs';
import { createPool } from './src/db.mjs';
import { readIntradayValidation } from './src/trading/intraday-validation.mjs';
const pool = createPool(loadConfig().databaseUrl);
try {
  process.stdout.write(
    `${JSON.stringify(await readIntradayValidation(pool), null, 2)}\n`,
  );
} finally {
  await pool.end();
}
