/**
 * agent-interaction-timing - Browser Interaction & WebMCP Timing Reference Instrumentation
 *
 * Grounded in what Google Chrome 158 to 162 do (WebMCP + Event Timing + LoAF):
 * - Uses a 4-value canonical actor enum (`human`, `agent`, `automation`, `unknown`)
 *   with `unknown` as the strict default. Unattributed trusted events (`isTrusted === true`)
 *   are never assumed to be human because CDP input also sets `isTrusted === true`.
 * - Records WebMCP tool calls from `"tool-call"` performance entries: the browser's own, or the
 *   ones that `tool-call.mjs` adds. Without native entries, call `start()` before the page
 *   registers its tools.
 * - Attributes imperative WebMCP stalls via LoAF (`invoker === "ToolExecuteCallback"`) and the
 *   tool call that started inside that script.
 * - Attributes declarative WebMCP form stalls via `SubmitEvent.agentInvoked` + LoAF.
 * - Reports explicit attribution coverage (`getAttributionCoverage()`) alongside metrics.
 */

import { installToolCallTiming } from './tool-call.mjs';

export const ACTOR_TYPES = Object.freeze({
  HUMAN: 'human',
  AGENT: 'agent',
  AUTOMATION: 'automation',
  UNKNOWN: 'unknown',
});

export const ACTOR_DETAILS = Object.freeze({
  WEBMCP_IMPERATIVE: 'webmcp.imperative',
  WEBMCP_DECLARATIVE: 'webmcp.declarative',
  CDP_AUTOMATION: 'cdp.automation',
  CONTROLLED_HUMAN: 'controlled.human',
  UNATTRIBUTED: 'unattributed',
});

export function classifyLoafScript(script, activeToolWindow = null) {
  if (!script) {
    return {
      actorType: ACTOR_TYPES.UNKNOWN,
      actorDetail: ACTOR_DETAILS.UNATTRIBUTED,
      reason: 'no-script',
    };
  }
  const invoker = String(script.invoker || '');
  const invokerType = String(script.invokerType || '');

  // Page-script executeTool() produces this invoker too. The detail identifies the path.
  if (invoker === 'ToolExecuteCallback') {
    return {
      actorType: ACTOR_TYPES.UNKNOWN,
      actorDetail: ACTOR_DETAILS.WEBMCP_IMPERATIVE,
      reason: 'loaf-tool-execute-callback',
      toolName: activeToolWindow?.toolName || null,
      invoker,
      invokerType,
    };
  }

  // Observed on Chrome 158.0.8127.38:
  // Declarative <form toolname toolautosubmit> emits FORM#...onsubmit in LoAF
  // paired with SubmitEvent.agentInvoked === true.
  if (
    activeToolWindow &&
    activeToolWindow.mode === 'declarative' &&
    invoker.toLowerCase().includes('.onsubmit')
  ) {
    return {
      actorType: ACTOR_TYPES.UNKNOWN,
      actorDetail: ACTOR_DETAILS.WEBMCP_DECLARATIVE,
      reason: 'declarative-submit-agent-invoked',
      toolName: activeToolWindow.toolName || null,
      invoker,
      invokerType,
    };
  }

  return {
    actorType: ACTOR_TYPES.UNKNOWN,
    actorDetail: ACTOR_DETAILS.UNATTRIBUTED,
    reason: 'unattributed-script',
    invoker,
    invokerType,
  };
}

export function overlapsWindow(startTime, duration, windows, toleranceMs = 30) {
  const endTime = startTime + Math.max(0, duration);
  for (let i = windows.length - 1; i >= 0; i--) {
    const w = windows[i];
    const wEnd = w.endTime ?? (w.startTime + 5000);
    if (startTime <= wEnd + toleranceMs && endTime >= w.startTime - toleranceMs) {
      return w;
    }
  }
  return null;
}

/** The item that started closest to `time`, if it started between `from` and `to`. */
function closest(items, time, from, to) {
  return [...items]
    .filter(item => item.startTime >= from && item.startTime < to)
    .sort((a, b) => Math.abs(a.startTime - time) - Math.abs(b.startTime - time))[0];
}

const TOOL_STATUSES = new Set(['success', 'error', 'invalid-input', 'cancelled']);
const TOOL_CALLERS = new Set(['browser-agent', 'extension', 'page', 'unknown']);

export function buildOtelRecord({
  eventName,
  actorType = ACTOR_TYPES.UNKNOWN,
  actorDetail = ACTOR_DETAILS.UNATTRIBUTED,
  metricName,
  valueMs,
  blockingDurationMs = null,
  interactionId = 0,
  targetSelector = null,
  toolName = null,
  invoker = null,
  sourceURL = null,
  provenanceMode = 'unattributed',
  extraAttributes = {},
}) {
  const attributes = {
    ...extraAttributes,
    'browser.web_vital.name': metricName,
    'browser.web_vital.value': Math.round(valueMs * 100) / 100,
    'browser.interaction.actor': actorType,
    'browser.interaction.actor.detail': actorDetail,
    'browser.interaction.actor.provenance': provenanceMode,
    'browser.web_vital.interaction_id': interactionId || undefined,
    'browser.web_vital.attribution.interaction_target': targetSelector || undefined,
    'browser.agent.loaf.blocking_duration': blockingDurationMs !== null ? Math.round(blockingDurationMs) : undefined,
    'browser.agent.tool.name': toolName || undefined,
    'browser.agent.script.invoker': invoker || undefined,
    'browser.agent.script.source_url': sourceURL || undefined,
  };

  // Tool entries supply these two optional attributes through extraAttributes.
  if (!TOOL_STATUSES.has(attributes['browser.agent.tool.status'])) {
    delete attributes['browser.agent.tool.status'];
  }
  if (!TOOL_CALLERS.has(attributes['browser.agent.tool.caller'])) {
    delete attributes['browser.agent.tool.caller'];
  }
  for (const k of Object.keys(attributes)) {
    if (attributes[k] === undefined) delete attributes[k];
  }

  return {
    name: eventName,
    timestamp: Date.now(),
    attributes,
  };
}

// web-vitals has no unsubscribe handle. Keep its callback independent of the
// instrumentation instance so stop() can release it and start() can reuse it.
function inpSubscription() {
  const slot = { timing: null, report: metric => slot.timing?.processInPMetric(metric) };
  return slot;
}

export class AgentInteractionTiming {
  constructor(options = {}) {
    this.onRecord = options.onRecord || (() => {});
    this.durationThreshold = options.durationThreshold ?? 16;
    this.records = [];
    this.toolWindows = [];
    this.automationWindows = [];
    this.humanWindows = [];
    this.seenLoafKeys = new Set();
    this._seenEvents = new WeakSet();
    this._inpSubscriptions = new WeakMap();
    this.observers = [];
    this.started = false;
    this.toolCalls = new Set();
    this._activations = [];
    this._heldFrames = [];
    this._toolCallObserver = null;
    this._undo = [];
  }

  emit(record) {
    this.records.push(record);
    this.onRecord(record);
    return record;
  }

  /**
   * Explicit correlation boundary for browser automation / CDP turns.
   * Labeled `correlation-marker` until browsers expose native origination.
   */
  beginAutomationTurn(turnId = `turn-${Date.now()}`, agentLabel = 'cdp') {
    const win = {
      turnId,
      agentLabel,
      startTime: typeof performance !== 'undefined' ? performance.now() : 0,
      endTime: null,
    };
    this.automationWindows.push(win);
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark(`automation:${turnId}:begin`);
    }
    return win;
  }

  endAutomationTurn(turnId) {
    const win = [...this.automationWindows].reverse().find(w => w.turnId === turnId && w.endTime === null);
    if (win) {
      win.endTime = typeof performance !== 'undefined' ? performance.now() : win.startTime;
      if (typeof performance !== 'undefined' && performance.mark) {
        performance.mark(`automation:${turnId}:end`);
      }
    }
    return win;
  }

  /**
   * Explicit controlled-benchmark marker for verified human test turns.
   * Production integrations should leave unattributed clicks as `unknown`.
   */
  beginHumanTurn(turnId = `human-${Date.now()}`) {
    const win = {
      turnId,
      startTime: typeof performance !== 'undefined' ? performance.now() : 0,
      endTime: null,
    };
    this.humanWindows.push(win);
    return win;
  }

  endHumanTurn(turnId) {
    const win = [...this.humanWindows].reverse().find(w => w.turnId === turnId && w.endTime === null);
    if (win) {
      win.endTime = typeof performance !== 'undefined' ? performance.now() : win.startTime;
    }
    return win;
  }

  recordToolActivation(toolName, mode = 'imperative', startTime = null) {
    const now = startTime ?? (typeof performance !== 'undefined' ? performance.now() : 0);
    // For a host that reports activations itself and only knows roughly when a tool ran. It can hear
    // about a tool after its synchronous part returned, so an imperative window starts earlier.
    // start() uses the real interval of each imperative call instead.
    if (mode === 'imperative') {
      const recentDecl = [...this.toolWindows]
        .reverse()
        .find(w => w.toolName === toolName && w.mode === 'declarative' && Math.abs(now - w.startTime) < 1500);
      if (recentDecl) {
        recentDecl.endTime = Math.max(recentDecl.endTime, now + 500);
        return recentDecl;
      }
    }
    const win = {
      toolName,
      mode,
      startTime: mode === 'imperative' ? Math.max(0, now - 1000) : now,
      endTime: now + 3000,
    };
    this.toolWindows.push(win);
    return win;
  }

  _resolveEventTimingActor(entry, duration) {
    // Accept an explicit native signal only on the measured interaction entry.
    if (Object.values(ACTOR_TYPES).includes(entry.nativeActorSignal)) {
      return {
        actorType: entry.nativeActorSignal,
        actorDetail: entry.nativeActorSignal,
        provenanceMode: 'native-browser-signal',
      };
    }
    const startTime = entry.startTime ?? 0;
    const autoWin = overlapsWindow(startTime, duration, this.automationWindows, 50);
    if (autoWin) {
      return {
        actorType: ACTOR_TYPES.AUTOMATION,
        actorDetail: ACTOR_DETAILS.CDP_AUTOMATION,
        provenanceMode: 'correlation-marker',
        turnId: autoWin.turnId,
      };
    }
    const humanWin = overlapsWindow(startTime, duration, this.humanWindows, 50);
    if (humanWin) {
      return {
        actorType: ACTOR_TYPES.HUMAN,
        actorDetail: ACTOR_DETAILS.CONTROLLED_HUMAN,
        provenanceMode: 'controlled-harness',
        turnId: humanWin.turnId,
      };
    }
    return {
      actorType: ACTOR_TYPES.UNKNOWN,
      actorDetail: ACTOR_DETAILS.UNATTRIBUTED,
      provenanceMode: 'unattributed',
      turnId: undefined,
    };
  }

  processEventTimingEntry(entry) {
    const duration = entry.duration ?? 0;
    const interactionId = entry.interactionId ?? 0;
    if (interactionId === 0) return null;

    const resolved = this._resolveEventTimingActor(entry, duration);
    const target = entry.target
      ? `${entry.target.tagName || ''}${entry.target.id ? '#' + entry.target.id : ''}`
      : null;

    return this.emit(buildOtelRecord({
      eventName: 'browser.web_vital.interaction',
      actorType: resolved.actorType,
      actorDetail: resolved.actorDetail,
      metricName: 'INP',
      valueMs: duration,
      interactionId,
      targetSelector: target || null,
      provenanceMode: resolved.provenanceMode,
      extraAttributes: {
        'browser.event.name': entry.name,
        'browser.interaction.turn_id': resolved.turnId,
      },
    }));
  }

  processLoafEntry(entry) {
    const startTime = entry.startTime ?? 0;
    const duration = entry.duration ?? 0;
    const key = `${Math.round(startTime)}:${Math.round(duration)}`;
    if (this.seenLoafKeys.has(key)) return null;
    this.seenLoafKeys.add(key);
    return this._recordFrame(entry);
  }

  /** Returns null if no tool ran in the frame, or if the frame is held until its call is known. */
  _recordFrame(entry, { hold = true } = {}) {
    const duration = entry.duration ?? 0;
    const scripts = Array.isArray(entry.scripts) ? entry.scripts : [];
    const windowOf = mode => overlapsWindow(
      entry.startTime ?? 0, duration, this.toolWindows.filter(w => w.mode === mode), 80);

    for (const script of scripts) {
      let tool;
      if (script.invoker === 'ToolExecuteCallback') {
        tool = this._findCall(script) || windowOf('imperative');
        // The frame can arrive before the entry for a call that is still running.
        if (!tool && hold && this._toolCallObserver && script.startTime !== undefined) {
          this._heldFrames.push(entry);
          return null;
        }
      } else {
        tool = windowOf('declarative');
      }
      const cls = classifyLoafScript(script, tool);
      if (cls.actorDetail !== ACTOR_DETAILS.UNATTRIBUTED) {
        return this.emit(buildOtelRecord({
          eventName: 'browser.agent.tool_frame',
          actorType: cls.actorType,
          actorDetail: cls.actorDetail,
          metricName: 'WEBMCP_LOAF',
          valueMs: duration,
          blockingDurationMs: entry.blockingDuration ?? 0,
          toolName: cls.toolName || 'unknown',
          invoker: cls.invoker,
          sourceURL: script.sourceURL || null,
          extraAttributes: {
            'browser.agent.script.duration': Math.round(script.duration ?? 0),
            'browser.agent.script.function': script.sourceFunctionName || undefined,
          },
        }));
      }
    }
    return null;
  }

  /** Finds the call that a LoAF script belongs to. */
  _findCall({ startTime, duration }) {
    if (startTime === undefined) return null;
    const endTime = startTime + duration;
    // The call starts with the script. Rounding can put it 0.1 ms before.
    const call = closest(this.toolCalls, startTime, startTime - 0.2, endTime);
    if (call) return { toolName: call.name };
    // `toolactivated` fires right after the script.
    return closest(this._activations, endTime, startTime, endTime + 1);
  }

  _recordHeldFrames(options) {
    for (const frame of this._heldFrames.splice(0)) this._recordFrame(frame, options);
  }

  /** Handles one `"tool-call"` performance entry. */
  processToolCallEntry(entry) {
    // A buffered observer gets the same entries again after stop() and start().
    if (this.toolCalls.has(entry)) return null;
    this.toolCalls.add(entry);
    const record = this._recordCall(entry);
    this._recordHeldFrames();
    return record;
  }

  _recordCall({ name, status, caller, duration }) {
    const cancelled = status === 'cancelled';
    return this.emit(buildOtelRecord({
      eventName: cancelled ? 'browser.agent.tool_cancel' : 'browser.agent.tool_call',
      metricName: cancelled ? 'AGENT_TOOL_CANCEL' : 'AGENT_TOOL_CALL',
      valueMs: duration,
      toolName: name,
      extraAttributes: {
        'browser.agent.tool.status': status,
        'browser.agent.tool.caller': caller,
      },
    }));
  }

  /** Handles the entries that are queued but not delivered yet, and returns them. */
  _takeToolCalls() {
    const entries = this._toolCallObserver?.takeRecords() ?? [];
    for (const entry of entries) this.processToolCallEntry(entry);
    return entries;
  }

  // Chrome 158 to 162 also fire events at document.modelContext. The specification removed them on
  // December 23, 2026. They say when a declarative tool, or a tool that was registered before start(),
  // was activated or cancelled.
  _listenForLegacyEvents(context) {
    this._listen(context, 'toolactivated', ({ toolName }) => {
      this._activations.push({ toolName, startTime: performance.now() });
    });
    this._listen(context, 'toolcancel', ({ toolName }) => {
      // The entry for a cancelled call is queued just before this event.
      if (this._takeToolCalls().some(call => call.name === toolName && call.status === 'cancelled')) return;
      const now = performance.now();
      // The event doesn't say which call it is about. If two calls to a tool overlap, this is a guess.
      const activation = this._activations.findLast(a => a.toolName === toolName);
      const duration = now - (activation?.startTime ?? now);
      this._recordCall({ name: toolName, status: 'cancelled', caller: 'unknown', duration });
    });
  }

  _listen(target, type, listener) {
    target.addEventListener(type, listener, true);
    this._undo.push(() => target.removeEventListener(type, listener, true));
  }

  processInPMetric(metric) {
    const entries = metric.entries || [];
    const first = entries[0] || {};
    const duration = metric.value ?? first.duration ?? 0;
    const resolved = this._resolveEventTimingActor(first, duration);

    return this.emit(buildOtelRecord({
      eventName: 'browser.web_vital',
      actorType: resolved.actorType,
      actorDetail: resolved.actorDetail,
      metricName: 'INP',
      valueMs: metric.value,
      interactionId: first.interactionId || 0,
      targetSelector: metric.attribution?.interactionTarget || null,
      provenanceMode: resolved.provenanceMode,
      extraAttributes: {
        'browser.web_vital.rating': metric.rating,
        'browser.web_vital.attribution.input_delay': metric.attribution?.inputDelay,
        'browser.web_vital.attribution.processing_duration': metric.attribution?.processingDuration,
        'browser.web_vital.attribution.presentation_delay': metric.attribution?.presentationDelay,
      },
    }));
  }

  start({ onINP } = {}) {
    if (this.started || typeof window === 'undefined') return this;
    const toolCallTiming = installToolCallTiming(window);
    this.started = true;
    this._undo.push(() => toolCallTiming.uninstall?.());

    if (typeof document !== 'undefined') {
      this._listen(document, 'submit', (ev) => {
        if (ev && ev.agentInvoked === true) {
          const toolName = ev.target?.getAttribute?.('toolname') || 'declarative_form';
          this.recordToolActivation(toolName, 'declarative');
        }
      });
      // The page may not come back, so stop waiting for calls that are still running.
      this._listen(document, 'visibilitychange', () => {
        if (document.visibilityState === 'hidden') this._finishFrames();
      });
      if (document.modelContext) this._listenForLegacyEvents(document.modelContext);
    }

    if (typeof PerformanceObserver !== 'undefined') {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes('tool-call')) {
        this._toolCallObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) this.processToolCallEntry(entry);
        });
        this._toolCallObserver.observe({ type: 'tool-call', buffered: true });
        this.observers.push(this._toolCallObserver);
      }
      if (supported.includes('event')) {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            // A new buffered observer sees prior entries again. A pointerup and
            // click can share one interactionId, so compare entry identities.
            if (this._seenEvents.has(entry)) continue;
            this._seenEvents.add(entry);
            this.processEventTimingEntry(entry);
          }
        });
        obs.observe({ type: 'event', buffered: true, durationThreshold: this.durationThreshold });
        this.observers.push(obs);
      }
      if (supported.includes('long-animation-frame')) {
        const loafObs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) this.processLoafEntry(entry);
        });
        loafObs.observe({ type: 'long-animation-frame', buffered: true });
        this.observers.push(loafObs);
      }
    }

    if (typeof onINP === 'function') {
      const previous = this._inpSubscriptions.get(onINP);
      const slot = previous ?? inpSubscription();
      slot.timing = this;
      this._undo.push(() => { slot.timing = null; });
      if (!previous) {
        try {
          onINP(slot.report, { reportAllChanges: true });
          this._inpSubscriptions.set(onINP, slot);
        } catch (error) {
          this.stop();
          throw error;
        }
      }
    }

    return this;
  }

  getAttributionCoverage() {
    const byActor = {
      [ACTOR_TYPES.HUMAN]: 0,
      [ACTOR_TYPES.AGENT]: 0,
      [ACTOR_TYPES.AUTOMATION]: 0,
      [ACTOR_TYPES.UNKNOWN]: 0,
    };
    for (const r of this.records) {
      const a = r.attributes?.['browser.interaction.actor'] || ACTOR_TYPES.UNKNOWN;
      if (a in byActor) byActor[a]++;
      else byActor[ACTOR_TYPES.UNKNOWN]++;
    }
    const total = this.records.length;
    const unknown = byActor[ACTOR_TYPES.UNKNOWN];
    const attributed = total - unknown;
    return {
      total,
      attributed,
      unknown,
      coveragePct: total ? Math.round((attributed / total) * 1000) / 10 : 0,
      byActor,
    };
  }

  getSummary() {
    const byMetricAndActor = (metric, actor) => this.records.filter(
      r => r.attributes['browser.web_vital.name'] === metric && r.attributes['browser.interaction.actor'] === actor
    );
    const humanInps = byMetricAndActor('INP', ACTOR_TYPES.HUMAN);
    const agentInps = byMetricAndActor('INP', ACTOR_TYPES.AGENT);
    const unknownInps = byMetricAndActor('INP', ACTOR_TYPES.UNKNOWN);
    const autoInps = byMetricAndActor('INP', ACTOR_TYPES.AUTOMATION);
    const toolFrames = this.records.filter(r => r.name === 'browser.agent.tool_frame');
    const agentLoafs = toolFrames.filter(r => r.attributes['browser.interaction.actor'] === ACTOR_TYPES.AGENT);
    const maxVal = (arr) => arr.length ? Math.max(...arr.map(x => x.attributes['browser.web_vital.value'])) : 0;
    return {
      totalRecords: this.records.length,
      humanInpCount: humanInps.length,
      humanMaxInpMs: maxVal(humanInps),
      agentInpCount: agentInps.length,
      agentMaxInpMs: maxVal(agentInps),
      unknownInpCount: unknownInps.length,
      unknownMaxInpMs: maxVal(unknownInps),
      automationInpCount: autoInps.length,
      automationMaxInpMs: maxVal(autoInps),
      webMcpLoafCount: toolFrames.length,
      webMcpMaxLoafMs: maxVal(toolFrames),
      agentWebMcpLoafCount: agentLoafs.length,
      agentWebMcpMaxLoafMs: maxVal(agentLoafs),
      attributionCoverage: this.getAttributionCoverage(),
    };
  }

  _finishFrames() {
    this._takeToolCalls();
    this._recordHeldFrames({ hold: false });
  }

  stop() {
    this._finishFrames();
    this.observers.forEach(o => { try { o.disconnect(); } catch {} });
    this.observers = [];
    this._toolCallObserver = null;
    for (const step of this._undo.splice(0).reverse()) step();
    this.started = false;
  }
}

export const AgentVitalsInstrumentation = AgentInteractionTiming;
