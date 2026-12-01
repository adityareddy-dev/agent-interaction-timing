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

test('classifies native WebMCP ToolExecuteCallback as agent and gates opt-in tool fields', () => {
  const existing = {
    [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER]: 'ToolExecuteCallback',
  };

  const defaultOut = buildOtelWebVitalAttributesWithActor(existing, {
    toolName: 'apply_coupon',
    toolArgs: { secret: 'DO_NOT_RECORD' },
    loafBlockingDuration: 150.2,
  });

  assert.equal(defaultOut[ATTR_BROWSER_INTERACTION_ACTOR], 'agent');
  assert.equal(defaultOut[ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE], 'native-browser-signal');
  assert.equal(ATTR_BROWSER_AGENT_TOOL_NAME in defaultOut, false);
  assert.equal(ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION in defaultOut, false);

  const optInOut = buildOtelWebVitalAttributesWithActor(
    existing,
    {
      toolName: 'apply_coupon',
      toolArgs: { secret: 'DO_NOT_RECORD' },
      loafBlockingDuration: 150.2,
    },
    { includeToolName: true, includeAgentLoafBlockingDuration: true }
  );

  assert.equal(optInOut[ATTR_BROWSER_AGENT_TOOL_NAME], 'apply_coupon');
  assert.equal(optInOut[ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION], 150.2);
  assert.equal(JSON.stringify(optInOut).includes('DO_NOT_RECORD'), false);
});

test('classifies declarative SubmitEvent.agentInvoked as native agent signal', () => {
  const res = classifyOtelInteractionActor({
    loafInvoker: 'FORM#decl-form.onsubmit',
    submitAgentInvoked: true,
  });
  assert.deepEqual(res, {
    actor: 'agent',
    provenance: 'native-browser-signal',
  });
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
  tracker.record(buildOtelWebVitalAttributesWithActor({}, {}));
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
