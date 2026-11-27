import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ariaTimestamp,
  focusSlot,
  morningDate,
  overlapsFocus,
  validFocusTime,
} from '../lib/morning.ts';

const task = {
  id: 'task',
  kind: 'day-plan',
  title: '검토',
  dueAt: null,
  completed: false,
};

const startOfMorning = Date.parse('2026-11-19T00:01:00Z');
const event = (start, end) => ({
  id: start,
  title: '등록된 일정',
  startAt: ariaTimestamp(start),
  endAt: ariaTimestamp(end),
  allDay: false,
});

test('Aria local timestamps and the morning day use Korea time', () => {
  assert.equal(
    ariaTimestamp('2026-11-19T00:00:00'),
    '2026-11-18T15:00:00.000Z',
  );
  assert.equal(morningDate('2026-11-18T15:00:00Z'), '2026-11-19');
  assert.equal(ariaTimestamp('unknown'), null);
});

test('focus goes after adjacent appointments and before the next deadline', () => {
  const events = [
    event('2026-11-19T09:10:00', '2026-11-19T09:46:00'),
    event('2026-11-19T09:50:00', '2026-11-19T10:00:00'),
  ];
  assert.deepEqual(focusSlot(events, task, startOfMorning), {
    startAt: '2026-11-19T01:00:00.000Z',
    endAt: '2026-11-19T01:30:00.000Z',
  });
  assert.equal(
    focusSlot(
      events,
      { ...task, dueAt: '2026-11-19T01:29:00Z' },
      startOfMorning,
    ),
    null,
  );
});

test('focus validation rejects a past or cross-midnight reservation', () => {
  assert.equal(validFocusTime('2026-11-19T00:00:00Z', startOfMorning), null);
  assert.equal(validFocusTime('2026-11-19T14:45:00Z', startOfMorning), null);
  assert.equal(
    validFocusTime('2026-11-19T00:05:00Z', startOfMorning).end,
    Date.parse('2026-11-19T00:35:00Z'),
  );
  assert.equal(
    overlapsFocus(
      [event('2026-11-18T23:50:00', '2026-11-19T09:20:00')],
      Date.parse('2026-11-19T00:05:00Z'),
      Date.parse('2026-11-19T00:35:00Z'),
    ),
    true,
  );
});
