import assert from 'node:assert/strict';
import test from 'node:test';
import { compare, summarize } from './run-flight-discovery.mjs';

test('a missing reply is never a complete or partial reply', () => {
  const late = { status: 'deadline', missing: null, final: {} };
  const partial = { status: 'Completed', missing: ['listFlights'], final: {} };
  assert.equal(summarize([late]).partialRate, null);
  assert.deepEqual(summarize([late, partial]), {
    navigations: 2, completed: 1, failedOrMissing: 1, partial: 1, partialRate: 1, verifiedResults: 0,
  });
});

test('capture the catalog at the search response even when discovery later catches up',
  { skip: !process.env.FLIGHT_BUILDS && 'set FLIGHT_BUILDS to the build directory' }, async () => {
    const root = process.env.FLIGHT_BUILDS;
    const result = await compare(root + '/before/dist', root + '/after/dist', 3);
    for (const build of [result.before, result.after]) {
      assert.equal(build.verifiedResults, 3);
      assert.equal(build.failedOrMissing, 0);
      for (const row of build.rows) {
        const seen = new Set();
        for (const event of row.events) {
          if (event.event === 'toolResponded' && event.call === 'search') break;
          for (const name of event.names ?? []) {
            if (event.event === 'toolsAdded') seen.add(name);
            if (event.event === 'toolsRemoved') seen.delete(name);
          }
        }
        assert.deepEqual([...seen].sort(), row.atReply);
        assert.deepEqual(row.final.names, result.expected);
      }
    }
    assert.equal(result.after.partial, 0);
  });
