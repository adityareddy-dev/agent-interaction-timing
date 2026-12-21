import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compare, nativeFlightCount, summarize } from './run-flight-discovery.mjs';
import { flightReport } from './flight-report.mjs';
import { readFlights } from './flight-read.mjs';

function capture(suffix = '') {
  return ['discovery', 'consumer'].map(kind =>
    JSON.parse(readFileSync(new URL(`results/flight-${kind}${suffix}.json`, import.meta.url), 'utf8')));
}

test('reconstruct both published builds from the ordered events and the two consumer reads', () => {
  for (const suffix of ['', '-160']) {
    const result = flightReport(...capture(suffix));
    assert.equal(result.before.missingListFlightsAtReply, 20);
    assert.equal(result.after.missingListFlightsAtReply, 0);
    for (const key of ['before', 'after']) {
      assert.equal(result[key].native.verifiedResults, 20);
      assert.equal(result[key].immediateUnknownTool, 5);
      assert.equal(result[key].verifiedAfterNotification, 5);
    }
  }
});

test('a different observation survives reporting, but a false summary or mismatched capture fails', () => {
  const [native, consumer] = capture();
  consumer.after.rows[0].firstRead = { flights: 68 };
  assert.equal(flightReport(native, consumer).after.immediate68Flights, 1);
  assert.throws(() => flightReport(native, capture('-160')[1]), /different Chrome builds/);
  const swapped = { ...consumer, after: consumer.before, before: consumer.after };
  assert.throws(() => flightReport(native, swapped));
  native.before.partial = 0;
  assert.throws(() => flightReport(native, consumer), /partial/);
  native.before.partial = 20;
  native.before.rows[0].atReply = native.expected;
  assert.throws(() => flightReport(native, consumer));
});

test('a missing reply is never a complete or partial reply', () => {
  const late = { status: 'deadline', missing: null, final: {} };
  const partial = { status: 'Completed', missing: ['listFlights'], final: {} };
  assert.equal(summarize([late]).partialRate, null);
  assert.deepEqual(summarize([late, partial]), {
    navigations: 2, completed: 1, failedOrMissing: 1, partial: 1, partialRate: 1, verifiedResults: 0,
  });
});

test('native listFlights accepts direct arrays and the demo’s earlier text result', () => {
  const wrapped = text => ({ content: [{ type: 'text', text }] });
  for (const rows of [[], [{ id: 1 }], Array(68).fill({})]) {
    assert.equal(nativeFlightCount(rows), rows.length);
    assert.equal(nativeFlightCount(wrapped(JSON.stringify(rows))), rows.length);
  }
  for (const output of [
    null, '[]', { length: 68 }, { content: [] }, wrapped('bad JSON'),
    wrapped('"not rows"'), wrapped('{"length":68}'), { ...wrapped('[]'), isError: true },
    { content: { 0: { type: 'text', text: '[]' } } },
    { content: [{ type: 'image', text: '[1]' }] },
    { content: [{ text: '[]' }] },
  ]) {
    assert.throws(() => nativeFlightCount(output));
  }
});

test('a listFlights response must be an array and each error remains a separate observation', async () => {
  const deliver = value => async () => ({ content: [{ text: JSON.stringify(value) }] });
  assert.equal((await readFlights(deliver('x'.repeat(68)))).kind, 'payload');
  assert.equal((await readFlights(deliver({ length: 68 }))).kind, 'payload');
  assert.equal((await readFlights(async () => { throw Error('failed'); })).kind, 'rpc');
  assert.equal((await readFlights(async () => ({ isError: true }))).kind, 'tool');
  const [native, consumer] = capture();
  const row = consumer.after.rows[0];
  row.firstRead = await readFlights(deliver(Array(67).fill({})));
  row.retry = await readFlights(async () => ({ isError: true }));
  row.flights = null;
  row.noticeMs[0] = row.replyMs / 2;
  const result = flightReport(native, consumer).after;
  assert.deepEqual(result.otherImmediateCounts, [67]);
  assert.equal(result.notifiedBeforeReply, 1);
  assert.equal(result.notifiedBeforeFirstReadFinished, 1);
  assert.equal(result.retryErrors, 1);
  assert.equal(result.verifiedAfterNotification, 4);
});

test('a late response stays outside the completed denominator even after the final read succeeds', () => {
  const [native, consumer] = capture();
  const build = native.before;
  Object.assign(build.rows[0], { status: 'deadline', atReply: null, replyMs: null, missing: null });
  Object.assign(build, summarize(build.rows));
  const { before } = flightReport(native, consumer);
  assert.equal(before.native.failedOrMissing, 1);
  assert.equal(before.native.completed, 19);
  assert.equal(before.native.partial, 19);
  assert.equal(before.native.verifiedResults, 20);
  build.rows[0].events = build.rows[0].events.filter(e => e.call !== 'read');
  assert.throws(() => flightReport(native, consumer), /listFlights response/);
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
