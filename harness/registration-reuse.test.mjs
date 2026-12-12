import assert from 'node:assert/strict';
import test from 'node:test';
import { runReuse } from './run-registration-reuse.mjs';

test('old and replacement invocations have distinct terminal records, including after cancellation', async () => {
  const { cases } = await runReuse();
  assert.equal(cases.length, 10);
  for (const row of cases) {
    const registrations = row.registrationAndInvocation.filter(e => e.event !== 'toolInvoked');
    assert.deepEqual(registrations.map(e => e.event), ['toolsAdded', 'toolsRemoved', 'toolsAdded']);
    assert.deepEqual(row.registrationAndInvocation.filter(e => e.event === 'toolInvoked')
      .map(e => e.data.invocationId), [row.calls.old.invocationId, row.calls.replacement.invocationId]);
    assert.deepEqual(row.pageEvents.filter(e => e.type === 'start').map(e => e.label), ['old', 'replacement']);
    assert.equal(row.pageEvents.filter(e => e.type === 'resolve').length, 2);
    assert.deepEqual(row.terminals.map(e => e.data.status),
      row.order.map(([, action]) => action === 'cancel' ? 'Canceled' : 'Completed'));
    assert.equal(new Set(row.terminals.map(e => e.data.invocationId)).size, 2);
  }
  const cancelFirst = cases.filter(row => row.order[0][1] === 'cancel' && row.order[1][1] === 'complete');
  const names = control => cancelFirst.filter(row => row.control === control)
    .map(row => row.pageEvents.find(event => event.type === 'toolcancel').name);
  assert.deepEqual(names(false), ['lookup', 'lookup']);
  assert.deepEqual(names(true), ['lookup', 'other']);
});
