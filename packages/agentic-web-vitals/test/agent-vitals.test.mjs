import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTOR_TYPES,
  AgentVitalsInstrumentation,
  classifyLoafScript,
} from '../src/index.mjs';

test('classifies Chrome 158 imperative WebMCP ToolExecuteCallback in LoAF', () => {
  const res = classifyLoafScript(
    { invoker: 'ToolExecuteCallback', invokerType: 'user-callback', duration: 220 },
    { toolName: 'apply_promo', mode: 'imperative', startTime: 2200 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE);
  assert.equal(res.toolName, 'apply_promo');
  assert.equal(res.reason, 'loaf-tool-execute-callback');
});

test('classifies Chrome 158 declarative WebMCP form onsubmit in LoAF', () => {
  const res = classifyLoafScript(
    { invoker: 'FORM#promo-form.onsubmit', invokerType: 'event-listener', duration: 195 },
    { toolName: 'apply_promo_form', mode: 'declarative', startTime: 580 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.AGENT_WEBMCP_DECLARATIVE);
  assert.equal(res.toolName, 'apply_promo_form');
});

test('separates human EventTiming interaction from correlated CDP/automation click', () => {
  const emitted = [];
  const inst = new AgentVitalsInstrumentation({ onRecord: (r) => emitted.push(r) });

  // Human click at t=1000
  const humanRec = inst.processEventTimingEntry({
    name: 'click', startTime: 1000, duration: 64, interactionId: 101,
    target: { tagName: 'BUTTON', id: 'buy-now' },
  });
  assert.equal(humanRec.attributes['browser.web_vital.actor.type'], ACTOR_TYPES.HUMAN);
  assert.equal(humanRec.attributes['user_agent.synthetic.type'], undefined);

  // Synthetic untrusted event (interactionId === 0) ignored cleanly
  const synth = inst.processEventTimingEntry({
    name: 'click', startTime: 1200, duration: 160, interactionId: 0,
  });
  assert.equal(synth, null);

  // Correlated automation click at t=2000
  inst.automationWindows.push({ turnId: 'cdp-1', startTime: 1990, endTime: 2200 });
  const agentRec = inst.processEventTimingEntry({
    name: 'click', startTime: 2010, duration: 168, interactionId: 202,
    target: { tagName: 'BUTTON', id: 'slow-btn' },
  });
  assert.equal(agentRec.attributes['browser.web_vital.actor.type'], ACTOR_TYPES.AGENT_AUTOMATION);
  assert.equal(agentRec.attributes['user_agent.synthetic.type'], 'agent');
  assert.equal(agentRec.attributes['browser.web_vital.actor.provenance'], 'correlation-marker');

  // Imperative WebMCP LoAF stall at t=3000
  inst.recordToolActivation('apply_promo', 'imperative', 2995);
  const loafRec = inst.processLoafEntry({
    startTime: 3000, duration: 221, blockingDuration: 171,
    scripts: [{ invoker: 'ToolExecuteCallback', invokerType: 'user-callback', sourceFunctionName: 'execute', duration: 220 }],
  });
  assert.equal(loafRec.attributes['browser.web_vital.actor.type'], ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE);
  assert.equal(loafRec.attributes['browser.agent.tool.name'], 'apply_promo');
  assert.equal(loafRec.attributes['browser.web_vital.loaf.blocking_duration'], 171);

  const summary = inst.getSummary();
  assert.equal(summary.humanMaxInpMs, 64);
  assert.equal(summary.agentAutomationMaxInpMs, 168);
  assert.equal(summary.agentWebMcpMaxLoafMs, 221);
});
