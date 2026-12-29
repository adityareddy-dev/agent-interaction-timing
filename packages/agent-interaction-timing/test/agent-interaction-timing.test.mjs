import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTOR_TYPES,
  ACTOR_DETAILS,
  AgentInteractionTiming,
  buildOtelRecord,
  classifyLoafScript,
} from '../src/index.mjs';
import { attachFaroAdapter } from '../src/faro-adapter.mjs';

test('extra attributes cannot replace or delete the measured value or its attribution', () => {
  const options = {
    eventName: 'app', metricName: 'INP', valueMs: 10.126, actorType: 'human',
    actorDetail: 'controlled.human', provenanceMode: 'controlled-harness', toolName: 'checkout',
  };
  const expected = {
    'browser.web_vital.name': 'INP',
    'browser.web_vital.value': 10.13,
    'browser.interaction.actor': 'human',
    'browser.interaction.actor.detail': 'controlled.human',
    'browser.interaction.actor.provenance': 'controlled-harness',
    'browser.agent.tool.name': 'checkout',
    'app.cart.items': 2,
  };
  const conflicts = {
    'browser.web_vital.name': 'other',
    'browser.web_vital.value': 'unknown',
    'browser.interaction.actor': 'bot',
    'browser.interaction.actor.detail': 'other',
    'browser.interaction.actor.provenance': 'other',
    'browser.agent.tool.name': 'other',
    'browser.agent.tool.status': 'sold',
    'browser.agent.tool.caller': 'bot',
  };
  const unset = Object.fromEntries(Object.keys(conflicts).map(key => [key, undefined]));
  const replacements = { 'browser.web_vital.value': 0, 'browser.interaction.actor': 'automation' };
  for (const overrides of [conflicts, unset, replacements]) {
    const extraAttributes = { ...overrides, 'app.cart.items': 2, 'app.optional': undefined };
    assert.deepEqual(buildOtelRecord({ ...options, extraAttributes }).attributes, expected);
  }
});

test('extra attributes can supply a valid tool status and caller', () => {
  const { attributes } = buildOtelRecord({
    eventName: 'app', metricName: 'duration', valueMs: 10,
    extraAttributes: { 'browser.agent.tool.status': 'invalid-input', 'browser.agent.tool.caller': 'page' },
  });
  assert.equal(attributes['browser.agent.tool.status'], 'invalid-input');
  assert.equal(attributes['browser.agent.tool.caller'], 'page');
});

test('defaults unattributed LoAF scripts to unknown instead of assuming human', () => {
  const res = classifyLoafScript({ invoker: 'BUTTON#buy.onclick', invokerType: 'event-listener', duration: 90 });
  assert.equal(res.actorType, ACTOR_TYPES.UNKNOWN);
  assert.equal(res.actorDetail, ACTOR_DETAILS.UNATTRIBUTED);
});

test('recognizes the imperative WebMCP execution path with an unknown caller', () => {
  const res = classifyLoafScript(
    { invoker: 'ToolExecuteCallback', invokerType: 'user-callback', duration: 220 },
    { toolName: 'apply_promo', mode: 'imperative', startTime: 2200 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.UNKNOWN);
  assert.equal(res.actorDetail, ACTOR_DETAILS.WEBMCP_IMPERATIVE);
  assert.equal(res.toolName, 'apply_promo');
  assert.equal(res.reason, 'loaf-tool-execute-callback');
});

test('recognizes the declarative WebMCP execution path with an unknown caller', () => {
  const res = classifyLoafScript(
    { invoker: 'FORM#promo-form.onsubmit', invokerType: 'event-listener', duration: 195 },
    { toolName: 'apply_promo_form', mode: 'declarative', startTime: 580 }
  );
  assert.equal(res.actorType, ACTOR_TYPES.UNKNOWN);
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
  assert.equal(loafRec.attributes['browser.interaction.actor'], ACTOR_TYPES.UNKNOWN);
  assert.equal(loafRec.attributes['browser.agent.tool.name'], 'apply_promo');
  assert.equal(loafRec.attributes['browser.agent.loaf.blocking_duration'], 171);

  const summary = inst.getSummary();
  assert.equal(summary.unknownMaxInpMs, 64);
  assert.equal(summary.humanMaxInpMs, 56);
  assert.equal(summary.automationMaxInpMs, 168);
  assert.equal(summary.webMcpMaxLoafMs, 221);
  assert.equal(summary.attributionCoverage.total, 4);
  assert.equal(summary.attributionCoverage.attributed, 2);
  assert.equal(summary.attributionCoverage.unknown, 2);
  assert.equal(summary.attributionCoverage.coveragePct, 50);
});

test('concurrent WebMCP frames stay separate from click actors in INP, coverage and Faro', () => {
  const inst = new AgentInteractionTiming();
  const measurements = [];
  attachFaroAdapter(inst, {
    pushMeasurement: ({ values }) => measurements.push(values),
    pushEvent: () => {},
  });

  const script = { invoker: 'ToolExecuteCallback', invokerType: 'user-callback' };
  const click = { name: 'click', interactionId: 1, startTime: 1000, duration: 248 };
  const metric = {
    value: 248, entries: [click],
    attribution: { longestScript: { entry: script }, inputDelay: 224.7 },
  };
  const assertCaller = (record, actor, provenance) => {
    assert.equal(record.attributes['browser.interaction.actor'], actor);
    assert.equal(record.attributes['browser.interaction.actor.provenance'], provenance);
  };

  assertCaller(inst.processInPMetric(metric), 'unknown', 'unattributed');
  inst.humanWindows.push({ turnId: 'human', startTime: 980, endTime: 1260 });
  assertCaller(inst.processInPMetric(metric), 'human', 'controlled-harness');
  const frame = inst.processLoafEntry({ startTime: 965, duration: 260, scripts: [script] });
  assertCaller(frame, 'unknown', 'unattributed');
  assert.equal(frame.attributes['browser.interaction.actor.detail'], 'webmcp.imperative');

  inst.automationWindows.push({ turnId: 'cdp', startTime: 980, endTime: 1260 });
  assertCaller(inst.processInPMetric(metric), 'automation', 'correlation-marker');
  inst.recordToolActivation('apply_promo_form', 'declarative', 2000);
  const form = inst.processLoafEntry({
    startTime: 2000, duration: 195, scripts: [{ invoker: 'FORM#promo.onsubmit' }],
  });
  assertCaller(form, 'unknown', 'unattributed');
  assert.equal(form.attributes['browser.interaction.actor.detail'], 'webmcp.declarative');
  const summary = inst.getSummary();
  assert.equal(summary.webMcpLoafCount, 2);
  assert.equal(summary.webMcpMaxLoafMs, 260);
  assert.equal(summary.agentWebMcpLoafCount, 0);
  assert.equal(summary.unknownInpCount, 1);
  assert.deepEqual(summary.attributionCoverage.byActor, { human: 1, agent: 0, automation: 1, unknown: 3 });
  assert.deepEqual(measurements, [
    { unknown_inp_ms: 248 }, { human_inp_ms: 248 }, { webmcp_loaf_ms: 260 },
    { automation_inp_ms: 248 }, { webmcp_loaf_ms: 195 },
  ]);
});

test('an explicit native signal on the click entry applies to its Event Timing and INP records', () => {
  const inst = new AgentInteractionTiming();
  inst.automationWindows.push({ turnId: 'cdp', startTime: 980, endTime: 1260 });
  const click = { name: 'click', interactionId: 1, startTime: 1000, duration: 248, nativeActorSignal: 'agent' };
  const metric = { value: 248, entries: [click] };
  for (const record of [inst.processEventTimingEntry(click), inst.processInPMetric(metric)]) {
    assert.equal(record.attributes['browser.interaction.actor'], 'agent');
    assert.equal(record.attributes['browser.interaction.actor.provenance'], 'native-browser-signal');
  }
});

test('a buffered interaction is counted once across restarts, even with multiple entries per ID', t => {
  const click = { name: 'click', interactionId: 7, startTime: 1000, duration: 56 };
  const entries = [{ ...click, name: 'pointerup' }, click];
  class Observer {
    static supportedEntryTypes = ['event'];
    constructor(callback) { this.callback = callback; }
    observe({ buffered }) {
      if (buffered) this.callback({ getEntries: () => entries });
    }
    disconnect() {}
  }
  const prior = globalThis.PerformanceObserver;
  globalThis.window = {};
  globalThis.PerformanceObserver = Observer;
  const timing = new AgentInteractionTiming();
  t.after(() => {
    timing.stop();
    delete globalThis.window;
    globalThis.PerformanceObserver = prior;
  });
  timing.start();
  timing.stop();
  entries.push({ ...click, interactionId: 8 });
  timing.start();
  assert.deepEqual(timing.records.map(r => r.attributes['browser.event.name']), ['pointerup', 'click', 'click']);
});

test('stop silences INP reports and a restart reuses only the requested subscription', t => {
  globalThis.window = {};
  const timing = new AgentInteractionTiming();
  t.after(() => { timing.stop(); delete globalThis.window; });
  const reports = [];
  const onINP = (report, options) => {
    assert.equal(options.reportAllChanges, true);
    reports.push(report);
  };
  const send = value => reports.forEach(report => report({ value, entries: [] }));
  timing.start({ onINP });
  send(10);
  timing.stop();
  send(20);
  timing.start();
  send(30);
  timing.stop();
  timing.start({ onINP });
  send(40);
  assert.equal(reports.length, 1);
  timing.stop();
  timing.start({ onINP: (report, options) => onINP(report, options) });
  send(50);
  assert.deepEqual(timing.records.map(r => r.attributes['browser.web_vital.value']), [10, 40, 50]);
});

test('a failed INP subscription releases the observers and can be retried', t => {
  globalThis.window = {};
  const timing = new AgentInteractionTiming();
  t.after(() => { timing.stop(); delete globalThis.window; });
  const reports = [];
  const onINP = report => {
    reports.push(report);
    if (reports.length === 1) throw new Error('registration failed');
  };
  assert.throws(() => timing.start({ onINP }), /registration failed/);
  assert.equal(timing.started, false);
  timing.start({ onINP });
  reports.forEach(report => report({ value: 48 }));
  assert.equal(timing.getSummary().unknownInpCount, 1);
});
