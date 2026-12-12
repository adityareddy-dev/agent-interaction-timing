import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collector } from './run-interaction-lifecycle.mjs';

let run;
before(t => {
  const dir = mkdtempSync(join(tmpdir(), 'lifecycle-'));
  const entry = join(dir, 'run.mjs');
  t.after(() => rmdirSync(dir));
  symlinkSync(new URL('./run-interaction-lifecycle.mjs', import.meta.url), entry);
  try {
    run = JSON.parse(execFileSync(process.execPath, [entry], { encoding: 'utf8', timeout: 30000 }));
  } finally {
    unlinkSync(entry);
  }
});

const scenario = name => run.scenarios.find(result => result.name === name);

test('only known kinds and captured partial sequences can reach the journal', () => {
  const [partial] = scenario('completed').retained;
  const sink = collector(partial.origin, partial.interactionId, run.clockComparison.fromSequence,
    run.clockComparison.toSequence, [run.trace.sequence.reloadBoot]);
  assert.equal(sink.receive({ ...partial, kind: 'other' }), 'unknown-kind');
  assert.equal(sink.receive({ ...partial, browserSequence: 999 }), 'wrong-checkpoint');
  assert.equal(sink.receive({ ...partial, browserSequence: undefined }), 'wrong-checkpoint');
  assert.equal(sink.records.size, 0);
  assert.equal(sink.receive(partial), 'accepted');
  assert.equal(sink.receive({ ...partial }), 'duplicate');
});

test('a wrong checkpoint cannot displace a valid record or hide a conflicting payload', () => {
  const [final, outcome] = scenario('completed').retained.filter(r => r.kind !== 'partial');
  const sink = collector(final.origin, final.interactionId, run.clockComparison.fromSequence, run.clockComparison.toSequence);
  for (const [good, field] of [[final, 'endedAtBrowserSequence'], [outcome, 'relevantInteractionEndBrowserSequence']]) {
    const wrong = { ...good, [field]: 999 };
    assert.equal(sink.receive(wrong), 'wrong-checkpoint');
    assert.equal(sink.receive(good), 'accepted');
    assert.equal(sink.receive({ ...good }), 'duplicate');
    assert.equal(sink.receive(wrong), 'conflict');
  }
  assert.equal(sink.receive({ ...outcome, assessment: 'abandoned' }), 'conflict');
  assert.deepEqual([...sink.records.values()], [final, outcome]);
});

test('one fixture instruction survives a real reload and a verified BFCache restore', () => {
  const { browserA, sequence } = run.trace;
  const row = id => browserA.journal.find(event => event.sequence === id);
  const start = browserA.journal.find(event => event.event === 'instruction-start');
  const end = browserA.journal.find(event => event.event === 'interaction-end');
  const reload = row(sequence.reloadBoot);
  const hidden = row(sequence.hidden);
  const visible = row(sequence.visible);
  const restored = row(sequence.sameOriginRestore);
  assert.equal(start.documentId, sequence.firstDocument);
  assert.notEqual(reload.documentId, start.documentId);
  assert.equal(reload.navigationType, 'reload');
  assert.notEqual(sequence.awayDocument, reload.documentId);
  assert.equal(end.documentId, reload.documentId);
  assert.equal(new Set(browserA.journal.map(event => event.interactionId)).size, 1);
  assert.ok(start.trusted && end.trusted);
  assert.deepEqual(
    [hidden, visible, restored].map(({ event, visibility, persisted, trusted }) =>
      [event, visibility, persisted, trusted]),
    [
      ['visibilitychange', 'hidden', null, true],
      ['visibilitychange', 'visible', null, true],
      ['pageshow', 'visible', true, true],
    ],
  );
  assert.ok([hidden, visible, restored].every(event => event.documentId === reload.documentId));
  assert.ok(hidden.sequence < visible.sequence && visible.sequence < restored.sequence);
});

test('reload resets the time origin and restoration preserves it', () => {
  const { clockComparison, trace } = run;
  const row = id => trace.browserA.journal.find(event => event.sequence === id);
  const start = row(clockComparison.fromSequence);
  const end = row(clockComparison.toSequence);
  const restore = row(trace.sequence.sameOriginRestore);
  const changedBy = end.timeOriginMs - start.timeOriginMs;
  assert.ok(changedBy > 0);
  assert.equal(end.timeOriginMs, restore.timeOriginMs);
  assert.ok(clockComparison.rebasedElapsedMs > 0);
  assert.ok(Math.abs(clockComparison.rebasedElapsedMs - clockComparison.rawNowDifferenceMs - changedBy) < 0.002);
  assert.equal(clockComparison.rows.find(event => event.sequence === start.sequence).elapsedFromInstructionStartMs, 0);
});

const scores = {
  completed: [[1, 1, 1, 0, 0], [1, 1, 1, 0, 0]],
  abandoned: [[1, 1, 1, 0, 0], [1, 1, 1, 0, 0]],
  'repeated-delivery': [[1, 2, 1, 1, 0], [1, 2, 1, 1, 0]],
  'lost-outcome-then-retry': [[1, 1, 1, 0, 0], [1, 1, 1, 0, 0]],
  'lost-final': [[1, 0, 0, 0, 1], [1, 1, 1, 0, 0]],
  'lost-outcome': [[1, 1, 1, 0, 0], [1, 0, 0, 0, 1]],
  'no-outcome-produced': [[1, 1, 1, 0, 0], [0, 0, 0, 0, 0]],
};

for (const [name, expected] of Object.entries(scores)) {
  test(`${name}: count final and outcome delivery against the fixture`, () => {
    const { counts, retained } = scenario(name);
    assert.deepEqual(['final', 'outcome'].map(kind => {
      const { expected, received, retained, duplicates, missing, rejected, unexpected } = counts[kind];
      assert.equal(rejected, 0);
      assert.equal(unexpected, 0);
      return [expected, received, retained, duplicates, missing];
    }), expected);
    assert.deepEqual(
      retained.filter(report => report.kind === 'partial').map(report => report.browserSequence),
      [run.trace.sequence.reloadBoot, run.trace.sequence.hidden,
        run.trace.sequence.visible, run.trace.sequence.sameOriginRestore],
    );
  });
}

test('a repeated partial stays separate, and a lost outcome is retried with the same envelope', () => {
  const repeated = scenario('repeated-delivery').attempts;
  assert.deepEqual(repeated.filter(attempt => attempt.disposition === 'duplicate')
    .map(attempt => attempt.report.kind), ['partial', 'final', 'outcome']);
  const retries = scenario('lost-outcome-then-retry').attempts.filter(attempt => attempt.report.kind === 'outcome');
  assert.deepEqual(retries.map(attempt => attempt.disposition), ['dropped-before-collector', 'accepted']);
  assert.deepEqual(retries[0].report, retries[1].report);
});

test('completed and abandoned assessments are both produced after the real page close', () => {
  const close = run.trace.close.hostAtMs;
  const end = run.clockComparison.toSequence;
  for (const name of ['completed', 'abandoned']) {
    const { attempts } = scenario(name);
    const final = attempts.find(attempt => attempt.report.kind === 'final');
    const outcome = attempts.find(attempt => attempt.report.kind === 'outcome');
    assert.equal(final.report.endedAtBrowserSequence, end);
    assert.equal(outcome.report.relevantInteractionEndBrowserSequence, end);
    assert.equal(outcome.report.interactionId, final.report.interactionId);
    assert.equal(outcome.report.assessment, name);
    assert.ok(final.hostAtMs < close);
    assert.ok(close < outcome.report.producedAtHostMs && outcome.report.producedAtHostMs <= outcome.hostAtMs);
  }
  assert.equal(scenario('no-outcome-produced').attempts.some(attempt => attempt.report.kind === 'outcome'), false);
});

test('a second origin sees a fresh journal and rejects original or relabeled foreign records', () => {
  const { browserA, browserB } = run.trace;
  assert.notEqual(browserA.interactionId, browserB.interactionId);
  assert.notEqual(browserA.journal[0].origin, browserB.journal[0].origin);
  assert.deepEqual(browserB.journal.map(event => event.event), ['boot', 'pageshow']);
  for (const { foreignAttempts, foreignRetained } of run.scenarios) {
    assert.equal(foreignRetained, 0);
    for (const kind of new Set(foreignAttempts.map(attempt => attempt.reportKind))) {
      assert.deepEqual(foreignAttempts.filter(attempt => attempt.reportKind === kind)
        .map(attempt => attempt.disposition), ['wrong-origin', 'unknown-interaction']);
    }
  }
});
