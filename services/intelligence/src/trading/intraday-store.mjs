import {
  refreshIntradayReview,
  archiveIntradayExecutionEvidence,
} from './intraday-review.mjs';
import { acquireClient, releaseClient } from '../db.mjs';
import { withTransaction } from '../db.mjs';
import { readUniverse } from './universe-store.mjs';
import {
  advanceIntraday,
  advanceIntradayExitStudies,
  ensureIntraday,
  rotateIntradayWatch,
  intradaySession,
} from './intraday-engine.mjs';
import { syncBrokerIntraday } from './broker-intraday.mjs';
import {
  createKisRealtimeClient,
  createRealtimeBuffer,
} from './kis-realtime.mjs';
import { withDeadline } from '../lib/deadline.mjs';
import { readBrokerState, persistBrokerState } from './broker-state-store.mjs';
import {
  readIntradayEventContext,
  enrichIntradayEvents,
} from './intraday-events.mjs';

export function intradayCadenceMs(now) {
  return ['KRW', 'USD'].some((currency) => intradaySession(currency, now).open)
    ? 5_000
    : 60_000;
}

export function intradayNeedsRestBars(asset, now, firstRequiredAt = null) {
  const bars = asset?.bars ?? [];
  const quoteAge = now - Date.parse(asset?.at ?? '');
  if (
    asset?.provider !== 'KIS paper WebSocket' ||
    !Number.isFinite(quoteAge) ||
    quoteAge < 0 ||
    quoteAge > 10_000 ||
    bars.length < 6
  )
    return true;
  const session = intradaySession(asset.currency, now);
  const lastMinute = Math.floor(now / 60_000) * 60_000 - 60_000;
  const recentStart = lastMinute - 20 * 60_000;
  const requiredStart = Number.isFinite(firstRequiredAt)
    ? Math.min(recentStart, firstRequiredAt)
    : recentStart;
  // The official recent-minute query covers a bounded window. Restore only
  // reported bars, including older gaps needed by unfinished observations.
  const from = Math.max(session.start, lastMinute - 44 * 60_000, requiredStart);
  const observed = new Set(bars.map((bar) => Date.parse(bar.at)));
  for (let minute = from; minute <= lastMinute; minute += 60_000)
    if (!observed.has(minute)) return true;
  return false;
}

export async function readIntradayEvidence(pool) {
  const result =
    await pool.query(`SELECT policy_version,configuration_key,payload->>'cohort' AS cohort,
    payload->>'currency' AS currency,payload->>'variant' AS variant,(payload->>'accepted')::boolean AS accepted,
    COALESCE(payload->>'outcomePolicy','legacy') AS outcome_policy,
    payload->>'comparisonVersion' AS comparison_version,payload->>'comparisonRegisteredAt' AS comparison_registered_at,
    COUNT(*)::int AS signals,
    COUNT(*) FILTER (WHERE payload#>>'{outcome,status}'='closed')::int AS closed,
    COUNT(*) FILTER (WHERE payload#>>'{outcome,status}'='data_gap')::int AS gaps,
    AVG((payload#>>'{outcome,netR}')::numeric) FILTER (WHERE payload#>>'{outcome,status}'='closed')::float AS average_net_r
    FROM intraday_observations GROUP BY 1,2,3,4,5,6,7,8,9 ORDER BY 1,2,3,4,5,6,7,8,9`);
  return {
    updatedAt: new Date().toISOString(),
    basis: 'shadow-observation-assumed-costs',
    actualBrokerFills: false,
    automaticPromotion: false,
    groups: result.rows,
  };
}

export async function commitIntradayFrame(
  pool,
  assets,
  { universe, feed, references, eventContext, now = Date.now() } = {},
) {
  eventContext ??= await readIntradayEventContext(pool, assets, now);
  return withTransaction(pool, async (client) => {
    const state = await readBrokerState(client, { lock: true });
    if (!state) return null;
    const r = ensureIntraday(state, now);
    rotateIntradayWatch(state, universe, now);
    const allowed = new Set(r.watch.map((a) => a.symbol));
    const enriched = assets
      .filter((a) => allowed.has(a.symbol))
      .map((a) =>
        enrichIntradayEvents(
          { ...r.watch.find((i) => i.symbol === a.symbol), ...a },
          eventContext,
          r.quotes?.[a.symbol],
          now,
        ),
      );
    r.eventContextRequired = true;
    const changed = advanceIntraday(state, enriched, now);
    const exitStudyChanges = advanceIntradayExitStudies(state, enriched, now);
    const archivedObservations = [...changed, ...exitStudyChanges];
    r.feed = feed ?? r.feed;
    r.references = references ?? r.references ?? {};
    syncBrokerIntraday(state, now);
    if (archivedObservations.length)
      await client.query(
        `INSERT INTO intraday_observations (id,policy_version,configuration_key,symbol,session_date,payload)
      SELECT x.id,x.policy,x.config,x.symbol,x.day::date,x.payload FROM jsonb_to_recordset($1::jsonb)
      AS x(id text,policy text,config text,symbol text,day text,payload jsonb)
      ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW()`,
        [
          JSON.stringify(
            archivedObservations.map((o) => ({
              id: o.id,
              policy: o.policyVersion,
              config: o.configurationKey,
              symbol: o.symbol,
              day: o.sessionDate,
              payload: o,
            })),
          ),
        ],
      );
    const bars = [];
    r.archivedThrough ??= {};
    r.archivedBarTimes ??= {};
    r.barArchivePolicy = 'known-minute-backfill-v2';
    for (const symbol of Object.keys(r.archivedBarTimes))
      if (!allowed.has(symbol)) delete r.archivedBarTimes[symbol];
    for (const a of enriched) {
      const archived = new Set(r.archivedBarTimes[a.symbol] ?? []);
      for (const b of a.bars ?? [])
        if (Number.isFinite(Date.parse(b.at)) && !archived.has(b.at)) {
          bars.push({ symbol: a.symbol, at: b.at, payload: b });
          archived.add(b.at);
        }
      r.archivedBarTimes[a.symbol] = [...archived]
        .sort((a, b) => a.localeCompare(b))
        .slice(-420);
      if (a.bars?.length) r.archivedThrough[a.symbol] = a.bars.at(-1).at;
    }
    if (bars.length)
      await client.query(
        `INSERT INTO intraday_market_bars (symbol,bar_at,payload)
      SELECT x.symbol,x.at::timestamptz,x.payload FROM jsonb_to_recordset($1::jsonb) AS x(symbol text,at text,payload jsonb)
      ON CONFLICT(symbol,bar_at) DO NOTHING`,
        [JSON.stringify(bars)],
      );
    await persistBrokerState(client, state);
    await refreshIntradayReview(
      client,
      state,
      now,
      ['KRW', 'USD'].map((c) => intradaySession(c, now).day),
    );
    await client.query(
      "INSERT INTO intraday_runtime(id,payload) VALUES ('global',$1::jsonb) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW()",
      [JSON.stringify(r)],
    );
    return {
      watch: r.watch,
      changed: changed.length,
      brokerWork: state.brokerPaper?.intraday?.trades.some((t) =>
        ['awaiting_entry', 'open', 'exiting'].includes(t.status),
      ),
    };
  });
}

export function createIntradayRunner(
  pool,
  { adapter, now = Date.now, WebSocketImpl, onBrokerWork } = {},
) {
  const clock = now;
  const buffer = createRealtimeBuffer();
  const realtime = adapter
    ? createKisRealtimeClient({
        adapter,
        WebSocketImpl,
        now: clock,
        onTick: (t) => {
          buffer.ingest(t);
          if (t.kind === 'book') adapter.setRealtimeBook?.(t);
        },
      })
    : null;
  let busy = false,
    stopped = false,
    nextAt = 0,
    fallbackAt = 0,
    fallbackIndex = 0,
    brokerWork = null,
    fallbackWork = null;
  const hydrated = new Set();
  let eventContext = null;
  const run = async () => {
    if (busy || stopped || clock() < nextAt) return;
    busy = true;
    nextAt = clock() + intradayCadenceMs(clock());
    let client,
      locked = false;
    try {
      client = await acquireClient(pool);
      locked = (
        await client.query('SELECT pg_try_advisory_lock(20261006) AS locked')
      ).rows[0].locked;
      if (!locked) return;
      const state = await readBrokerState(client);
      if (!state) return;
      const universe = await readUniverse(pool),
        watch = rotateIntradayWatch(state, universe, clock());
      // Buffer pruning removes idle symbols. Their hydration markers must
      // expire too, so a returning symbol reloads its durable session bars.
      const watchedSessions = new Set(
        watch.map(
          (a) => `${a.symbol}:${intradaySession(a.currency, clock()).day}`,
        ),
      );
      for (const key of hydrated)
        if (!watchedSessions.has(key)) hydrated.delete(key);
      for (const a of watch) {
        const key = `${a.symbol}:${intradaySession(a.currency, clock()).day}`;
        if (hydrated.has(key)) continue;
        const rows = (
          await client.query(
            'SELECT payload FROM intraday_market_bars WHERE symbol=$1 AND bar_at >= $2::timestamptz ORDER BY bar_at DESC LIMIT 420',
            [
              a.symbol,
              new Date(
                intradaySession(a.currency, clock()).start,
              ).toISOString(),
            ],
          )
        ).rows;
        buffer.mergeBars(
          a.symbol,
          rows.map((r) => r.payload).reverse(),
          clock(),
        );
        hydrated.add(key);
      }
      if (hydrated.size > 500) hydrated.clear();
      await realtime?.update(watch);
      buffer.prune(watch);
      const assets = buffer.snapshot(watch, clock());
      if (
        !eventContext ||
        clock() - eventContext.knownAt >= 30000 ||
        assets.some((a) => !eventContext.symbols.includes(a.symbol))
      ) {
        eventContext = await readIntradayEventContext(pool, watch, clock());
      }
      const result = await commitIntradayFrame(pool, assets, {
        universe,
        feed: realtime?.status() ?? { state: 'unconfigured' },
        references: buffer.references(clock()),
        eventContext,
        now: clock(),
      });
      // Keep committing fresh frames while broker REST calls are in flight.
      // The durable order runner owns submission serialization and idempotency.
      if (result?.brokerWork && onBrokerWork && !brokerWork)
        brokerWork = Promise.resolve()
          .then(onBrokerWork)
          .catch(() => {
            process.stderr.write(
              '[intraday] Broker work failed; durable order state retained.\n',
            );
          })
          .finally(() => {
            brokerWork = null;
          });
      // REST bootstrap/fallback is bounded to one symbol per 10s. WebSocket
      // quotes do not use the REST budget; actual orders and reconciliation do.
      const live = watch.filter(
        (a) => intradaySession(a.currency, clock()).open,
      );
      if (
        adapter &&
        !fallbackWork &&
        live.length &&
        clock() >= fallbackAt &&
        (adapter.requestBudget?.().pending ?? 0) < 2
      ) {
        fallbackAt = clock() + 10_000;
        const a = live[fallbackIndex++ % live.length];
        const existing = assets.find((q) => q.symbol === a.symbol);
        const firstRequiredAt = Math.min(
          ...(state.intraday?.observations ?? [])
            .filter((o) => o.symbol === a.symbol && o.outcome.status === 'open')
            .map((o) => Math.ceil(Date.parse(o.signalAt) / 60_000) * 60_000),
        );
        if (intradayNeedsRestBars(existing, clock(), firstRequiredAt)) {
          fallbackWork = withDeadline(
            async (signal) => {
              const input = {
                symbol: a.symbol,
                market: a.market,
                exchange: a.exchange,
                signal,
              };
              const bars =
                a.currency === 'KRW'
                  ? await adapter.getDomesticMinuteBars(input)
                  : await adapter.getUsMinuteBars(input);
              signal.throwIfAborted();
              if (stopped) return;
              buffer.mergeBars(a.symbol, bars, clock());
              const q = await adapter.getQuote(input);
              signal.throwIfAborted();
              if (stopped) return;
              buffer.fallbackQuote(q);
            },
            { timeoutMs: 15_000, message: '장중 REST 시세 보완 시간 초과' },
          )
            .catch(() => undefined)
            .finally(() => {
              fallbackWork = null;
            });
        }
      }
      return result;
    } finally {
      if (locked)
        await client
          .query('SELECT pg_advisory_unlock(20261006)')
          .catch(() => undefined);
      releaseClient(client);
      busy = false;
    }
  };
  return Object.assign(run, {
    stop: () => {
      stopped = true;
      realtime?.stop();
    },
    status: () => realtime?.status() ?? { state: 'unconfigured' },
    busy: () => busy || Boolean(brokerWork) || Boolean(fallbackWork),
    settled: () => Promise.all([brokerWork, fallbackWork]),
  });
}

export async function readIntradayReview(pool) {
  return (
    (
      await pool.query(
        "SELECT payload->'review' AS review FROM intraday_runtime WHERE id='global'",
      )
    ).rows[0]?.review ?? null
  );
}

export async function initializeIntradayExecutionEvidence(pool) {
  await withTransaction(pool, async (client) => {
    const state = await readBrokerState(client, { lock: true });
    if (!state?.brokerPaper?.intraday) return;
    for (const map of Object.values(state.intradayEvidenceBefore)) map.clear();
    await archiveIntradayExecutionEvidence(client, state);
  });
}
