import { MARKET_SESSION } from './market-engine.mjs';
import { buildMarketTradingView } from './market-view.mjs';

const versions = (rows) =>
  JSON.stringify(
    rows
      .map(({ id, revision, updated_at }) => [id, revision, updated_at])
      .sort(([a], [b]) => a.localeCompare(b)),
  );

// Cache only the public view. The full trading ledger is read under transaction
// locks by the engine, and never reused from this display cache for a decision.
export function createMarketTradingReader(
  pool,
  { loadNews, now = Date.now, newsTtlMs = 30_000 },
) {
  let cached;
  let news;
  let newsExpiresAt = 0;
  let inFlight;

  async function readNews() {
    if (!news || now() >= newsExpiresAt) {
      news = await loadNews();
      newsExpiresAt = now() + newsTtlMs;
    }
    return news;
  }

  async function read() {
    if (cached) {
      // MVCC row identity detects commands and commits from other processes too.
      // Selecting these small columns avoids reading/decompressing the JSONB.
      const result = await pool.query(
        `SELECT id, xmin::text AS revision, updated_at::text AS updated_at
           FROM paper_trading_sessions WHERE id IN ($1,'default')`,
        [MARKET_SESSION],
      );
      if (versions(result.rows) === cached.version) {
        if (now() < newsExpiresAt) return cached.view;
        const items = await readNews();
        cached.view = {
          ...cached.view,
          collector: {
            connected: true,
            checkedAt: new Date(now()).toISOString(),
            items: items.slice(0, 4),
          },
        };
        return cached.view;
      }
    }

    const [result, items] = await Promise.all([
      pool.query(
        `SELECT id, payload, xmin::text AS revision, updated_at::text AS updated_at
           FROM paper_trading_sessions WHERE id IN ($1,'default')`,
        [MARKET_SESSION],
      ),
      readNews(),
    ]);
    const state = result.rows.find((row) => row.id === MARKET_SESSION)?.payload;
    if (!state) throw new Error('Market trading session is missing');
    const archiveOrderCount =
      result.rows.find((row) => row.id === 'default')?.payload?.orderCount ?? 0;
    const view = buildMarketTradingView(
      state,
      archiveOrderCount,
      items,
      new Date(now()).toISOString(),
    );
    // Version and payload come from the same SELECT, including if a commit
    // happened between the small version check and loading the new snapshot.
    cached = { version: versions(result.rows), view };
    return view;
  }

  return function readLatest() {
    if (!inFlight) {
      inFlight = read().finally(() => {
        inFlight = undefined;
      });
    }
    return inFlight;
  };
}
