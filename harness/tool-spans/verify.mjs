import assert from 'node:assert/strict';

const endpointToleranceMs = 0.005;
const timerToleranceMs = 2;

const expected = {
  direct: { callbacks: 1, reconstructedTurns: [], pendingTurns: [] },
  matched: { callbacks: 1, reconstructedTurns: [1], pendingTurns: [] },
  'extra-before': { callbacks: 1, reconstructedTurns: [1], pendingTurns: [] },
  'extra-after': { callbacks: 1, reconstructedTurns: [1], pendingTurns: [] },
  'unknown-id': { callbacks: 1, reconstructedTurns: [null], pendingTurns: [1] },
  'missing-id': { callbacks: 1, reconstructedTurns: [null], pendingTurns: [1] },
  'reordered-unique-ids': { callbacks: 2, reconstructedTurns: [2, 1], pendingTurns: [] },
  'reordered-duplicate-id': { callbacks: 2, reconstructedTurns: [1, 2], pendingTurns: [] },
};

function near(actual, target, label) {
  assert.ok(Math.abs(actual - target) <= endpointToleranceMs, `${label}: ${actual} vs ${target}`);
}

export function verifyReplay({ rows, clocks, repeatCount, bodyMs, betweenRegistrationsMs }) {
  assert.ok(Number.isFinite(clocks.pageOriginEpochMs) && Number.isFinite(clocks.hostOriginEpochMs));
  const [lower, upper] = clocks.pageMinusHostEpochOffsetBoundsMs;
  assert.ok(Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper);
  assert.equal(rows.length, repeatCount * Object.keys(expected).length);

  const counts = {
    runs: rows.length,
    callbackObservations: 0,
    cdpInvocations: 0,
    cdpCompleted: 0,
    reconstructedSpans: 0,
    directCallbacksWithoutToolSpan: 0,
    exactAssociations: 0,
    unknownIdNoAssociation: 0,
    missingIdNoAssociation: 0,
    ambiguousDuplicateIdMisassociations: 0,
    privacyCheckedSpans: 0,
  };
  const offsets = [];

  for (let repeat = 1; repeat <= repeatCount; repeat++) {
    assert.deepEqual(rows.filter(row => row.repeat === repeat).map(row => row.name).sort(), Object.keys(expected).sort());
  }

  for (const row of rows) {
    const { name, callbackRows, waits, registrations, delivery, consumeAtMs, pendingTurns, spans } = row;
    const outcome = expected[name];
    assert.equal(callbackRows.length, outcome.callbacks, name);
    assert.equal(spans.length, delivery.length, name);
    assert.deepEqual(pendingTurns, outcome.pendingTurns, name);
    assert.deepEqual(spans.map(span => span.turnIndex), outcome.reconstructedTurns, name);
    assert.equal(row.exportedSpans, name === 'direct' ? 0 : spans.length + 1, name);
    assert.ok(row.privacyPass, name);

    counts.privacyCheckedSpans += row.exportedSpans;
    counts.callbackObservations += callbackRows.length;
    counts.reconstructedSpans += spans.length;
    counts.cdpInvocations += row.cdpInvocations;
    counts.cdpCompleted += row.cdpCompleted;
    assert.equal(row.cdpInvocations, row.cdpCompleted, name);

    for (const callback of callbackRows) {
      assert.ok(callback.endedAtMs - callback.startedAtMs >= bodyMs - timerToleranceMs, name);
    }
    assert.equal(new Set(callbackRows.map(callback => callback.slot)).size, callbackRows.length, name);

    if (name === 'direct') {
      assert.equal(row.cdpInvocations, 0);
      assert.equal(consumeAtMs, null);
      counts.directCallbacksWithoutToolSpan += callbackRows.length;
      continue;
    }

    assert.equal(row.cdpInvocations, callbackRows.length, name);
    assert.ok(callbackRows[0].startedAtMs - registrations.at(-1).runnableMs >= waits[0] - timerToleranceMs, name);
    assert.ok(consumeAtMs - callbackRows.at(-1).endedAtMs >= waits[1] - timerToleranceMs, name);
    if (registrations.length > 1) {
      assert.ok(registrations[1].runnableMs - registrations[0].runnableMs
        >= betweenRegistrationsMs - timerToleranceMs, name);
      assert.deepEqual(delivery.map(reply => reply.slot), ['b', 'a'], name);
    }

    for (const [index, span] of spans.entries()) {
      const reply = delivery[index];
      const callback = callbackRows.find(item => item.slot === reply.slot);
      const intended = registrations.find(call => call.slot === reply.slot);
      const selected = registrations.find(call => call.turnIndex === span.turnIndex);
      assert.ok(callback && intended, name);
      assert.ok(span.ok && span.hasFixtureParent && span.sameFixtureTrace, name);
      assert.equal(span.id, reply.id, name);
      near(span.endMs, consumeAtMs, name);
      near(span.startMs, selected?.runnableMs ?? consumeAtMs, name);
      near(span.durationMs, span.endMs - span.startMs, name);

      const callbackMs = callback.endedAtMs - callback.startedAtMs;
      const startLeadMs = callback.startedAtMs - span.startMs;
      const endLagMs = span.endMs - callback.endedAtMs;
      if (!selected) {
        near(span.durationMs, 0, name);
        assert.ok(startLeadMs < 0, name);
        if (reply.id === null) counts.missingIdNoAssociation++;
        else counts.unknownIdNoAssociation++;
      } else if (selected.slot === intended.slot) {
        assert.ok(startLeadMs > 0 && endLagMs > 0, name);
        near(span.durationMs - callbackMs, startLeadMs + endLagMs, name);
        counts.exactAssociations++;
      } else {
        assert.equal(name, 'reordered-duplicate-id');
        assert.equal(selected.id, intended.id, name);
        assert.ok(Math.abs(selected.runnableMs - intended.runnableMs) > timerToleranceMs, name);
        counts.ambiguousDuplicateIdMisassociations++;
      }

      offsets.push({ name, callbackMs, startLeadMs, endLagMs, spanMs: span.durationMs });
    }
  }

  return { counts, offsets };
}
