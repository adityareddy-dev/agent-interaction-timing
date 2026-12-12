import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { expected, search, summarize } from './run-flight-discovery.mjs';
import { isMain } from './lab-browser.mjs';

const pins = {
  before: 'd4ae8c418ac787dd38bdcd55d5ed6a0e12c7daf5',
  after: '21d7437a93e736f1ccbde0825724bafcde8385aa',
};
const complete = names => expected.every(name => names.includes(name));

function checkEvents(row) {
  const catalog = new Set();
  let replies = 0;
  let reads = 0;
  for (const e of row.events) {
    if (e.event === 'toolsAdded') for (const name of e.names) catalog.add(name);
    if (e.event === 'toolsRemoved') for (const name of e.names) catalog.delete(name);
    if (e.event === 'toolResponded' && e.call === 'search') {
      if (row.status === 'deadline') continue;
      replies++;
      assert.equal(e.status, row.status);
      assert.equal(e.atMs, row.replyMs);
      assert.deepEqual([...catalog].sort(), row.atReply);
      if (e.status === 'Completed') {
        assert.deepEqual(row.missing, expected.filter(name => !catalog.has(name)));
      }
    }
    if (e.event === 'toolResponded' && e.call === 'read' && e.status === 'Completed') reads++;
  }
  assert.equal(replies, row.status === 'deadline' ? 0 : 1);
  if (row.status === 'deadline') {
    assert.equal(row.atReply, null);
    assert.equal(row.replyMs, null);
  }
  if (row.flights !== null) assert.equal(reads, 1, 'missing or duplicate listFlights response');
  assert.deepEqual([...catalog].sort(), row.finalExternal);
}

export function flightReport(native, mcp) {
  assert.deepEqual(native.expected, expected);
  assert.deepEqual(native.search, search);
  assert.equal(native.node, mcp.node);
  assert.equal(mcp.version.split(/\s+/).at(-1), native.browser, 'different Chrome builds');
  assert.equal(mcp.consumer, 'webmcpx@0.2.8');
  assert.equal(mcp.mode, 'bundled polyfill');
  assert.notEqual(native.before.sha256, native.after.sha256);
  assert.equal(native.before.rows.length, native.after.rows.length);
  assert.equal(mcp.before.rows.length, mcp.after.rows.length);
  const report = { browser: native.browser, node: native.node, consumer: mcp.consumer, mode: mcp.mode };
  for (const [key, revision] of Object.entries(pins)) {
    const build = native[key];
    const { rows, sha256 } = mcp[key];
    assert.ok(rows.length && build.rows.length, 'empty capture');
    assert.equal(build.revision, revision);
    assert.equal(mcp[key].revision, revision);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.equal(build.sha256, sha256);
    build.rows.forEach(checkEvents);
    const counts = summarize(build.rows);
    for (const [field, value] of Object.entries(counts)) assert.equal(build[field], value, field);
    for (const row of rows) {
      assert.deepEqual(row.initial, ['searchFlights']);
      assert.ok(Boolean(row.firstRead.error) !== Number.isInteger(row.firstRead.flights));
      assert.ok(row.replyMs >= 0 && row.firstListMs >= row.replyMs && row.firstReadMs >= row.firstListMs);
      assert.ok(row.noticeMs.every(ms => Number.isFinite(ms) && ms >= 0));
      if (row.notified) assert.ok(row.noticeMs.length > 0);
      if ('retry' in row) {
        assert.equal(row.retry?.flights ?? null, row.flights);
        if (row.flights !== null) assert.equal(row.retry.kind, 'array');
      }
    }
    report[key] = {
      revision, sha256, native: counts,
      missingListFlightsAtReply: build.rows.filter(r => r.status === 'Completed' && r.missing.includes('listFlights')).length,
      consumerRuns: rows.length,
      partialAtFirstList: rows.filter(r => !complete(r.firstList)).length,
      immediateUnknownTool: rows.filter(r => r.firstRead.error?.startsWith('Unknown tool "listFlights"')).length,
      immediateErrors: rows.filter(r => r.firstRead.error).length,
      immediate68Flights: rows.filter(r => r.firstRead.flights === 68).length,
      otherImmediateCounts: rows.flatMap(r => Number.isInteger(r.firstRead.flights) && r.firstRead.flights !== 68
        ? [r.firstRead.flights] : []),
      notifiedBeforeReply: rows.filter(r => r.noticeMs[0] < r.replyMs).length,
      notifiedBeforeFirstReadFinished: rows.filter(r => r.noticeMs[0] < r.firstReadMs).length,
      retryErrors: rows.filter(r => r.retry?.error).length,
      otherRetryCounts: rows.flatMap(r => Number.isInteger(r.flights) && r.flights !== 68 ? [r.flights] : []),
      verifiedAfterNotification: rows.filter(r => r.notified && complete(r.nextList) && r.flights === 68).length,
    };
  }
  return report;
}

if (isMain(import.meta.url)) {
  const [native, mcp] = process.argv.slice(2);
  assert.ok(native && mcp, 'usage: node harness/flight-report.mjs native.json consumer.json');
  const load = path => JSON.parse(readFileSync(path, 'utf8'));
  const report = flightReport(load(native), load(mcp));
  console.log(JSON.stringify(report, null, 2));
  for (const build of [report.before, report.after]) {
    if (build.native.failedOrMissing || build.native.verifiedResults !== build.native.navigations ||
        build.verifiedAfterNotification !== build.consumerRuns || build.otherImmediateCounts.length ||
        build.immediateErrors !== build.immediateUnknownTool) process.exitCode = 1;
  }
}
