#!/usr/bin/env bash
set -euo pipefail
out=${1:?Usage: bash harness/flight-discovery.sh NEW_DIRECTORY}
bash harness/build-flight-demo.sh "$out"
node harness/run-flight-discovery.mjs "$out/before/dist" "$out/after/dist" 20 > "$out/native.json"
FLIGHT_BUILDS="$out" node --test harness/flight-discovery.test.mjs
npm install --prefix "$out/consumer" --ignore-scripts --no-audit --no-fund webmcpx@0.2.8
node harness/run-flight-consumer.mjs "$out" "$out/consumer/node_modules/webmcpx/agent/mcp.js" 5 > "$out/consumer.json"
node --input-type=module - "$out" <<'JS'
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const load = name => JSON.parse(readFileSync(process.argv[2] + '/' + name + '.json', 'utf8'));
const native = load('native');
const consumer = load('consumer');
const pins = {
  before: 'd4ae8c418ac787dd38bdcd55d5ed6a0e12c7daf5',
  after: '21d7437a93e736f1ccbde0825724bafcde8385aa',
};
console.log(native.browser, consumer.version, consumer.consumer);
for (const key of ['before', 'after']) {
  const { rows, revision, sha256 } = consumer[key];
  assert.equal(sha256, native[key].sha256);
  assert.equal(revision, native[key].revision);
  assert.equal(revision, pins[key]);
  const ready = names => native.expected.every(name => names.includes(name));
  const verified = rows.filter(r => r.notified && ready(r.nextList) && r.flights === 68).length;
  console.log(key, {
    revision, searches: native[key].navigations, partialAtReply: native[key].partial,
    failedOrMissing: native[key].failedOrMissing, consumerRuns: rows.length,
    immediateReadErrors: rows.filter(r => r.firstRead.error).length,
    partialAtFirstList: rows.filter(r => !ready(r.firstList)).length, verifiedAfterNotification: verified,
  });
  assert.equal(verified, rows.length);
}
JS
