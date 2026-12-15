import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runFrameDiscovery } from './run-frame-discovery.mjs';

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

test('read the same two tools while only one publisher is done', async t => {
  const report = await runFrameDiscovery({v2: process.env.WEBMCP_V2 === '1'}, 2);
  if (report.result === 'unavailable') return t.skip('The registration hold or frame reader is unavailable');
  compare(report, 2);
});
