import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { reconcile } from "../docs/retry-counter/trace.mjs";

const json = path => JSON.parse(readFileSync(new URL("../docs/retry-counter/" + path, import.meta.url)));
const recording = json("recording.json");
const rows = json("sentry.json");
test("the Sentry readback and SDK export match on every span", () => {
  const traces = reconcile(recording, [...rows].reverse());
  assert.equal(rows.length, 17);
  assert.deepEqual(traces.map(t => t.events.map(e => e.total)),
    [[0,1,1,1,1], [0,1,1,2,2], [0,1,1,1]]);
  assert.deepEqual(traces.map(t => t.events.filter(e => e.kind === "model").map(e => e.name)),
    [["increment","retry"], ["increment","retry"], ["increment","stop"]]);
  assert.deepEqual(traces.map(t => t.events.filter(e => e.kind === "tool").map(e => [e.key, e.delivery])),
    [[["operation-1","unavailable"],["operation-1","delivered"]],
     [["operation-1","unavailable"],["operation-2","delivered"]],
     [["operation-1","delivered"]]]);
});
test("missing, repeated, cross-trace and changed data fail closed", () => {
  for (const mutate of [
    r => r.pop(), r => r[0] = r[1], r => r[0].trace = r.at(-1).trace,
    r => r.find(row => row["gen_ai.usage.output_tokens"])["gen_ai.usage.output_tokens"]++,
    r => delete r.find(row => row["fixture.key"])["fixture.key"],
    r => r.find(row => row["gen_ai.tool.call.result"])["gen_ai.tool.call.result"] = "{}"
  ]) {
    const modified = structuredClone(rows);
    mutate(modified);
    assert.throws(() => reconcile(recording, modified));
  }
});
test("recorded arguments and model decisions agree with the replay", () => {
  for (const [field, previous, next] of [
    ["gen_ai.tool.call.arguments", '{"key":"operation-2"}', '{"key":"operation-1"}'],
    ["fixture.action", "retry", "stop"]
  ]) {
    const changed = structuredClone(recording);
    const spans = changed.batches.flatMap(([, batch]) => batch.items);
    spans.find(s => s.attributes[field]?.value === previous).attributes[field].value = next;
    assert.throws(() => reconcile(changed, rows), /arguments|action/);
  }
});
test("the ledger derives effects from the host keys", () => {
  const changed = structuredClone(recording);
  const spans = changed.batches.flatMap(([, batch]) => batch.items);
  spans.find(s => s.attributes["fixture.key"]?.value === "operation-2").attributes["fixture.effect_delta"].value = 0;
  assert.throws(() => reconcile(changed, rows), /ledger/);
});
