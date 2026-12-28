import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildRegisterToolArgs, runFrameDiscovery } from './run-frame-discovery.mjs';

function compare({ reader, origin, deadlineMs, pairs }, repetitions) {
  assert.equal(deadlineMs, 150);
  assert.equal(pairs.length, repetitions);
  assert.notEqual(new URL(reader).port, new URL(origin).port);
  const base = ['global_help', 'global_nav'];
  const extended = [...base, 'page_calc', 'page_export', 'page_quote'];
  for (const { complete, partial } of pairs) {
    assert.equal(complete.route, partial.route);
    for (const run of [complete, partial]) {
      assert.equal(run.partial, run === partial);
      assert.ok(run.support.getTools);
      const final = run.partial ? extended : base;
      assert.deepEqual(run.events.map(e => e.stage), [
        'hold', 'dom', ...final.map(() => 'register'), 'release', 'register',
      ]);
      assert.deepEqual(run.events.filter(e => e.stage === 'register').map(e => e.name).sort(),
        [...final, 'page_update']);
      const rows = run.snapshots;
      assert.deepEqual(rows.map(s => s.label), ['before', 'initial', 'deadline', 'after', 'update']);
      assert.deepEqual(rows.map(s => s.publisherSettled), [false, !run.partial, !run.partial, true, true]);
      assert.deepEqual(rows.map(s => s.tools.map(t => t.name)), [[], base, base, final, [...final, 'page_update']]);
      for (const { tools, changes, atMs } of rows) {
        // Reduced clock precision can give a later event the same timestamp as this read.
        assert.ok(run.changes.filter(time => time < atMs).length <= changes);
        assert.ok(changes <= run.changes.filter(time => time <= atMs).length);
        for (const tool of tools) {
          assert.equal(tool.origin, origin);
          assert.equal(tool.description, 'Fixture tool ' + tool.name);
          assert.deepEqual(tool.inputSchema, { type: 'object' });
        }
      }
      assert.ok(run.elapsedMs >= deadlineMs - 1);
      assert.ok(rows[2].atMs - rows[1].atMs >= deadlineMs - 1);
    }
    for (const index of [1, 2]) {
      assert.deepEqual(complete.snapshots[index].tools, partial.snapshots[index].tools);
    }
  }
}

// These are measurements of a flagged implementation, not required event counts for every browser.
for (const v2 of [false, true]) {
  const file = 'frame-discovery-161' + (v2 ? '-v2' : '') + '.json';
  test('paired frame observations in ' + file, () => {
    const url = new URL('results/' + file, import.meta.url);
    const report = JSON.parse(readFileSync(url, 'utf8'));
    assert.equal(report.flags.some(f => f.includes('WebMCPv2')), v2);
    compare(report, 5);
    for (const { complete, partial } of report.pairs) {
      assert.equal(complete.route, v2 ? 'toolManager' : 'document');
      assert.deepEqual(complete.snapshots.map(s => s.changes), [0, 2, 2, 2, 3]);
      assert.deepEqual(partial.snapshots.map(s => s.changes), [0, 2, 2, 5, 6]);
    }
  });
}

function checkReaders(run) {
  const { readers, snapshots } = run;
  assert.equal(run.support.toolSourceConstructor, 'function');
  for (const key of ['early', 'late']) {
    const { matchesParent, updates, final } = readers[key];
    assert.ok(matchesParent);
    assert.equal(final.changes, updates.length);
    for (const { source } of snapshots) {
      const snapshot = source[key];
      if (!snapshot) continue;
      const { changes, atMs } = snapshot;
      assert.ok(updates.filter(e => e.atMs < atMs).length <= changes);
      assert.ok(changes <= updates.filter(e => e.atMs <= atMs).length);
    }
  }
  assert.equal(snapshots[0].source.late, null);
  assert.equal(snapshots[1].source.late, null);
  assert.ok(snapshots[2].source.late);
}

// Counts below describe one Canary recording. A later browser can deliver different events.
test('ToolSource readers in the Canary 162 recording, including release without registration', () => {
  const url = new URL('results/frame-discovery-162-v2.json', import.meta.url);
  const report = JSON.parse(readFileSync(url, 'utf8'));
  assert.equal(report.browser, '162.0.8230.0');
  assert.ok(report.flags.some(flag => flag.includes('WebMCPv2')));
  compare(report, 5);
  for (const { complete, partial, releaseOnly } of report.pairs) {
    const initial = complete.snapshots[2].tools;
    for (const run of [complete, partial, releaseOnly]) {
      checkReaders(run);
      const { early, late } = run.snapshots[2].source;
      assert.deepEqual(early.tools, initial);
      assert.equal(early.changes, 2);
      assert.deepEqual(late.tools, []);
      assert.equal(late.changes, 0);
      assert.deepEqual(run.readers.late.updates[0].names, initial.map(t => t.name));
      for (const reader of [run.readers.early, run.readers.late]) {
        assert.deepEqual(reader.final.tools, run.snapshots.at(-1).tools);
      }
    }
    const [, , deadline, holding, after, update] = releaseOnly.snapshots;
    assert.deepEqual(releaseOnly.events.map(e => e.stage),
      ['hold', 'dom', 'register', 'register', 'release', 'register']);
    assert.deepEqual([deadline, holding, after, update].map(s => s.publisherSettled), [false, false, true, true]);
    assert.ok(after.atMs - holding.atMs >= report.deadlineMs - 1);
    const [release, registration] = releaseOnly.events.slice(-2);
    assert.equal(registration.name, 'page_update');
    assert.ok(registration.atMs - release.atMs >= report.deadlineMs - 1);
    for (const key of ['early', 'late']) {
      assert.deepEqual(holding.source[key].tools, initial);
      assert.deepEqual(after.source[key].tools, initial);
      assert.equal(after.source[key].changes, holding.source[key].changes);
      const reader = releaseOnly.readers[key];
      assert.equal(update.source[key].changes, after.source[key].changes + 1);
      assert.deepEqual(update.source[key].tools, update.tools);
      assert.deepEqual(reader.updates.at(-1).names, update.tools.map(t => t.name));
      assert.equal(reader.final.changes, update.source[key].changes);
    }
    assert.deepEqual(update.tools.map(t => t.name), ['global_help', 'global_nav', 'page_update']);
  }
});

test('buildRegisterToolArgs emits dual-compat exposedToOrigins and legacy exposedTo', () => {
  const reader = 'http://127.0.0.1:41234';
  const v2 = buildRegisterToolArgs({ name: 'global_help', reader, useToolManager: true });
  assert.equal(v2.tool.name, 'global_help');
  assert.deepEqual(v2.tool.exposedToOrigins, [reader]);
  assert.deepEqual(v2.tool.naturalLanguageProperties.outputSchema, { type: 'object' });
  assert.deepEqual(v2.options, { exposedToOrigins: [reader], exposedTo: [reader] });

  const legacy = buildRegisterToolArgs({ name: 'global_help', reader, useToolManager: false });
  assert.equal(legacy.tool.name, 'global_help');
  assert.equal(legacy.tool.description, 'Fixture tool global_help');
  assert.equal(legacy.tool.naturalLanguageProperties, undefined);
  assert.equal(legacy.tool.exposedToOrigins, undefined);
  assert.deepEqual(legacy.options, { exposedToOrigins: [reader], exposedTo: [reader] });

  assert.throws(() => buildRegisterToolArgs({ name: '', reader }), TypeError);
  assert.throws(() => buildRegisterToolArgs({ name: 't', reader: '' }), TypeError);
});

test('read the same two tools while only one publisher is done', async t => {
  const report = await runFrameDiscovery({v2: process.env.WEBMCP_V2 === '1'}, 2);
  if (report.result === 'unavailable') return t.skip('The registration hold or frame reader is unavailable');
  compare(report, 2);
  for (const pair of report.pairs) {
    if (pair.partial.support.toolSourceConstructor === 'function') {
      for (const run of [pair.complete, pair.partial, pair.releaseOnly]) checkReaders(run);
    } else {
      assert.equal(pair.partial.readers, undefined);
      assert.equal(pair.releaseOnly, undefined);
    }
  }
});
