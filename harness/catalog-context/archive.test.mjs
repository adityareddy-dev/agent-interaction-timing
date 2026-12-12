import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { catalog, steps } from '../catalog-fixture.mjs';

test('saved browser deltas use the same request with an empty definitions array', () => {
  const report = JSON.parse(readFileSync(new URL('measured.json', import.meta.url)));
  assert.equal(report.status, 'measured');
  assert.equal(report.session.contextUsageBefore, 0);
  assert.equal(report.session.contextUsageAfter, 0);
  assert.equal(report.rows.length, steps.length * 4);
  const deltas = [];
  for (const [index, { group, name, input }] of steps.entries()) {
    const rows = report.rows.filter(row => row.turn === index + 1);
    assert.deepEqual(rows.map(r => r.mode), ['zero', 'fixed', 'dynamic', 'host-deferred']);
    for (const row of rows) {
      const definitions = catalog.filter(c => row.mode === 'fixed' ||
        (row.mode === 'dynamic' && c.group === group) ||
        (row.mode === 'host-deferred' && c.definition.name === name)).map(c => c.definition);
      const bytes = data => Buffer.byteLength(JSON.stringify(data));
      assert.equal(row.promptDefinitionCount, definitions.length);
      assert.equal(row.promptDefinitionJsonBytes, bytes(definitions));
      assert.equal(row.promptUtf8Bytes, bytes({ request: { name, input }, definitions }));
      assert.equal(row.contextUsageDifferenceFromZero, row.measuredContextUsage - rows[0].measuredContextUsage);
    }
    deltas.push(rows.map(row => row.contextUsageDifferenceFromZero));
  }
  assert.deepEqual(deltas, [[0,497,163,41], [0,497,164,41], [0,497,168,41], [0,497,163,41]]);
});
