import { acquireClient, releaseClient } from '../db.mjs';
import { createHash } from 'node:crypto';
import { withTransaction } from '../db.mjs';
import { withDeadline } from '../lib/deadline.mjs';
import { createMarketTradingReader } from './market-reader.mjs';
import {
  createMarketState,
  marketCommand,
  MARKET_SESSION,
  updateMarketState,
  upgradeEvidenceState,
} from './market-engine.mjs';
import { createMarketProvider } from './market-data.mjs';
import { readUniverse, assetsForCollection } from './universe-store.mjs';
import { universeSummary } from './universe.mjs';
import { marketItemMatchBasis } from './event-linking.mjs';
import { assessEventRisk } from './event-risk.mjs';
import { assessEventIntelligence } from './event-intelligence.mjs';
import { readEventInputs } from './event-intelligence-store.mjs';
import {
  marketNews,
  marketEventsForStocks,
  marketEventCoverage,
} from './market-events-store.mjs';
export {
  marketNews,
  marketEventsForStocks,
  marketEventCoverage,
} from './market-events-store.mjs';
import { readFinancialReports } from '../adapters/dart-financials.mjs';
import { assessFinancials } from './financial-assessment.mjs';
import {
  configureBrokerPaper,
  ensureBrokerPaperBook,
  establishBrokerPaperBaseline,
  releaseKillSwitch,
  resolveUnknownBrokerCancellation,
} from './broker-paper.mjs';
import {
  applyBrokerPaperAccountSnapshots,
  BROKER_PAPER_ACCOUNTS,
  collectBrokerPaperAccountSnapshots,
} from './broker-paper-runtime.mjs';
import { startBrokerPaperExperiment } from './broker-paper-experiment.mjs';
import { startBrokerIntraday } from './broker-intraday.mjs';
import {
  startBrokerPositions,
  positionCollectionAssets,
} from './broker-positions.mjs';
import { recoverBrokerPaperExperiment } from './broker-paper-recovery.mjs';
import { compactArchivedComparisonHistory } from './comparison-history-store.mjs';
import {
  compactComparisonMarketData,
  readBrokerState,
  persistBrokerState,
  attachBrokerState,
  brokerContext,
} from './broker-state-store.mjs';

export async function initializeMarketTrading(
  pool,
  { brokerPaperReadiness = null } = {},
) {
  await withTransaction(pool, async (client) => {
    const result = await client.query(
      `INSERT INTO paper_trading_sessions (id, payload) VALUES ($1, $2::jsonb)
      ON CONFLICT (id) DO NOTHING RETURNING id`,
      [MARKET_SESSION, JSON.stringify(createMarketState())],
    );
    if (result.rows.length) {
      // Keep the historical synthetic balances intact, and stop its autonomous timer.
      await client.query(`UPDATE paper_trading_sessions SET payload=jsonb_set(payload, '{status}', '"paused"'::jsonb)
        WHERE id='default'`);
    }
    const row = (
      await client.query(
        'SELECT payload,broker_payload,broker_context FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
        [MARKET_SESSION],
      )
    ).rows[0];
    const current = attachBrokerState(row);
    const upgraded = upgradeEvidenceState(current);
    let changed = upgraded !== current;
    changed = compactComparisonMarketData(upgraded) || changed;
    changed =
      (await compactArchivedComparisonHistory(client, upgraded)) || changed;
    if (brokerPaperReadiness) {
      const book = ensureBrokerPaperBook(upgraded);
      const before = JSON.stringify(book.readiness);
      configureBrokerPaper(book, brokerPaperReadiness);
      changed ||= before !== JSON.stringify(book.readiness);
    }
    if (changed)
      await client.query(
        'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
        [JSON.stringify(upgraded), MARKET_SESSION],
      );
    else if (!row.broker_payload || !row.broker_context)
      await client.query(
        'UPDATE paper_trading_sessions SET broker_payload=$1::jsonb,broker_context=$2::jsonb,broker_revision=broker_revision+1 WHERE id=$3',
        [
          JSON.stringify(upgraded.brokerPaper),
          JSON.stringify(brokerContext(upgraded)),
          MARKET_SESSION,
        ],
      );
  });
}

export async function updateBrokerPaperReadiness(
  pool,
  readiness,
  now = Date.now(),
) {
  return withTransaction(pool, async (client) => {
    const state = await readBrokerState(client, { lock: true });
    if (!state) return null;
    const book = ensureBrokerPaperBook(state, now);
    const before = JSON.stringify({
      readiness: book.readiness,
      killSwitches: book.killSwitches,
      audit: book.audit,
    });
    configureBrokerPaper(book, readiness, now);
    recoverBrokerPaperExperiment(book, now);
    const after = JSON.stringify({
      readiness: book.readiness,
      killSwitches: book.killSwitches,
      audit: book.audit,
    });
    if (before !== after || book.intraday?.enabled)
      await persistBrokerState(client, state);
    return book.readiness;
  });
}

export async function refreshBrokerPaperState(
  pool,
  adapter,
  now = Date.now(),
  options = {},
) {
  const collectionClock = Date.now();
  const completionClock =
    options.clock ?? (() => now + Math.max(0, Date.now() - collectionClock));
  const initialState = await readBrokerState(pool);
  if (!initialState) return [];
  const initialBook = ensureBrokerPaperBook(initialState, now);
  const results = [];
  await collectBrokerPaperAccountSnapshots(adapter, {
    accounts: BROKER_PAPER_ACCOUNTS,
    ...options,
    baselines: initialBook.accountBaselines,
    now,
    onSnapshot: async (snapshot) => {
      options.signal?.throwIfAborted();
      await withTransaction(pool, async (client) => {
        const state = await readBrokerState(client, { lock: true });
        if (!state) return;
        const book = ensureBrokerPaperBook(state, now);
        options.signal?.throwIfAborted();
        results.push(
          ...applyBrokerPaperAccountSnapshots(
            book,
            [snapshot],
            completionClock(),
          ),
        );
        await persistBrokerState(client, state);
      });
    },
  });
  return results;
}

export async function recordBrokerPaperRun(pool, result, now = Date.now()) {
  const report = {
    at: new Date(now).toISOString(),
    status: result?.state ?? result?.kind ?? 'waiting',
    reason: result?.reason ?? null,
    code: result?.code ?? null,
    symbol: result?.symbol ?? null,
    side: result?.side ?? null,
    clientOrderId: result?.clientOrderId ?? null,
  };
  await pool.query(
    "UPDATE paper_trading_sessions SET broker_payload=jsonb_set(COALESCE(broker_payload,payload->'brokerPaper'),'{lastRun}',$1::jsonb),broker_revision=broker_revision+1 WHERE id=$2",
    [JSON.stringify(report), MARKET_SESSION],
  );
  return report;
}

async function save(client, before, state) {
  const previousAccounts = [before, ...Object.values(before.comparisons ?? {})];
  const nextAccounts = [state, ...Object.values(state.comparisons ?? {})];
  const previousOrders = new Set(
    previousAccounts.flatMap((item) => item.orders.map((o) => o.id)),
  );
  const previousEvents = new Set(
    previousAccounts.flatMap((item) => item.events.map((o) => o.id)),
  );
  for (const order of nextAccounts
    .flatMap((item) => item.orders)
    .filter((item) => !previousOrders.has(item.id))) {
    await client.query(
      'INSERT INTO paper_trading_orders (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
      [order.id, MARKET_SESSION, JSON.stringify(order)],
    );
  }
  for (const event of nextAccounts
    .flatMap((item) => item.events)
    .filter((item) => !previousEvents.has(item.id))) {
    await client.query(
      'INSERT INTO paper_trading_events (id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
      [event.id, MARKET_SESSION, JSON.stringify(event)],
    );
  }
  await compactArchivedComparisonHistory(client, state);
  await client.query(
    'UPDATE paper_trading_sessions SET payload=$1::jsonb, updated_at=NOW() WHERE id=$2',
    [JSON.stringify(state), MARKET_SESSION],
  );
}

export async function commitMarketFrame(pool, frame, now = Date.now()) {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload,broker_payload,broker_context FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const before = attachBrokerState(result.rows[0]);
    if (
      before.marketData.checkedAt &&
      Date.parse(frame.collectedAt) <= Date.parse(before.marketData.checkedAt)
    )
      return before;
    const state = updateMarketState(before, frame, now);
    await save(client, before, state);
    return state;
  });
}

export function validateMarketTradingCommand(command) {
  const review = command?.action === 'review';
  const proposal = ['strategy_apply', 'strategy_cancel'].includes(
    command?.action,
  );
  const allowedKeys = ['configure', 'strategy_propose'].includes(
    command?.action,
  )
    ? ['action', 'requestId', 'config']
    : proposal
      ? ['action', 'requestId', 'proposalId']
      : review
        ? ['action', 'requestId', 'recommendationId', 'verdict', 'note']
        : ['action', 'requestId'];
  if (
    !command ||
    typeof command !== 'object' ||
    Array.isArray(command) ||
    ![
      'start',
      'pause',
      'stop',
      'configure',
      'review',
      'strategy_propose',
      'strategy_cancel',
      'strategy_apply',
    ].includes(command.action) ||
    typeof command.requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId,
    ) ||
    Object.keys(command).some((key) => !allowedKeys.includes(key)) ||
    (['configure', 'strategy_propose'].includes(command.action) &&
      (!command.config ||
        typeof command.config !== 'object' ||
        Array.isArray(command.config))) ||
    (proposal &&
      (typeof command.proposalId !== 'string' ||
        !/^strategy-[a-f0-9-]{36}$/.test(command.proposalId))) ||
    (review &&
      (typeof command.recommendationId !== 'string' ||
        !command.recommendationId.trim() ||
        command.recommendationId.length > 1_000 ||
        !['approve', 'reject', 'hold'].includes(command.verdict) ||
        (command.note !== undefined &&
          (typeof command.note !== 'string' || command.note.length > 500))))
  )
    throw new Error('유효한 매매 명령과 고유 요청 번호가 필요합니다.');
  return command;
}

export function validateBrokerPaperCommand(command) {
  const intradayStart = [
    'broker_start_intraday',
    'broker_start_positions',
  ].includes(command?.action);
  const baseline = command?.action === 'broker_baseline';
  const release = command?.action === 'broker_release_kill_switch';
  const resolveCancel = command?.action === 'broker_resolve_unknown_cancel';
  const experimentStart = [
    'broker_start_experiment',
    'broker_start_intraday',
    'broker_start_positions',
  ].includes(command?.action);
  const allowedKeys = intradayStart
    ? ['action', 'requestId', 'actor', 'reason']
    : experimentStart
      ? ['action', 'requestId', 'actor', 'reason', 'currency']
      : baseline
        ? ['action', 'requestId', 'accountId', 'actor', 'reason']
        : release
          ? ['action', 'requestId', 'scope', 'targetId', 'actor', 'reason']
          : resolveCancel
            ? ['action', 'requestId', 'clientOrderId', 'actor', 'reason']
            : [];
  const validText = (value, maximum) =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximum;
  if (
    !command ||
    typeof command !== 'object' ||
    Array.isArray(command) ||
    (!baseline && !release && !resolveCancel && !experimentStart) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      command.requestId ?? '',
    ) ||
    Object.keys(command).some((key) => !allowedKeys.includes(key)) ||
    !validText(command.actor, 100) ||
    !validText(command.reason, 500) ||
    (baseline && !['paper-krw', 'paper-usd'].includes(command.accountId)) ||
    (experimentStart &&
      command.currency != null &&
      !['KRW', 'USD'].includes(command.currency)) ||
    (release && !['system', 'account', 'strategy'].includes(command.scope)) ||
    (release &&
      command.scope !== 'system' &&
      !validText(command.targetId, 200)) ||
    (release && command.scope === 'system' && command.targetId != null) ||
    (resolveCancel && !validText(command.clientOrderId, 200))
  )
    throw new Error('broker paper 안전 명령 형식이 올바르지 않습니다.');
  return true;
}

export function marketTradingCommandSignature(command) {
  validateMarketTradingCommand(command);
  const orderedConfig =
    command.config &&
    Object.fromEntries(
      Object.entries(command.config).sort(([a], [b]) => a.localeCompare(b)),
    );
  return createHash('sha256')
    .update(
      JSON.stringify({
        session: MARKET_SESSION,
        action: command.action,
        config: orderedConfig,
        proposalId: command.proposalId,
        recommendationId: command.recommendationId,
        verdict: command.verdict,
        note: command.note,
      }),
    )
    .digest('hex');
}

export async function commandMarketTrading(pool, command, now = Date.now()) {
  validateMarketTradingCommand(command);
  const signature = marketTradingCommandSignature(command);
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      'SELECT payload,broker_payload,broker_context FROM paper_trading_sessions WHERE id=$1 FOR UPDATE',
      [MARKET_SESSION],
    );
    const before = attachBrokerState(result.rows[0]);
    const prior = await client.query(
      'SELECT signature FROM paper_trading_commands WHERE request_id=$1',
      [command.requestId],
    );
    if (prior.rows.length) {
      if (prior.rows[0].signature !== signature)
        throw new Error('같은 요청 번호를 다른 명령에 사용할 수 없습니다.');
      return;
    }
    const state = marketCommand(
      before,
      command,
      Math.max(now, Date.parse(before.updatedAt) + 1),
    );
    await save(client, before, state);
    await client.query(
      'INSERT INTO paper_trading_commands (request_id,signature) VALUES ($1,$2)',
      [command.requestId, signature],
    );
  });
}

export function brokerPaperCommandSignature(command) {
  validateBrokerPaperCommand(command);
  return createHash('sha256')
    .update(
      JSON.stringify({
        session: MARKET_SESSION,
        action: command.action,
        accountId: command.accountId,
        currency: command.currency,
        scope: command.scope,
        targetId: command.targetId,
        clientOrderId: command.clientOrderId,
        actor: command.actor,
        reason: command.reason,
      }),
    )
    .digest('hex');
}

export async function commandBrokerPaper(pool, command, now = Date.now()) {
  validateBrokerPaperCommand(command);
  const signature = brokerPaperCommandSignature(command);
  return withTransaction(pool, async (client) => {
    const state = await readBrokerState(client, { lock: true });
    if (!state) throw new Error('broker paper 원장을 찾을 수 없습니다.');
    const prior = await client.query(
      'SELECT signature FROM paper_trading_commands WHERE request_id=$1',
      [command.requestId],
    );
    if (prior.rows.length) {
      if (prior.rows[0].signature !== signature)
        throw new Error('같은 요청 번호를 다른 명령에 사용할 수 없습니다.');
      return;
    }
    const book = ensureBrokerPaperBook(state, now);
    if (command.action === 'broker_start_experiment')
      startBrokerPaperExperiment(state, command, now);
    else if (command.action === 'broker_start_intraday')
      startBrokerIntraday(state, command, now);
    else if (command.action === 'broker_start_positions')
      startBrokerPositions(state, command, now);
    else if (command.action === 'broker_baseline')
      establishBrokerPaperBaseline(
        book,
        {
          accountId: command.accountId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    else if (command.action === 'broker_release_kill_switch')
      releaseKillSwitch(
        book,
        {
          scope: command.scope,
          id: command.targetId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    else
      resolveUnknownBrokerCancellation(
        book,
        {
          clientOrderId: command.clientOrderId,
          actor: command.actor,
          reason: command.reason,
        },
        now,
      );
    await persistBrokerState(client, state);
    if (command.action === 'broker_start_intraday')
      await client.query(
        "INSERT INTO intraday_runtime(id,payload) VALUES ('global',$1::jsonb) ON CONFLICT(id) DO NOTHING",
        [JSON.stringify(state.intraday)],
      );
    await client.query(
      'INSERT INTO paper_trading_commands (request_id,signature) VALUES ($1,$2)',
      [command.requestId, signature],
    );
  });
}

export function createMarketRunner(
  pool,
  {
    collect = createMarketProvider(),
    now = Date.now,
    collectionTimeoutMs = 120_000,
    loadEventInputs = readEventInputs,
  } = {},
) {
  let busy = false;
  let nextCheckAt = 0;
  let failures = 0;
  return async function run() {
    if (busy || now() < nextCheckAt) return;
    busy = true;
    let client;
    let locked = false;
    let collectionProgress = null;
    try {
      client = await acquireClient(pool);
      locked = (
        await client.query('SELECT pg_try_advisory_lock(20260912) AS locked')
      ).rows[0].locked;
      if (!locked) {
        nextCheckAt = now() + 5_000;
        return;
      }
      const result = await client.query(
        'SELECT payload,broker_payload,broker_context FROM paper_trading_sessions WHERE id=$1',
        [MARKET_SESSION],
      );
      const state = attachBrokerState(result.rows[0]);
      if (!state) {
        nextCheckAt = now() + 5_000;
        return;
      }
      const checkedAt = Date.parse(state.marketData.checkedAt ?? '');
      if (Number.isFinite(checkedAt) && now() < checkedAt + 60_000) {
        // The database stays authoritative after restarts and across API instances.
        // Between due times, even opening a connection would be wasted work.
        nextCheckAt = Math.min(checkedAt + 60_000, now() + 60_000);
        failures = 0;
        return;
      }
      // Only read/collect inside the deadline. The durable commit stays below:
      // a timed-out provider resolving later cannot mutate the trading ledger.
      const frame = await withDeadline(
        async (signal) => {
          const universe = await readUniverse(pool);
          signal.throwIfAborted();
          const frame = await collect(
            positionCollectionAssets(
              assetsForCollection(universe, state, now()),
              state,
              now(),
            ),
            {
              signal,
              onProgress: (value) => {
                if (!signal.aborted) collectionProgress = value;
              },
            },
          );
          signal.throwIfAborted();
          if (
            frame.collectionCoverage &&
            !Object.values(frame.collectionCoverage).some((p) => p.usable > 0)
          )
            throw new Error('market_collection_has_no_usable_prices');
          frame.universe = universeSummary(universe);
          const [
            news,
            eventCoverage,
            officialEvents,
            eventInputs,
            financialReports,
          ] = await Promise.all([
            marketNews(pool),
            marketEventCoverage(pool, now()),
            marketEventsForStocks(
              pool,
              frame.instruments.map((item) => item.stockCode),
              frame.instruments.map((item) => item.symbol),
            ),
            loadEventInputs(
              pool,
              frame.instruments.map((item) => item.symbol),
              now(),
            ),
            readFinancialReports(
              pool,
              frame.instruments.map((item) => item.symbol),
              now(),
            ),
          ]);
          signal.throwIfAborted();
          frame.eventCoverage = eventCoverage;
          frame.eventIntelligenceCoverage = eventInputs.coverage;
          frame.earningsEvidence = eventInputs.earnings;
          for (const instrument of frame.instruments) {
            if (instrument.currency === 'KRW') {
              instrument.financialAssessment = assessFinancials(
                financialReports.get(instrument.symbol),
                now(),
              );
            }
            const relatedNews = news.flatMap((item) => {
              const matchBasis = marketItemMatchBasis(item, instrument);
              return matchBasis ? [{ ...item, matchBasis }] : [];
            });
            const relatedEvents = officialEvents.flatMap((item) => {
              const matchBasis = marketItemMatchBasis(item, instrument);
              return matchBasis ? [{ ...item, matchBasis }] : [];
            });
            const evidence = [
              ...new Map(
                [...relatedEvents, ...relatedNews].map((item) => [
                  item.id,
                  item,
                ]),
              ).values(),
            ];
            const importedFacts =
              eventInputs.facts.get(instrument.symbol) ?? [];
            for (const item of evidence) {
              item.facts = [
                ...(item.facts ?? []),
                ...importedFacts.filter(
                  (fact) =>
                    ['consensus', 'previous'].includes(fact.role) ||
                    fact.eventId === item.id ||
                    fact.eventId === item.eventKey,
                ),
              ];
            }
            instrument.relatedNews = evidence.slice(0, 3);
            const stockCoverage =
              instrument.currency === 'USD'
                ? eventInputs.coverage.find(
                    (source) =>
                      source.role === 'stock-disclosure' &&
                      source.symbol === instrument.symbol,
                  )
                : eventCoverage;
            instrument.eventRisk = assessEventRisk(
              evidence,
              stockCoverage,
              now(),
            );
            instrument.eventIntelligence = assessEventIntelligence({
              instrument,
              items: evidence,
              previousEvents:
                state.instruments.find(
                  (previous) => previous.symbol === instrument.symbol,
                )?.eventIntelligence?.events ?? [],
              schedules: eventInputs.schedules,
              coverage: eventInputs.coverage,
              eventRisk: instrument.eventRisk,
              now: now(),
            });
          }
          frame.collectedAt = new Date(now()).toISOString();
          return frame;
        },
        {
          timeoutMs: collectionTimeoutMs,
          message: 'market_collection_timeout',
        },
      );
      const committed = await commitMarketFrame(pool, frame, now());
      const committedAt = Date.parse(committed.marketData.checkedAt ?? '');
      nextCheckAt = Number.isFinite(committedAt)
        ? Math.min(Math.max(now(), committedAt + 60_000), now() + 60_000)
        : now() + 60_000;
      failures = 0;
      return committed;
    } catch (error) {
      failures += 1;
      nextCheckAt =
        now() + Math.min(60_000, 5_000 * 2 ** Math.min(failures - 1, 4));
      process.stderr.write(
        `[market-paper] ${error?.name === 'TimeoutError' ? 'Collection timed out' : 'Collection or commit failed'}; retry in ${nextCheckAt - now()}ms; no fabricated prices or partial fills saved.${collectionProgress ? ` progress=${JSON.stringify(collectionProgress)}` : ''}\n`,
      );
    } finally {
      if (locked)
        await client
          .query('SELECT pg_advisory_unlock(20260912)')
          .catch(() => undefined);
      releaseClient(client);
      busy = false;
    }
  };
}

const readers = new WeakMap();

export function readMarketTrading(pool) {
  let read = readers.get(pool);
  if (!read) {
    read = createMarketTradingReader(pool, {
      loadNews: () => marketNews(pool),
    });
    readers.set(pool, read);
  }
  return read();
}
