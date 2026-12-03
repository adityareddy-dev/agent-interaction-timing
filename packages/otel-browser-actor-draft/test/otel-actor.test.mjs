import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION,
  ATTR_BROWSER_AGENT_TOOL_NAME,
  ATTR_BROWSER_INTERACTION_ACTOR,
  ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE,
  ATTR_WEB_VITAL_INP_INTERACTION_TARGET,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER,
  buildOtelWebVitalAttributesWithActor,
  classifyOtelInteractionActor,
  createOtelActorCoverageTracker,
} from '../src/index.mjs';

test('defaults unattributed trusted INP clicks to unknown and preserves #486 attributes', () => {
  const existing = {
    'browser.web_vital.name': 'INP',
    'browser.web_vital.value': 208,
    [ATTR_WEB_VITAL_INP_INTERACTION_TARGET]: '#checkout-btn',
    [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER]: 'BUTTON#checkout-btn.onclick',
  };

  const out = buildOtelWebVitalAttributesWithActor(existing, { isTrusted: true });

  assert.equal(out[ATTR_WEB_VITAL_INP_INTERACTION_TARGET], '#checkout-btn');
  assert.equal(out[ATTR_BROWSER_INTERACTION_ACTOR], 'unknown');
  assert.equal(out[ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE], 'unattributed');
  assert.equal(ATTR_BROWSER_AGENT_TOOL_NAME in out, false);
  // Original object must not be mutated
  assert.equal(ATTR_BROWSER_INTERACTION_ACTOR in existing, false);
});

const delayedClick = {
  'browser.web_vital.name': 'INP',
  'browser.web_vital.value': 248,
  [ATTR_WEB_VITAL_INP_INTERACTION_TARGET]: '#fast-btn',
  [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER]: 'ToolExecuteCallback',
};
const toolSignals = {
  toolName: 'apply_coupon',
  loafBlockingDuration: 150.2,
  toolArgs: { secret: 'DO_NOT_RECORD' },
};
const optIn = { includeToolName: true, includeAgentLoafBlockingDuration: true };

for (const [actor, provenance, marker] of [
  ['unknown', 'unattributed', {}],
  ['automation', 'correlation-marker', { automationMarker: true }],
  ['human', 'controlled-harness', { controlledHumanHarness: true }],
]) {
  test(`a click delayed by ToolExecuteCallback stays ${actor} (${provenance})`, () => {
    const out = buildOtelWebVitalAttributesWithActor(delayedClick, { ...toolSignals, ...marker }, optIn);
    assert.deepEqual(out, {
      ...delayedClick,
      [ATTR_BROWSER_INTERACTION_ACTOR]: actor,
      [ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE]: provenance,
    });
    assert.deepEqual(classifyOtelInteractionActor({ loafInvoker: 'ToolExecuteCallback', ...marker }), {
      actor, provenance,
    });
  });
}

test('SubmitEvent.agentInvoked supplies no caller for an INP record', () => {
  const out = buildOtelWebVitalAttributesWithActor(
    { 'browser.web_vital.name': 'INP' },
    { submitAgentInvoked: true }
  );
  assert.equal(out[ATTR_BROWSER_INTERACTION_ACTOR], 'unknown');
  assert.equal(out[ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE], 'unattributed');
});

test('an interaction-bound native agent signal gates each opt-in field and excludes toolArgs', () => {
  const signals = {
    ...toolSignals, nativeActorSignal: 'agent', automationMarker: true, controlledHumanHarness: true,
  };
  const base = {
    ...delayedClick,
    [ATTR_BROWSER_INTERACTION_ACTOR]: 'agent',
    [ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE]: 'native-browser-signal',
  };
  for (const [options, fields] of [
    [{}, {}],
    [{ includeToolName: true }, { [ATTR_BROWSER_AGENT_TOOL_NAME]: 'apply_coupon' }],
    [{ includeAgentLoafBlockingDuration: true }, { [ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION]: 150.2 }],
    [optIn, { [ATTR_BROWSER_AGENT_TOOL_NAME]: 'apply_coupon', [ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION]: 150.2 }],
  ]) {
    assert.deepEqual(buildOtelWebVitalAttributesWithActor(delayedClick, signals, options), {
      ...base, ...fields,
    });
  }
  const previous = buildOtelWebVitalAttributesWithActor(delayedClick, signals, optIn);
  assert.deepEqual(buildOtelWebVitalAttributesWithActor(previous, signals), base);
  const reused = { ...previous, toolArgs: toolSignals.toolArgs };
  assert.deepEqual(buildOtelWebVitalAttributesWithActor(reused, {}, optIn), {
    ...delayedClick,
    [ATTR_BROWSER_INTERACTION_ACTOR]: 'unknown',
    [ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE]: 'unattributed',
  });
});

test('only canonical native actor values take precedence over explicit markers', () => {
  for (const actor of ['human', 'agent', 'automation', 'unknown']) {
    assert.deepEqual(classifyOtelInteractionActor({ nativeActorSignal: actor, automationMarker: true }), {
      actor, provenance: 'native-browser-signal',
    });
  }
  assert.deepEqual(classifyOtelInteractionActor({
    nativeActorSignal: 'ToolExecuteCallback', automationMarker: true, controlledHumanHarness: true,
  }), { actor: 'automation', provenance: 'correlation-marker' });
});

test('keeps post-await TimerHandler:setTimeout continuation as unknown without causal token', () => {
  const res = classifyOtelInteractionActor({
    loafInvoker: 'TimerHandler:setTimeout',
    submitAgentInvoked: false,
  });
  assert.deepEqual(res, {
    actor: 'unknown',
    provenance: 'unattributed',
  });
});

test('supports explicit automation marker and reports honest attribution coverage', () => {
  const tracker = createOtelActorCoverageTracker();
  tracker.record(buildOtelWebVitalAttributesWithActor({}, { nativeActorSignal: 'agent' }));
  tracker.record(buildOtelWebVitalAttributesWithActor({}, { automationMarker: true }));
  tracker.record(buildOtelWebVitalAttributesWithActor({}, { loafInvoker: 'ToolExecuteCallback' }));
  tracker.record(buildOtelWebVitalAttributesWithActor({}, { controlledHumanHarness: true }));

  const snap = tracker.snapshot();
  assert.equal(snap.total, 4);
  assert.equal(snap.attributed, 3);
  assert.equal(snap.unknown, 1);
  assert.equal(snap.coveragePct, 75);
  assert.deepEqual(snap.byActor, { human: 1, agent: 1, automation: 1, unknown: 1 });
});
