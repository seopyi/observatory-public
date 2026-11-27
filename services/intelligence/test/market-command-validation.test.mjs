import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brokerPaperCommandSignature,
  marketTradingCommandSignature,
  validateBrokerPaperCommand,
  validateMarketTradingCommand,
} from '../src/trading/market-store.mjs';

const requestId = '123e4567-e89b-42d3-a456-426614174000';

void test('strategy candidate commands are narrow and idempotently signed', () => {
  const command = {
    action: 'strategy_propose',
    requestId,
    config: { minVolumeRatio: 1.4, maxAtrPct: 8 },
  };
  assert.equal(validateMarketTradingCommand(command), command);
  assert.equal(
    marketTradingCommandSignature(command),
    marketTradingCommandSignature({
      ...command,
      config: { maxAtrPct: 8, minVolumeRatio: 1.4 },
    }),
  );
  const apply = {
    action: 'strategy_apply',
    requestId,
    proposalId: 'strategy-123e4567-e89b-42d3-a456-426614174000',
  };
  assert.doesNotThrow(() => validateMarketTradingCommand(apply));
  assert.notEqual(
    marketTradingCommandSignature(apply),
    marketTradingCommandSignature({
      ...apply,
      proposalId: 'strategy-123e4567-e89b-42d3-a456-426614174001',
    }),
  );
  for (const invalid of [
    { ...apply, config: { minVolumeRatio: 1.4 } },
    { ...apply, proposalId: '' },
    { ...command, eligible: true },
    { ...command, config: [] },
  ])
    assert.throws(() => validateMarketTradingCommand(invalid));
});

void test('market command API accepts the exact review shape', () => {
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

void test('review command fails closed for malformed verdicts, IDs and extra fields', () => {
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

void test('commands cannot smuggle ignored configuration into another action', () => {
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

void test('idempotency signature is key-order stable and detects changed intent', () => {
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

void test('broker baseline approval is explicit, narrow and idempotently signed', () => {
  const command = {
    action: 'broker_baseline',
    requestId,
    accountId: 'paper-krw',
    actor: 'local-owner',
    reason: '전용 모의계좌가 비어 있고 외부 미체결이 없음을 확인함',
  };
  assert.equal(validateBrokerPaperCommand(command), true);
  assert.equal(brokerPaperCommandSignature(command).length, 64);
  assert.notEqual(
    brokerPaperCommandSignature(command),
    brokerPaperCommandSignature({ ...command, accountId: 'paper-usd' }),
  );
});

void test('broker safety commands reject extra fields and ambiguous releases', () => {
  assert.equal(
    validateBrokerPaperCommand({
      action: 'broker_release_kill_switch',
      requestId,
      scope: 'account',
      targetId: 'paper-krw',
      actor: 'local-owner',
      reason: '연결과 대사가 다시 일치함',
    }),
    true,
  );
  assert.equal(
    validateBrokerPaperCommand({
      action: 'broker_resolve_unknown_cancel',
      requestId,
      clientOrderId: 'paper-order-1',
      actor: 'local-owner',
      reason: '최신 조회에서 취소 완료를 확인함',
    }),
    true,
  );
  for (const command of [
    {
      action: 'broker_baseline',
      requestId,
      accountId: 'live-account',
      actor: 'owner',
      reason: 'invalid account',
    },
    {
      action: 'broker_baseline',
      requestId,
      accountId: 'paper-krw',
      actor: 'owner',
      reason: 'extra field',
      submissionEnabled: true,
    },
    {
      action: 'broker_release_kill_switch',
      requestId,
      scope: 'account',
      actor: 'owner',
      reason: 'missing target',
    },
    {
      action: 'broker_resolve_unknown_cancel',
      requestId,
      clientOrderId: '',
      actor: 'owner',
      reason: 'missing order',
    },
  ])
    assert.throws(() => validateBrokerPaperCommand(command), /안전 명령 형식/);
});
