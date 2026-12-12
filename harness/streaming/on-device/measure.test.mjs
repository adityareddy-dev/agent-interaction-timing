import assert from 'node:assert/strict';
import { test } from 'node:test';
import './measure.js';
import { run as originalRun } from './original/runner.js';
import { MAX_CHARS, run as proposedRun } from './proposed/runner.js';

const content = 'private-output-marker';
const promptPrefix = 'private-input-marker:';
const fixtures = {
  multi: [[10, ''], [30, '😀'], [40, ''], [70, content], [85, ''], [90]],
  single: [[20, '😀'], [25]],
  tied: [[10, 'a'], [10, 'b'], [12]],
  empty: [[10, ''], [20]],
  noChunks: [[20]],
  failed: [[6, ''], [10, content], [15, new DOMException(content, 'OperationError')]],
  truncated: [[10, 'a'], [15, content.padEnd(MAX_CHARS, 'x')], [30]],
  blocked: [],
};
const cases = Object.keys(fixtures).map(id => ({
  id,
  prompt: promptPrefix + id,
  ...(id === 'blocked' && { languages: ['blocked'] }),
}));

function setup(t, clockStep = 0) {
  let now = 1000;
  const calls = { create: 0, prompt: 0, destroy: 0, cancel: 0 };
  t.mock.method(performance, 'now', () => {
    now += clockStep;
    return now;
  });
  const model = {
    async availability(options) {
      assert.equal(this, model);
      return options.expectedInputs?.[0].languages.includes('blocked') ? 'downloading' : 'available';
    },
    async create(options) {
      assert.equal(this, model);
      assert.equal(options.samplingMode, 'balanced');
      calls.create++;
      now += 5;
      const session = {
        samplingMode: 'balanced',
        contextUsage: 36,
        destroy() { assert.equal(this, session); calls.destroy++; },
        promptStreaming(input, { signal }) {
          assert.equal(this, session);
          assert.equal(signal, options.signal);
          calls.prompt++;
          const steps = fixtures[input.slice(promptPrefix.length)].values();
          const start = now;
          return new ReadableStream({
            pull(controller) {
              const [at, value] = steps.next().value;
              now = Math.max(now, start + at);
              if (value instanceof Error) controller.error(value);
              else if (value === undefined) controller.close();
              else controller.enqueue(value);
            },
            cancel() { calls.cancel++; now += 3; },
          }, { highWaterMark: 0 });
        },
      };
      return session;
    },
  };
  return { model, calls };
}

test('records each delivery once and compares both runner versions', async t => {
  const { model, calls } = setup(t);
  globalThis.adi122Run = proposedRun;
  globalThis.LanguageModel = model;
  try {
    const measured = await adi122Measure({ cases, timeoutMs: 10_000 });
    const { rows } = measured;
    assert.equal(rows.length, cases.length);
    assert.deepEqual(measured.availability, { balanced: 'available' });
    assert.deepEqual(calls, { create: 7, prompt: 7, destroy: 7, cancel: 1 });
    assert.doesNotMatch(JSON.stringify(measured), /private-(input|output)-marker/);
    for (const [index, row] of rows.entries()) {
      assert.equal(row.caseIndex, index);
      assert.ok(Object.values(row.comparison).every(value => value === true || value.matches));
    }

    const [multi, single, tied, empty, noChunks, failed, truncated, blocked] = rows;
    assert.deepEqual(multi.observed.chunks, [
      { atMs: 10, codeUnits: 0 },
      { atMs: 30, codeUnits: 2 },
      { atMs: 40, codeUnits: 0 },
      { atMs: 70, codeUnits: content.length },
      { atMs: 85, codeUnits: 0 },
    ]);
    assert.equal(multi.observed.chunkCount, 5);
    assert.equal(multi.observed.emptyChunkCount, 3);
    assert.equal(multi.observed.textChunkCount, 2);
    assert.equal(multi.observed.firstTextMs, 30);
    assert.equal(multi.observed.lastTextMs, 70);
    assert.equal(multi.observed.lastChunkMs, 85);
    assert.equal(multi.observed.closeMs, 90);
    assert.equal(multi.observed.sessionReadyMs, 0);
    assert.equal(multi.observed.firstNextMs, 30);
    assert.equal(multi.observed.lastNextMs, 70);
    assert.equal(multi.observed.afterTotalMs, 90);
    assert.equal(multi.observed.unitsPerSecond, 1000 * content.length / 40);
    assert.equal(multi.patched.unitsPerSecond, multi.observed.unitsPerSecond);
    assert.equal(multi.originalProjection.ttftMs, 10);

    assert.equal(single.observed.delivery, 'one-chunk');
    assert.equal(tied.observed.delivery, 'zero-gap');
    assert.equal(tied.observed.textChunkCount, 2);
    assert.equal(empty.originalProjection.ttftMs, 10);
    assert.equal(empty.patched.ttftMs, null);
    assert.equal(noChunks.observed.firstChunkMs, null);
    assert.equal(noChunks.observed.closeMs, 20);

    assert.equal(failed.status, 'error');
    assert.equal(failed.errorName, 'OperationError');
    assert.equal(failed.observed.totalCodeUnits, content.length);
    assert.equal(failed.observed.closeMs, null);
    assert.equal(failed.patched.outputCodeUnits, null);
    assert.equal(failed.patched.ttftMs, null);
    assert.equal(failed.originalProjection.ttftMs, 6);

    assert.equal(truncated.status, 'truncated');
    assert.equal(truncated.observed.totalCodeUnits, MAX_CHARS + 1);
    assert.equal(truncated.observed.closeMs, null);
    assert.equal(truncated.observed.cancelMs, 15);
    assert.equal(truncated.observed.cancelDoneMs, 18);
    assert.equal(truncated.patched.totalMs, 18);
    assert.equal(truncated.patched.truncated, true);
    for (const row of rows.slice(1)) {
      assert.equal(row.observed.unitsPerSecond, null);
      assert.equal(row.patched.unitsPerSecond, null);
    }
    assert.equal(blocked.status, 'unsupported');
    assert.equal(blocked.availability, 'downloading');

    const original = await originalRun({
      LanguageModel: model,
      cases: cases.slice(0, -1),
      modes: ['balanced'],
      reps: 1,
    });
    assert.deepEqual(original.responses.map(r => ({
      ttftMs: r.ttftMs ?? null,
      totalMs: r.totalMs ?? null,
      outputCodeUnits: r.output?.length ?? null,
    })), rows.slice(0, -1).map(row => row.originalProjection));
  } finally {
    delete globalThis.adi122Run;
    delete globalThis.LanguageModel;
  }
});

test('bounds clock overhead and resets the observations for every repetition', async t => {
  const { model, calls } = setup(t, 0.125);
  const { rows } = await adi122Measure({ cases: cases.slice(0, 1), reps: 2 }, proposedRun, model);
  assert.deepEqual(calls, { create: 2, prompt: 2, destroy: 2, cancel: 0 });
  assert.deepEqual(rows.map(row => row.rep), [1, 2]);
  assert.deepEqual(rows[0].observed, rows[1].observed);
  for (const row of rows) {
    assert.equal(row.comparison.ttft.matches, true);
    assert.equal(row.comparison.lastText.matches, true);
    assert.equal(row.comparison.total.matches, true);
    assert.ok(row.comparison.ttft.deltaMs > 0);
  }
});
