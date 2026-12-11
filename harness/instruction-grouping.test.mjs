import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { evaluateGrouping, runInstructionGrouping } from './run-instruction-grouping.mjs';

let run;
before(async () => {
  run = await runInstructionGrouping();
});

const get = name => run.results.find(result => result.name === name);
const mistakes = result => [result.falseMatches.length, result.missedMatches.length];
const windows = (result, strategy) => result.windows.map(row => mistakes(row.grouping[strategy]));

test('four real WebMCP callbacks apply four editor edits per case', () => {
  assert.equal(run.results.length, 5);
  for (const result of run.results) {
    assert.equal(result.hostTimeline.length, 4);
    assert.equal(new Set(result.hostTimeline.map(row => row.response.invocationId)).size, 4);
    for (const { id, dispatchedAtMs, invocation, response } of result.hostTimeline) {
      assert.deepEqual(JSON.parse(invocation.input), { id });
      assert.equal(response.invocationId, invocation.invocationId);
      assert.equal(response.status, 'Completed');
      assert.deepEqual(response.output, { id });
      assert.ok(dispatchedAtMs <= invocation.atMs && invocation.atMs <= response.atMs);
      const pageEvents = result.pageTimeline.filter(row => row.id === id);
      assert.deepEqual(pageEvents.map(row => row.event), ['callback-started', 'callback-fulfilled']);
      assert.ok(pageEvents[0].pageAtMs <= pageEvents[1].pageAtMs);
      assert.ok(result.beforeUndo.includes(id));
    }
  }
});

test('time grouping matches the spaced control at 100 ms and exposes the threshold tradeoff', () => {
  assert.deepEqual(windows(get('spaced-sequential'), 'time'), [[0, 2], [0, 0], [4, 0]]);
  assert.deepEqual(windows(get('reused-name'), 'time'), [[2, 1], [2, 1], [4, 0]]);
  assert.deepEqual(windows(get('reused-name'), 'name'), [[4, 0], [4, 0], [4, 0]]);
});

test('identical scheduled dispatch inputs can represent distinct undo groups', () => {
  const sequential = get('tight-sequential');
  const overlap = get('overlap');
  const observedInputs = calls => calls.map(({ id, atMs, name }) => ({ id, atMs, name }));
  assert.deepEqual(observedInputs(sequential.calls), observedInputs(overlap.calls));
  assert.deepEqual(windows(sequential, 'time'), [[4, 0], [4, 0], [4, 0]]);
  assert.deepEqual(windows(overlap, 'time'), [[4, 0], [4, 0], [4, 0]]);
  assert.deepEqual(windows(sequential, 'timeAndName'), [[0, 0], [0, 0], [0, 0]]);
  assert.deepEqual(windows(overlap, 'timeAndName'), [[2, 2], [2, 2], [2, 2]]);
  const { grouping, afterUndo } = overlap.windows.find(row => row.windowMs === 100);
  assert.deepEqual(grouping.timeAndName.falseMatches, [['edit-1', 'edit-2'], ['edit-3', 'edit-4']]);
  assert.deepEqual(grouping.timeAndName.missedMatches, [['edit-1', 'edit-3'], ['edit-2', 'edit-4']]);
  assert.deepEqual(afterUndo.time, []);
  assert.deepEqual(afterUndo.timeAndName, ['edit-4', 'edit-3']);
  assert.deepEqual(afterUndo.instructionId, ['edit-2', 'edit-4']);
  assert.deepEqual(overlap.hostTimeline.map(row => row.id), ['edit-2', 'edit-4', 'edit-3', 'edit-1']);
});

test('undo by instruction removes its effects and preserves the interrupted edit', () => {
  const interruption = get('user-interruption');
  assert.deepEqual(interruption.beforeUndo, ['edit-1', 'manual-edit', 'edit-2', 'edit-3', 'edit-4']);
  assert.deepEqual(interruption.pageTimeline.slice(2, 5).map(row => row.event),
    ['callback-started', 'manual-edit', 'callback-fulfilled']);
  assert.equal(interruption.pageTimeline[3].isTrusted, true);
  for (const result of run.results) {
    for (const { grouping, afterUndo } of result.windows) {
      assert.deepEqual(mistakes(grouping.instructionId), [0, 0]);
      assert.equal(grouping.instructionId.matches, 2);
      assert.equal(grouping.instructionId.separate, 4);
      assert.deepEqual(afterUndo.instructionId, result.beforeUndo.filter(id => !grouping.instructionId.undo.includes(id)));
    }
  }
  assert.deepEqual(interruption.windows[1].afterUndo.instructionId, ['manual-edit', 'edit-3', 'edit-4']);
});

test('idle-gap boundaries include exact equality and reject invalid durations', () => {
  const ordered = get('tight-sequential').calls;
  for (const window of [-1, Infinity, NaN]) {
    assert.throws(() => evaluateGrouping(ordered, window), RangeError);
  }
  assert.deepEqual(mistakes(evaluateGrouping([...ordered].reverse(), 20).time), [4, 0]);
  assert.deepEqual(mistakes(evaluateGrouping(ordered, 19).time), [0, 2]);
});
