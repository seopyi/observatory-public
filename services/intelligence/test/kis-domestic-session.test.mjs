import test from 'node:test';
import assert from 'node:assert/strict';
import {
  domesticSession,
  domesticTradingMinuteIsValid,
  domesticOrderDeadline,
} from '../src/trading/kis-domestic-session.mjs';
const at = (clock) => Date.parse(`2026-10-02T${clock}+09:00`);

void test('Saturday and Sunday remain closed during weekday trading hours in Seoul', () => {
  for (const day of ['2026-11-07', '2026-11-08']) {
    const n = Date.parse(`${day}T10:00:00+09:00`);
    assert.equal(domesticSession(n).phase, 'closed');
    assert.equal(domesticSession(n).orderAllowed, false);
    assert.equal(domesticTradingMinuteIsValid(n - 60000, n), false);
  }
  assert.equal(
    domesticSession(Date.parse('2026-11-09T09:00:00+09:00')).orderAllowed,
    true,
  );
});

void test('KRX closing auction stays open until 15:30, without authorizing pre/post market', () => {
  for (const [clock, phase] of [
    ['08:59:59', 'closed'],
    ['09:00:00', 'continuous'],
    ['15:19:59', 'continuous'],
    ['15:20:00', 'closing-auction'],
    ['15:29:59', 'closing-auction'],
    ['15:30:00', 'closed'],
  ])
    assert.equal(domesticSession(at(clock)).phase, phase, clock);
});

void test('auction evidence must come from today and near the end of continuous trading', () => {
  assert.equal(
    domesticTradingMinuteIsValid(at('15:19:00'), at('15:29:59')),
    true,
  );
  assert.equal(
    domesticTradingMinuteIsValid(at('15:16:00'), at('15:29:59')),
    false,
  );
  assert.equal(
    domesticTradingMinuteIsValid(at('15:29:50'), at('15:29:59')),
    false,
  );
  assert.equal(
    domesticTradingMinuteIsValid(at('15:19:00') - 86_400_000, at('15:29:59')),
    false,
  );
  assert.equal(
    domesticTradingMinuteIsValid(at('15:19:00'), at('15:30:00')),
    false,
  );
  assert.equal(
    domesticTradingMinuteIsValid(at('10:00:00'), at('10:04:00')),
    false,
  );
});

void test('auction orders wait for the closing execution instead of expiring before it can fill', () => {
  assert.equal(domesticOrderDeadline(at('15:21:00'), 120_000), at('15:30:30'));
  assert.equal(domesticOrderDeadline(at('15:29:59'), 120_000), at('15:31:59'));
  assert.equal(domesticOrderDeadline(at('10:00:00'), 120_000), at('10:02:00'));
});
