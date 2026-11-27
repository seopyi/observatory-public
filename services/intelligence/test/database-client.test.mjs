import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { acquireClient, releaseClient } from '../src/db.mjs';

void test('a checked-out connection terminated during HTTP work is discarded without an unhandled error', async () => {
  const client = new EventEmitter();
  let discarded;
  client.release = (value) => {
    discarded = value;
  };
  const leased = await acquireClient({ connect: async () => client });
  assert.doesNotThrow(() =>
    leased.emit('error', new Error('Connection terminated unexpectedly')),
  );
  releaseClient(leased);
  assert.equal(discarded, true);
  assert.equal(client.listenerCount('error'), 0);
});
