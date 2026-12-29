import assert from 'node:assert/strict';
import test from 'node:test';
import { median, verifyBatch } from './benchmark-tool-call.mjs';

const plan = { sequence: ['empty', 'reject'], calls: 2 };
const fixture = () => ({
  elapsedMs: 1.2,
  callbacks: [...plan.sequence],
  records: [
    { name: 'empty', status: 'success', actor: 'unknown', caller: 'unknown' },
    { name: 'reject', status: 'error', actor: 'unknown', caller: 'unknown' },
  ],
});

test('the same callback sequence must run on both sides of a pair', () => {
  const batch = fixture();
  assert.equal(verifyBatch(batch, true, plan), 1.2);
  delete batch.records;
  assert.equal(verifyBatch(batch, false, plan), 1.2);
  batch.callbacks.reverse();
  assert.throws(() => verifyBatch(batch, false, plan), /callback 0/);
});

test('the benchmark rejects missing or incorrect records and invalid measurements', () => {
  for (const change of [
    b => b.records.pop(),
    b => b.records.reverse(),
    b => { b.records[0].status = 'error'; },
    b => { b.records[0].actor = 'agent'; },
    b => { b.records[0].caller = 'page'; },
    b => { b.elapsedMs = NaN; },
  ]) {
    const batch = fixture();
    change(batch);
    assert.throws(() => verifyBatch(batch, true, plan), assert.AssertionError);
  }
});

test('the median preserves signed differences and averages the two middle pairs', () => {
  assert.equal(median([-2, 4, -6, 1]), -0.5);
  assert.equal(median([2, -6, -3]), -3);
  assert.throws(() => median([]));
});
