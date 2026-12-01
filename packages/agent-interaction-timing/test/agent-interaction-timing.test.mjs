import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTOR_TYPES,
  ACTOR_DETAILS,
  AgentInteractionTiming,
  classifyLoafScript,
} from '../src/index.mjs';

test('defaults unattributed LoAF scripts to unknown instead of assuming human', () => {
  const res = classifyLoafScript({ invoker: 'BUTTON#buy.onclick', invokerType: 'event-listener', duration: 90 });
  assert.equal(res.actorType, ACTOR_TYPES.UNKNOWN);
  assert.equal(res.actorDetail, ACTOR_DETAILS.UNATTRIBUTED);
});

test('classifies Chrome 158 imperative WebMCP ToolExecuteCallback in LoAF as agent', () => {
  const res = classifyLoafScript(
    { invoker: 'ToolExecuteCallback', invokerType: 'user-callback', duration: 220 },
    { toolName: 'apply_promo', mode: 'imperative', startTime: 2200 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.AGENT);
  assert.equal(res.actorDetail, ACTOR_DETAILS.WEBMCP_IMPERATIVE);
  assert.equal(res.toolName, 'apply_promo');
  assert.equal(res.reason, 'loaf-tool-execute-callback');
});

test('classifies Chrome 158 declarative WebMCP form onsubmit in LoAF as agent', () => {
  const res = classifyLoafScript(
    { invoker: 'FORM#promo-form.onsubmit', invokerType: 'event-listener', duration: 195 },
    { toolName: 'apply_promo_form', mode: 'declarative', startTime: 580 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.AGENT);
  assert.equal(res.actorDetail, ACTOR_DETAILS.WEBMCP_DECLARATIVE);
  assert.equal(res.toolName, 'apply_promo_form');
});

test('defaults unattributed EventTiming clicks to unknown and reports honest attribution coverage', () => {
  const emitted = [];
  const inst = new AgentInteractionTiming({ onRecord: (r) => emitted.push(r) });

  // Unattributed trusted click at t=1000 -> MUST stay `unknown` (never assume human)
  const unattrRec = inst.processEventTimingEntry({
    name: 'click', startTime: 1000, duration: 64, interactionId: 101,
    target: { tagName: 'BUTTON', id: 'buy-now' },
  });
  assert.equal(unattrRec.attributes['browser.interaction.actor'], ACTOR_TYPES.UNKNOWN);
  assert.equal(unattrRec.attributes['browser.interaction.actor.provenance'], 'unattributed');

  // Explicit controlled human turn at t=1500
  inst.humanWindows.push({ turnId: 'ctrl-h1', startTime: 1490, endTime: 1600 });
  const humanRec = inst.processEventTimingEntry({
    name: 'click', startTime: 1510, duration: 56, interactionId: 102,
    target: { tagName: 'BUTTON', id: 'buy-now' },
  });
  assert.equal(humanRec.attributes['browser.interaction.actor'], ACTOR_TYPES.HUMAN);
  assert.equal(humanRec.attributes['browser.interaction.actor.provenance'], 'controlled-harness');

  // Synthetic untrusted event (interactionId === 0) ignored cleanly
  const synth = inst.processEventTimingEntry({
    name: 'click', startTime: 1700, duration: 160, interactionId: 0,
  });
  assert.equal(synth, null);

  // Correlated automation click at t=2000
  inst.automationWindows.push({ turnId: 'cdp-1', startTime: 1990, endTime: 2200 });
  const autoRec = inst.processEventTimingEntry({
    name: 'click', startTime: 2010, duration: 168, interactionId: 202,
    target: { tagName: 'BUTTON', id: 'slow-btn' },
  });
  assert.equal(autoRec.attributes['browser.interaction.actor'], ACTOR_TYPES.AUTOMATION);
  assert.equal(autoRec.attributes['browser.interaction.actor.provenance'], 'correlation-marker');

  // Imperative WebMCP LoAF stall at t=3000
  inst.recordToolActivation('apply_promo', 'imperative', 2995);
  const loafRec = inst.processLoafEntry({
    startTime: 3000, duration: 221, blockingDuration: 171,
    scripts: [{ invoker: 'ToolExecuteCallback', invokerType: 'user-callback', sourceFunctionName: 'execute', duration: 220 }],
  });
  assert.equal(loafRec.attributes['browser.interaction.actor'], ACTOR_TYPES.AGENT);
  assert.equal(loafRec.attributes['browser.agent.tool.name'], 'apply_promo');
  assert.equal(loafRec.attributes['browser.agent.loaf.blocking_duration'], 171);

  const summary = inst.getSummary();
  assert.equal(summary.unknownMaxInpMs, 64);
  assert.equal(summary.humanMaxInpMs, 56);
  assert.equal(summary.automationMaxInpMs, 168);
  assert.equal(summary.agentWebMcpMaxLoafMs, 221);
  assert.equal(summary.attributionCoverage.total, 4);
  assert.equal(summary.attributionCoverage.attributed, 3);
  assert.equal(summary.attributionCoverage.unknown, 1);
  assert.equal(summary.attributionCoverage.coveragePct, 75);
});
