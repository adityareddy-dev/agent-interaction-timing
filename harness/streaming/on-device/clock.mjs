import assert from 'node:assert/strict';

// All observer times are relative to promptStreaming(). The runner starts
// between session readiness and that call. Each reading narrows that interval.
export function checkClock({ observed: o, patched: p }) {
  const first = o.chunks.findIndex(c => c.codeUnits > 0);
  const last = o.chunks.findLastIndex(c => c.codeUnits > 0);
  assert(first >= 0 && last >= first);
  if (first === last) {
    assert.equal(p.ttftMs, p.lastTextMs, 'single chunk has one runner timestamp');
    assert.equal(o.firstNextMs, o.lastNextMs, 'single chunk has one subsequent read');
  }
  let earliest = o.sessionReadyMs;
  let latest = 0;
  for (const [index, after, reported] of [[first, o.firstNextMs, p.ttftMs],
    [last, o.lastNextMs, p.lastTextMs], [null, o.afterTotalMs, p.totalMs]]) {
    const before = index === null ? o.closeMs : o.chunks[index].atMs;
    assert([before, after, reported].every(Number.isFinite) && before <= after);
    if (index !== null) {
      assert(after <= (o.chunks[index + 1]?.atMs ?? o.closeMs), 'next() must precede the next delivery');
    }
    earliest = Math.max(earliest, before - reported);
    latest = Math.min(latest, after - reported);
  }
  assert(earliest <= latest + 1e-6, 'timestamps lack a common start');
}
