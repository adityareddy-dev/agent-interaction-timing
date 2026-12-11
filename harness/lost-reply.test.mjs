import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { runLostReply } from './run-lost-reply.mjs';

let run;
before(async () => {
  run = await runLostReply();
});

const get = name => run.results.find(result => result.name === name);
const callbackStatuses = result => result.attempts.map(attempt => attempt.browser.response.status);
const deliveryStatuses = result => result.attempts.map(attempt => attempt.agent.status);

test('delivered reply and read both complete while the page applies exactly one effect', () => {
  const result = get('delivered');
  assert.deepEqual(callbackStatuses(result), ['Completed', 'Completed']);
  assert.deepEqual(deliveryStatuses(result), ['delivered', 'delivered']);
  assert.deepEqual(result.attempts[1].agent.response.output, { counter: 1, applied: true });
  assert.equal(result.effects.length, 1);
  assert.equal(result.displayedCounter, 1);
  assert.equal(result.outcomes[0].agentTaskAssessment, 'completed');
});

test('a missing reply leaves the caller uncertain after the browser reports completion', () => {
  const result = get('lost-unconfirmed');
  const [first] = result.attempts;
  assert.deepEqual(callbackStatuses(result), ['Completed']);
  assert.deepEqual(deliveryStatuses(result), ['unavailable']);
  assert.ok(!Object.hasOwn(first.agent, 'response'));
  assert.ok(first.browser.response.atMs <= first.agent.atMs);
  assert.deepEqual(result.pageTimeline.map(row => row.event),
    ['callback-started', 'effect-applied', 'callback-fulfilled']);
  assert.equal(result.effects.length, 1);
  assert.equal(result.displayedCounter, 1);
  assert.equal(result.outcomes[0].agentTaskAssessment, 'unknown');
});

test('a same-key retry plus read verifies exactly one effect across two interactions', () => {
  const result = get('lost-same-key-retry');
  const [first, retry, read] = result.attempts;
  assert.deepEqual(callbackStatuses(result), ['Completed', 'Completed', 'Completed']);
  assert.deepEqual(deliveryStatuses(result), ['unavailable', 'delivered', 'delivered']);
  assert.deepEqual(result.attempts.map(attempt => attempt.interactionId), ['initial', 'recovery', 'recovery']);
  assert.equal(new Set(result.attempts.map(attempt => attempt.browser.response.invocationId)).size, 3);
  assert.equal(first.input.key, retry.input.key);
  assert.equal(first.input.key, read.input.key);
  assert.deepEqual(retry.agent.response.output, { counter: 1, applied: true, deduplicated: true });
  assert.deepEqual(read.agent.response.output, { counter: 1, applied: true });
  assert.deepEqual(result.effects.map(effect => effect.callId), ['first']);
  assert.equal(result.displayedCounter, 1);
  assert.deepEqual(result.outcomes.map(row => row.agentTaskAssessment), ['unknown', 'completed with difficulties']);
});

test('all callbacks can complete while a fresh-key retry violates the once-only outcome', () => {
  const result = get('lost-fresh-key-retry');
  assert.deepEqual(callbackStatuses(result), ['Completed', 'Completed', 'Completed']);
  assert.deepEqual(deliveryStatuses(result), ['unavailable', 'delivered', 'delivered']);
  assert.deepEqual(result.attempts[2].agent.response.output, { counter: 2, applied: true });
  assert.deepEqual(result.effects.map(effect => [effect.callId, effect.key]),
    [['first', 'operation-1'], ['retry', 'operation-2']]);
  assert.equal(result.displayedCounter, 2);
  assert.deepEqual(result.outcomes.map(row => row.agentTaskAssessment), ['unknown', 'failed']);
});

test('a callback rejection is observed separately from reply loss and applies no effect', () => {
  const result = get('callback-rejects-before-effect');
  assert.deepEqual(callbackStatuses(result), ['Error', 'Completed']);
  assert.deepEqual(deliveryStatuses(result), ['delivered', 'delivered']);
  assert.deepEqual(result.attempts[1].agent.response.output, { counter: 0, applied: false });
  assert.deepEqual(result.pageTimeline.map(row => row.event),
    ['callback-started', 'callback-rejected', 'callback-started', 'callback-fulfilled']);
  assert.equal(result.effects.length, 0);
  assert.equal(result.displayedCounter, 0);
  assert.equal(result.outcomes[0].agentTaskAssessment, 'failed');
});
