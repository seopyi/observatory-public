import test from 'node:test';
import assert from 'node:assert/strict';
import { createKisRequestScheduler } from '../src/trading/kis-request-scheduler.mjs';

void test('continuous account reads cannot indefinitely starve an old collector; orders and fresh quotes still precede it', async () => {
  let elapsed = 0;
  let reads = 0;
  const seen = [];
  const work = [];
  const scheduler = createKisRequestScheduler({
    spacingMs: 0,
    queueClock: () => elapsed,
  });
  const read = async () => {
    seen.push('account');
    elapsed += 2000;
    if (++reads === 5) {
      work.push(
        scheduler.run(async () => seen.push('quote'), { priority: 10 }),
      );
      work.push(
        scheduler.run(async () => seen.push('order'), { priority: 20 }),
      );
    }
    if (reads < 20) work.push(scheduler.run(read, { priority: 8 }));
  };
  work.push(scheduler.run(read, { priority: 8 }));
  const collector = scheduler.run(async () => seen.push('collector'), {
    priority: 0,
  });
  await collector;
  assert.equal(
    seen.indexOf('collector'),
    7,
    'ten seconds of queue wait earns a bounded read slot',
  );
  assert.deepEqual(seen.slice(5, 8), ['order', 'quote', 'collector']);
  while (scheduler.status().pending)
    await new Promise((resolve) => setImmediate(resolve));
  await Promise.all(work);
  assert.equal(reads, 20);
  assert.equal(scheduler.status().pending, 0);
});
