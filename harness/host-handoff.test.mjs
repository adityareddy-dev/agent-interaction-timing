import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileHandoff } from './host-handoff.mjs';

const records = [
  { type: 'start', elapsedMs: 0 },
  { type: 'browser-action', elapsedMs: 2, action: 'open-stock' },
  { type: 'processing', elapsedMs: 5 },
  { type: 'browser-action', elapsedMs: 47, action: 'read-stock' },
  { type: 'end', elapsedMs: 48 },
].map((event, seq) => ({ interactionId: 'turn-a', context: 'context-a', seq, ...event }));

test('replays one complete interaction even if events arrive out of order', () => {
  const result = reconcileHandoff([...records].reverse());
  assert.equal(result.status, 'complete');
  assert.equal(result.durationMs, 48);
  assert.equal(result.uniqueEvents, 5);
});

test('withholds a duration if start, end or a phase is missing', () => {
  for (const missing of [0, 2, 4]) {
    const result = reconcileHandoff(records.filter(event => event.seq !== missing));
    assert.equal(result.status, 'incomplete');
    assert.equal(result.durationMs, null);
  }
});

test('ignores duplicate phase and terminal deliveries', () => {
  const result = reconcileHandoff([...records, { ...records[1] }, { ...records[4] }]);
  assert.equal(result.status, 'complete');
  assert.equal(result.durationMs, 48);
  assert.equal(result.uniqueEvents, 5);
  assert.equal(result.duplicates, 2);
});

test('withholds a duration for a conflicting replay', () => {
  const result = reconcileHandoff([...records, { ...records[4], elapsedMs: 49 }]);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.durationMs, null);
  assert.deepEqual(result.conflictingSequences, [4]);
});

test('withholds a duration for mixed interactions, mixed contexts or backward timestamps', () => {
  for (const patch of [{ interactionId: 'turn-b' }, { context: 'context-b' }, { elapsedMs: 1 }]) {
    const mixed = records.map(event => event.seq === 2 ? { ...event, ...patch } : event);
    const result = reconcileHandoff(mixed);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.durationMs, null);
  }
});

test('an empty delivery does not become a turn', () => {
  assert.equal(reconcileHandoff([]).status, 'incomplete');
  assert.equal(reconcileHandoff([]).durationMs, null);
});

test('withholds a duration when every event lacks a turn or context identifier', () => {
  for (const patch of [{ interactionId: undefined }, { context: '' }]) {
    const result = reconcileHandoff(records.map(event => ({ ...event, ...patch })));
    assert.equal(result.status, 'incomplete');
    assert.equal(result.durationMs, null);
  }
});
