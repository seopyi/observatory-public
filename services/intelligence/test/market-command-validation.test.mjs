import test from 'node:test';
import assert from 'node:assert/strict';
import {
  marketTradingCommandSignature,
  validateMarketTradingCommand,
} from '../src/trading/market-store.mjs';

const requestId = '123e4567-e89b-42d3-a456-426614174000';

test('market command API accepts the exact review shape', () => {
  const command = {
    action: 'review',
    requestId,
    recommendationId: 'market:recommendation:TEST:2026-09-26:breakout',
    verdict: 'approve',
    note: '1분봉과 공시 확인',
  };
  assert.equal(validateMarketTradingCommand(command), command);
  assert.equal(marketTradingCommandSignature(command).length, 64);
});

test('review command fails closed for malformed verdicts, IDs and extra fields', () => {
  for (const command of [
    {
      action: 'review',
      requestId: 'not-a-uuid',
      recommendationId: 'rec',
      verdict: 'approve',
    },
    {
      action: 'review',
      requestId,
      recommendationId: '',
      verdict: 'approve',
    },
    {
      action: 'review',
      requestId,
      recommendationId: 'rec',
      verdict: 'buy',
    },
    {
      action: 'review',
      requestId,
      recommendationId: 'rec',
      verdict: 'hold',
      liveExecution: true,
    },
  ])
    assert.throws(
      () => validateMarketTradingCommand(command),
      /유효한 매매 명령/,
    );
});

test('commands cannot smuggle ignored configuration into another action', () => {
  assert.throws(
    () =>
      validateMarketTradingCommand({
        action: 'start',
        requestId,
        config: { dailyLossPct: 99 },
      }),
    /유효한 매매 명령/,
  );
  assert.doesNotThrow(() =>
    validateMarketTradingCommand({
      action: 'configure',
      requestId,
      config: { dailyLossPct: 2 },
    }),
  );
});

test('idempotency signature is key-order stable and detects changed intent', () => {
  const a = {
    action: 'configure',
    requestId,
    config: { dailyLossPct: 2, feeBps: 5 },
  };
  const b = {
    action: 'configure',
    requestId,
    config: { feeBps: 5, dailyLossPct: 2 },
  };
  assert.equal(
    marketTradingCommandSignature(a),
    marketTradingCommandSignature(b),
  );
  assert.notEqual(
    marketTradingCommandSignature(a),
    marketTradingCommandSignature({
      action: 'configure',
      requestId,
      config: { dailyLossPct: 3, feeBps: 5 },
    }),
  );
});
