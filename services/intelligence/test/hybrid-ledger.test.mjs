import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureHybridLedger,
  readHybridLedger,
} from '../src/trading/hybrid-ledger.mjs';

test('legacy recommendation rows migrate without entering the price account', () => {
  const recommendation = { id: 'rec-1' };
  const action = { id: 'action-1' };
  const state = {
    id: 'market',
    cash: 123,
    positions: [{ symbol: 'KEEP' }],
    recommendations: [recommendation],
    recommendationActions: [action],
  };
  const ledger = ensureHybridLedger(state);
  assert.deepEqual(ledger.recommendations, [recommendation]);
  assert.deepEqual(ledger.actions, [action]);
  assert.equal(state.recommendations, undefined);
  assert.equal(state.recommendationActions, undefined);
  assert.equal(state.cash, 123);
  assert.deepEqual(state.positions, [{ symbol: 'KEEP' }]);
  assert.equal(ledger.cash, undefined);
  assert.equal(ledger.positions, undefined);
  assert.deepEqual(ledger.autoPaperTrades, []);
  assert.deepEqual(ledger.audit, []);
  assert.deepEqual(ledger.validationCohorts, {});
  assert.equal(ledger.version, 3);
  assert.equal(ensureHybridLedger(state), ledger);
});

test('read-only compatibility does not mutate a legacy state', () => {
  const state = { id: 'market', recommendations: [{ id: 'old' }] };
  assert.equal(readHybridLedger(state).recommendations[0].id, 'old');
  assert.equal(state.hybridExperiment, undefined);
});

test('read-only compatibility supplies version-three collections for an older hybrid ledger', () => {
  const state = {
    id: 'market',
    hybridExperiment: {
      id: 'market:hybrid-shadow',
      version: 1,
      mode: 'shadow',
      recommendations: [{ id: 'old-hybrid' }],
      actions: [],
    },
  };
  const view = readHybridLedger(state);
  assert.deepEqual(view.autoPaperTrades, []);
  assert.deepEqual(view.audit, []);
  assert.deepEqual(view.validationCohorts, {});
  assert.equal(state.hybridExperiment.autoPaperTrades, undefined);
});
