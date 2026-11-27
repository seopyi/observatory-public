import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceIntraday,
  ensureIntraday,
} from '../src/trading/intraday-engine.mjs';
import { INTRADAY_OUTCOME_POLICY } from '../src/trading/intraday-validation.mjs';
const signalAt = Date.parse('2026-11-09T06:00:05Z');
const now = Date.parse('2026-11-09T06:21:05Z');
const iso = (n) => new Date(n).toISOString();
function fixture() {
  const state = {};
  const run = ensureIntraday(state, signalAt);
  const row = {
    signalAt: iso(signalAt),
    currency: 'KRW',
    symbol: '123456.KQ',
    strategyId: 'intraday-vwap-reclaim',
    variant: 'relaxed',
    accepted: false,
    holdingMinutes: 30,
    sessionDate: '2026-11-09',
    plan: {
      entryPrice: 1000,
      stopPrice: 980,
      targetPrice: 1020,
      riskPerShare: 25,
      cost: { feeBps: 5, sellTaxBps: 20, slippageBps: 10 },
    },
    outcome: { status: 'open' },
  };
  run.observations = [
    { ...structuredClone(row), id: 'legacy' },
    {
      ...structuredClone(row),
      id: 'revised',
      outcomePolicy: INTRADAY_OUTCOME_POLICY,
    },
  ];
  const asset = {
    symbol: row.symbol,
    currency: 'KRW',
    price: 1003,
    at: iso(now),
    bars: Array.from({ length: 20 }, (_, i) => ({
      at: iso(Date.parse('2026-11-09T06:01:00Z') + i * 60000),
      open: 1000,
      high: i === 19 ? 1030 : 1010,
      low: 990,
      close: 1000,
      volume: 100,
    })),
  };
  return { state, asset };
}
void test('same stored input reproduces the legacy after-cutoff target while the revised observation exits on the current quote', () => {
  const { state, asset } = fixture();
  const registered = state.intraday.comparisonStudy.registeredAt;
  advanceIntraday(state, [asset], now);
  const byId = new Map(state.intraday.observations.map((o) => [o.id, o]));
  assert.equal(byId.get('legacy').outcome.reason, 'target');
  assert.equal(byId.get('revised').outcome.reason, 'time');
  assert.equal(byId.get('revised').outcome.exitPrice, 1003);
  assert.equal(byId.get('revised').outcome.exitAt, iso(now));
  ensureIntraday(state, now + 1);
  assert.equal(state.intraday.comparisonStudy.registeredAt, registered);
});
void test('a missing minute before the cutoff remains excluded even with a fresh closing quote', () => {
  const { state, asset } = fixture();
  asset.bars.splice(6, 1);
  advanceIntraday(state, [asset], now);
  assert.equal(
    state.intraday.observations.find((o) => o.id === 'revised').outcome.status,
    'data_gap',
  );
});
