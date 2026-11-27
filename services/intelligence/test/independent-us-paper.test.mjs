import test from 'node:test';
import assert from 'node:assert/strict';
import {
  restoreIndependentUsExperiment,
  startBrokerIntraday,
} from '../src/trading/broker-intraday.mjs';
import { createBrokerPaperBook } from '../src/trading/broker-paper.mjs';
import { MARKET_CONFIG } from '../src/trading/market-engine.mjs';
const now = Date.parse('2026-11-09T10:00:00Z');
const iso = (n) => new Date(n).toISOString();
function fixture() {
  const b = createBrokerPaperBook();
  b.intraday = { enabled: true, startedAt: iso(now - 86400000) };
  b.usExperiment = {
    enabled: true,
    entriesEnabled: false,
    entriesDisabledAt: b.intraday.startedAt,
    trades: [{ id: 'existing' }],
    config: { maxPositions: 2 },
  };
  return b;
}
void test('domestic intraday start preserves the independent US experiment and all existing records', () => {
  const b = fixture();
  delete b.intraday;
  b.usExperiment.entriesEnabled = true;
  const before = JSON.stringify(b.usExperiment);
  startBrokerIntraday(
    { brokerPaper: b, config: MARKET_CONFIG },
    { actor: 'owner', reason: 'paper' },
    now,
  );
  assert.equal(JSON.stringify(b.usExperiment), before);
});
void test('only the historical automatic US disable is repaired once; manual, loss and live states remain untouched', () => {
  const b = fixture(),
    original = structuredClone(b.usExperiment);
  assert.equal(restoreIndependentUsExperiment(b, now), true);
  assert.deepEqual(b.usExperiment.trades, original.trades);
  assert.deepEqual(b.usExperiment.config, original.config);
  assert.equal(restoreIndependentUsExperiment(b, now + 1), false);
  assert.equal(b.audit.length, 1);
  for (const mutate of [
    (x) => {
      x.usExperiment.entriesDisabledAt = iso(now);
    },
    (x) => {
      x.usExperiment.entriesDisabledBy = 'operator';
    },
    (x) => {
      x.usExperiment.haltedAt = iso(now);
    },
    (x) => {
      x.liveExecution = true;
    },
  ]) {
    const x = fixture();
    mutate(x);
    assert.equal(restoreIndependentUsExperiment(x, now), false);
  }
});
