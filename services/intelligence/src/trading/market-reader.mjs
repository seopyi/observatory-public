import { MARKET_SESSION } from './market-engine.mjs';
import {
  buildMarketTradingView,
  refreshMarketBrokerView,
} from './market-view.mjs';
import { attachBrokerState } from './broker-state-store.mjs';

const versions = (rows) =>
  JSON.stringify(
    rows
      .map(({ id, revision, updated_at }) => [id, revision, updated_at])
      .sort(([a], [b]) => a.localeCompare(b)),
  );

const brokerVersions = (rows) =>
  rows
    .filter((r) => r.id === MARKET_SESSION && r.broker_revision !== undefined)
    .map((r) => ({ id: 'broker-state', revision: r.broker_revision }));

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
        `SELECT id, market_revision::text AS revision,broker_revision::text AS broker_revision, updated_at::text AS updated_at
           FROM paper_trading_sessions WHERE id IN ($1,'default')`,
        [MARKET_SESSION],
      );
      const runtime = await pool.query(
        "SELECT id,xmin::text AS revision,updated_at::text AS updated_at FROM intraday_runtime WHERE id='global'",
      );
      const rootVersion = versions(result.rows);
      result.rows.push(...brokerVersions(result.rows));
      result.rows.push(
        ...runtime.rows.map((r) => ({ ...r, id: 'intraday-runtime' })),
      );
      if (
        rootVersion === cached.rootVersion &&
        versions(result.rows) !== cached.version
      ) {
        const [latest, broker] = await Promise.all([
          pool.query(
            "SELECT id,payload,xmin::text AS revision,updated_at::text AS updated_at FROM intraday_runtime WHERE id='global'",
          ),
          pool.query(
            'SELECT broker_payload,broker_context,broker_revision::text AS broker_revision FROM paper_trading_sessions WHERE id=$1',
            [MARKET_SESSION],
          ),
        ]);
        cached.brokerPaper =
          broker.rows[0]?.broker_payload ?? cached.brokerPaper;
        cached.hybridExperiment =
          broker.rows[0]?.broker_context?.hybridExperiment ??
          cached.hybridExperiment;
        cached.intraday = latest.rows[0]?.payload ?? cached.intraday;
        cached.view = refreshMarketBrokerView(
          cached.view,
          {
            intraday: cached.intraday,
            brokerPaper: cached.brokerPaper,
            hybridExperiment: cached.hybridExperiment,
          },
          new Date(now()).toISOString(),
        );
        cached.version = versions([
          ...result.rows.filter(
            (r) => !['intraday-runtime', 'broker-state'].includes(r.id),
          ),
          ...(broker.rows[0]?.broker_revision !== undefined
            ? [{ id: 'broker-state', revision: broker.rows[0].broker_revision }]
            : []),
          ...(latest.rows[0]
            ? [{ ...latest.rows[0], id: 'intraday-runtime' }]
            : []),
        ]);
        if (now() >= newsExpiresAt) {
          const items = await readNews();
          cached.view = {
            ...cached.view,
            collector: {
              connected: true,
              checkedAt: new Date(now()).toISOString(),
              items: items.slice(0, 4),
            },
          };
        }
        return cached.view;
      }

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
        `SELECT id, payload,broker_payload,broker_context,market_revision::text AS revision,broker_revision::text AS broker_revision, updated_at::text AS updated_at
           FROM paper_trading_sessions WHERE id IN ($1,'default')`,
        [MARKET_SESSION],
      ),
      readNews(),
    ]);
    const state = attachBrokerState(
      result.rows.find((row) => row.id === MARKET_SESSION),
    );
    if (!state) throw new Error('Market trading session is missing');
    const rootVersion = versions(result.rows);
    result.rows.push(...brokerVersions(result.rows));
    const runtime = await pool.query(
      "SELECT id,payload,xmin::text AS revision,updated_at::text AS updated_at FROM intraday_runtime WHERE id='global'",
    );
    if (runtime.rows[0]) {
      state.intraday = runtime.rows[0].payload;
      result.rows.push({ ...runtime.rows[0], id: 'intraday-runtime' });
    }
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
    cached = {
      version: versions(result.rows),
      rootVersion,
      brokerPaper: state.brokerPaper,
      hybridExperiment: state.hybridExperiment,
      intraday: state.intraday,
      view,
    };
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
