#!/usr/bin/env bash
set -euo pipefail
out=${1:?Usage: bash harness/streaming/replay.sh NEW_DIRECTORY}
patch_dir=$(cd "$(dirname "$0")" && pwd)
revision=e274adcc562e79cee5aab1a16796a615bc70dc5e
mkdir "$out"
cd "$out"
git init -q source
git -C source fetch -q --depth=1 https://github.com/webmachinelearning/built-in-ai-evals.git "$revision"
test "$(git -C source rev-parse FETCH_HEAD)" = "$revision"
mkdir original proposed before after
for copy in original proposed; do
  git -C source archive "$revision" runner.js eval.mjs metrics.js package.json data/prompts.jsonl rubrics test/evals.test.mjs | tar -x -C "$copy"
done
(
  cd proposed
  git init -q
  git apply --check "$patch_dir/streams.patch"
  git apply "$patch_dir/streams.patch"
  npm test
  node fixtures/timed-stream.mjs ../after
  node eval.mjs ../after/{A,B}.json --out ../after/report.md
)
(
  cd original
  npm test
  mkdir fixtures
  cp ../proposed/fixtures/timed-stream.mjs fixtures/
  node fixtures/timed-stream.mjs ../before
  node eval.mjs ../before/{A,B}.json --out ../before/report.md
)
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const load = (dir, id) => JSON.parse(readFileSync(dir + '/' + id + '.json')).responses[0];
for (const [id, last, rate] of [['A', 280, 120], ['B', 680, 20]]) {
  const old = load('before', id);
  const next = load('after', id);
  assert.equal(old.output, next.output);
  assert.equal(old.ttftMs, 10);
  assert.deepEqual([next.createMs, next.ttftMs, next.lastTextMs, next.totalMs], [5, 80, last, 980]);
  assert.equal(1000 * (next.output.length - next.firstChunkCodeUnits) / (last - next.ttftMs), rate);
}
JS
cp "$patch_dir/on-device/measure.js" "$patch_dir/on-device/measure.test.mjs" .
node --test measure.test.mjs "$patch_dir/on-device/clock.test.mjs"
node "$patch_dir/on-device/verify.mjs"
