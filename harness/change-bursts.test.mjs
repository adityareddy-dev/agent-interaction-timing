import assert from 'node:assert/strict';
import test from 'node:test';
import { runBursts } from './run-change-bursts.mjs';

test('catalog reads distinguish an attached owner from an immediate removal', async () => {
  const { trials } = await runBursts(1);
  assert.deepEqual(trials.map(t => t.schedule),
    ['sync', 'microtasks', 'tasks', 'attached', 'detached', 'afterFulfillment']);
  const names = ['lookup_0', 'lookup_1', 'lookup_2', 'lookup_3'];
  for (const row of trials) {
    assert.deepEqual(row.registrations.map(r => r.name), names);
    if (row.checkpoint.connected) {
      assert.deepEqual(row.finalOwner, names);
      assert.ok(row.ownerNotifications > 0);
    } else {
      assert.equal(row.finalOwner, null);
      assert.deepEqual(row.finalParent, []);
    }
    if (row.schedule === 'attached') assert.deepEqual(row.finalParent, names);
    if (row.schedule === 'detached') {
      assert.equal(row.checkpoint.eventsSeen, 0);
      assert.equal(row.ownerNotifications, 0);
    }
  }
});
