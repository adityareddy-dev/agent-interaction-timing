import { checkClock } from './clock.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
function verify(folder, expectedChunks) {
  const direct = JSON.parse(read(folder+'direct.json'));
  const trace = JSON.parse(read(folder+'observed.json'));
  assert.equal(trace.adapterSha256, createHash('sha256').update(read('measure.js').replaceAll('\r\n', '\n')).digest('hex'));
  for (const field of ['chrome', 'node', 'component', 'manifest', 'runnerSha256', 'suiteSha256', 'features']) {
    assert.deepEqual(trace[field], direct[field]);
  }
  const cases = ['det-03', 'det-02', 'write-04', 'create-03'];
  const keys = cases.flatMap(id => [1, 2].map(rep => [id, rep]));
  for (const rows of [direct.results, trace.rows]) {
    assert.deepEqual(rows.map(r => [r.caseId, r.rep]), keys);
  }
  for (const r of direct.results) {
    assert.equal(r.status, 'complete');
    assert(r.firstTextMs > 0 && r.firstTextMs <= r.lastTextMs && r.lastTextMs <= r.closeMs);
    assert(r.firstUnits > 0 && r.units >= r.firstUnits);
  }
  let total = 0, empty = 0, rates = 0;
  const near = (a, b) => assert(Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-6);
  for (const row of trace.rows) {
    const { observed: o, patched: p, comparison, originalProjection } = row;
    assert.equal(row.status, 'completed');
    checkClock(row);
    assert.equal(row.samplingMode, 'balanced');
    assert.equal(p.truncated, false);
    assert.equal(o.cancelMs, null);
    assert.equal(o.cancelDoneMs, null);
    assert.equal(o.chunkCount, o.chunks.length);
    let previous = 0;
    for (const { atMs, codeUnits } of o.chunks) {
      assert(Number.isInteger(codeUnits) && codeUnits >= 0 && previous <= atMs && atMs <= o.closeMs);
      previous = atMs;
    }
    const text = o.chunks.filter(c => c.codeUnits > 0);
    total += o.chunks.length;
    empty += o.chunks.length - text.length;
    assert.equal(o.textChunkCount, text.length);
    assert.equal(o.emptyChunkCount, o.chunks.length - text.length);
    const first = text[0], last = text.at(-1);
    const units = text.reduce((n, c) => n + c.codeUnits, 0);
    const later = units - first.codeUnits;
    assert.equal(o.firstChunkMs, o.chunks[0].atMs);
    assert.equal(o.lastChunkMs, o.chunks.at(-1).atMs);
    assert.deepEqual(originalProjection, { ttftMs: Math.round(o.firstChunkMs),
      totalMs: Math.round(o.closeMs), outputCodeUnits: units });
    assert.equal(o.firstTextMs, first.atMs);
    assert.equal(o.lastTextMs, last.atMs);
    assert.equal(p.firstChunkCodeUnits, first.codeUnits);
    assert.equal(o.firstChunkCodeUnits, first.codeUnits);
    assert.equal(o.totalCodeUnits, units);
    assert.equal(p.outputCodeUnits, units);
    assert.equal(o.laterCodeUnits, later);
    near(o.textGapMs, last.atMs - first.atMs);
    assert(p.ttftMs <= p.lastTextMs && p.lastTextMs <= p.totalMs);
    assert(o.sessionReadyMs <= 0 && o.firstNextMs >= first.atMs &&
      o.lastNextMs >= last.atMs && o.lastNextMs <= o.closeMs && o.afterTotalMs >= o.closeMs);
    const next = { ttft: o.firstNextMs, lastText: o.lastNextMs, total: o.afterTotalMs };
    for (const [name, runner, observed] of [['ttft', p.ttftMs, first.atMs],
      ['lastText', p.lastTextMs, last.atMs], ['total', p.totalMs, o.closeMs]]) {
      const { boundsMs, deltaMs, matches } = comparison[name];
      assert(matches && boundsMs[0] === observed && observed <= runner && runner <= boundsMs[1]);
      near(boundsMs[1], next[name] - o.sessionReadyMs);
      near(deltaMs, runner - observed);
    }
    assert(comparison.firstChunkCodeUnitsMatch && comparison.outputCodeUnitsMatch);
    for (const [gap, reported] of [[o.textGapMs, o.unitsPerSecond], [p.lastTextMs - p.ttftMs, p.unitsPerSecond]]) {
      if (later && gap > 0) near(reported, 1000 * later / gap);
      else assert.equal(reported, null);
    }
    if (p.unitsPerSecond !== null) rates++;
  }
  assert.deepEqual([total, empty, rates], [expectedChunks, 0, 6]);
  console.log({ folder, direct: direct.results.length, observed: trace.rows.length, total, empty, rates });
}

verify('./', 201);
verify('repeat/', 183);
