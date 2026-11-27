import {
  intradayExecutionEvidence,
  archiveIntradayExecutionEvidence,
} from './intraday-review.mjs';
import { archivePositionEvidence } from './position-evidence-store.mjs';
// Broker work reads its inputs without deserializing the virtual comparison
// ledgers. Merge only fields this runner owns; keep every other account intact.
export async function readBrokerState(client, { lock = false } = {}) {
  const state = (
    await client.query(
      `SELECT COALESCE(broker_context,payload - 'comparisons' - 'events' - 'orders' - 'journal' - 'priceHistory' - 'equityHistory')
    || jsonb_build_object('brokerPaper',COALESCE(broker_payload,payload->'brokerPaper'),
      'intraday',COALESCE(intraday_payload,payload->'intraday')) AS payload
    FROM paper_trading_sessions LEFT JOIN (SELECT payload AS intraday_payload FROM intraday_runtime WHERE id='global') r ON TRUE
    WHERE paper_trading_sessions.id=$1 ${lock ? 'FOR UPDATE OF paper_trading_sessions' : ''}`,
      ['market-v1'],
    )
  ).rows[0]?.payload;
  if (state) {
    Object.defineProperty(state, 'positionDecisionBefore', {
      value: new Set(
        Object.values(
          state.brokerPaper?.positionStrategies?.sleeves ?? {},
        ).flatMap((s) => (s.decisionEvents ?? []).map((d) => d.id)),
      ),
      enumerable: false,
    });
    Object.defineProperty(state, 'positionStudyBefore', {
      value: new Map(
        (state.brokerPaper?.positionStrategies?.studies ?? []).map((o) => [
          o.id,
          JSON.stringify(o),
        ]),
      ),
      enumerable: false,
    });
    const evidence = intradayExecutionEvidence(state);
    Object.defineProperty(state, 'intradayEvidenceBefore', {
      value: Object.fromEntries(
        Object.entries(evidence).map(([kind, rows]) => [
          kind,
          new Map(rows.map((r) => [r.id, JSON.stringify(r)])),
        ]),
      ),
      enumerable: false,
    });
    Object.defineProperty(state, 'brokerBefore', {
      value: brokerSignature(state.brokerPaper),
      enumerable: false,
    });
    Object.defineProperty(state, 'hybridBefore', {
      value: JSON.stringify(state.hybridExperiment),
      enumerable: false,
    });
  }
  return state;
}
function brokerSignature(book) {
  return JSON.stringify(book, (key, value) => {
    if (['lastDecision', 'lossState', 'budget'].includes(key) && value) {
      const { at: _ignoredAt, ...rest } = value;
      return rest;
    }
    return value;
  });
}
export async function persistBrokerState(client, state) {
  const hybridChanged =
    state.hybridBefore !== JSON.stringify(state.hybridExperiment);
  if (
    state.brokerBefore === brokerSignature(state.brokerPaper) &&
    !hybridChanged
  )
    return false;
  const patch = { brokerPaper: state.brokerPaper };
  if (hybridChanged && state.hybridExperiment)
    patch.hybridExperiment = state.hybridExperiment;
  await client.query(
    `UPDATE paper_trading_sessions SET broker_payload=$1::jsonb->'brokerPaper',
      broker_context=CASE WHEN $1::jsonb ? 'hybridExperiment'
        THEN jsonb_set(broker_context,'{hybridExperiment}',$1::jsonb->'hybridExperiment')
        ELSE broker_context END,broker_revision=broker_revision+1 WHERE id=$2`,
    [JSON.stringify(patch), 'market-v1'],
  );
  await archiveIntradayExecutionEvidence(client, state);
  await archivePositionEvidence(client, state);
  return true;
}
export function attachBrokerState(row) {
  if (!row?.payload) return row?.payload;
  return {
    ...row.payload,
    ...(row.broker_payload ? { brokerPaper: row.broker_payload } : {}),
    ...(row.broker_context?.hybridExperiment
      ? { hybridExperiment: row.broker_context.hybridExperiment }
      : {}),
  };
}
export function brokerContext(state) {
  return Object.fromEntries(
    ['id', 'status', 'config', 'instruments', 'benchmarks', 'hybridExperiment']
      .filter((key) => state[key] !== undefined)
      .map((key) => [key, state[key]]),
  );
}
export function compactComparisonMarketData(state) {
  let changed = false;
  for (const child of state.comparison
    ? [state]
    : Object.values(state.comparisons ?? {})) {
    if (child.retainFullLedger) continue;
    // Current quote series already live on the main account. Preserve all
    // orders, events, positions, assessments and calculated features.
    for (const instrument of child.instruments ?? [])
      for (const key of [
        'intraday',
        'bars',
        'relatedNews',
        'eventIntelligence',
      ]) {
        if (key in instrument) {
          delete instrument[key];
          changed = true;
        }
      }
  }
  return changed;
}
