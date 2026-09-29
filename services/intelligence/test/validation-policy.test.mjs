import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORWARD_VALIDATION_POLICY,
  calendarWindow,
  forwardAssignment,
  isCompletedWindow,
  nextCalendarWindow,
  strategyEvidenceKey,
  tradingTimeZone,
} from '../src/trading/validation-policy.mjs';

test('calendar windows use the exchange timezone instead of UTC', () => {
  const instant = Date.parse('2026-10-01T00:30:00.000Z');
  assert.equal(calendarWindow(instant, 'Asia/Seoul'), '2026-10');
  assert.equal(calendarWindow(instant, 'America/New_York'), '2026-09');
  assert.equal(tradingTimeZone('한국'), 'Asia/Seoul');
  assert.equal(tradingTimeZone('미국'), 'America/New_York');
  assert.equal(strategyEvidenceKey('breakout', '한국'), 'breakout:KR');
  assert.equal(strategyEvidenceKey('breakout', '미국'), 'breakout:US');
  assert.equal(strategyEvidenceKey('breakout', '미분류'), null);
  assert.equal(nextCalendarWindow('2026-12'), '2027-01');
});

test('forward assignment freezes the exchange session month at creation', () => {
  const assignment = forwardAssignment(
    Date.parse('2026-10-01T00:30:00.000Z'),
    'hybrid-shadow-v3',
    'config-a',
    '미국',
    '2026-09-30',
    {
      key: 'hybrid-forward-v3:config-a:US',
      configurationKey: 'config-a',
      marketTimeZone: 'America/New_York',
      startedAt: '2026-09-27T00:00:00.000Z',
      eligibleFromWindow: '2026-10',
    },
  );
  assert.deepEqual(assignment, {
    policyVersion: FORWARD_VALIDATION_POLICY,
    decisionPolicyVersion: 'hybrid-shadow-v3',
    configurationKey: 'config-a',
    window: '2026-09',
    windowBasis: 'exchange_session',
    marketTimeZone: 'America/New_York',
    cohortKey: 'hybrid-forward-v3:config-a:US',
    cohortStartedAt: '2026-09-27T00:00:00.000Z',
    eligibleFromWindow: '2026-10',
    fullWindowEligible: false,
    frozenAtCreation: true,
  });
});

test('a US month is not complete merely because UTC or Seoul entered the next month', () => {
  assert.equal(
    isCompletedWindow(
      '2026-09',
      Date.parse('2026-10-01T00:30:00.000Z'),
      'America/New_York',
    ),
    false,
  );
  assert.equal(
    isCompletedWindow(
      '2026-09',
      Date.parse('2026-10-01T04:01:00.000Z'),
      'America/New_York',
    ),
    true,
  );
});

test('a cohort from another configuration or market cannot authorize a window', () => {
  const assignment = forwardAssignment(
    Date.parse('2026-10-15T00:00:00.000Z'),
    'hybrid-shadow-v3',
    'config-a',
    '한국',
    '2026-10-15',
    {
      key: 'hybrid-forward-v3:config-a:US',
      configurationKey: 'config-a',
      marketTimeZone: 'America/New_York',
      startedAt: '2026-09-27T00:00:00.000Z',
      eligibleFromWindow: '2026-10',
    },
  );
  assert.equal(assignment.cohortKey, null);
  assert.equal(assignment.fullWindowEligible, false);
});
