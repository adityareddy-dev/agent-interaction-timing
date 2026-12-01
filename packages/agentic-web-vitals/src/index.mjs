/**
 * Agent-Originated Vitals — Browser Instrumentation & OpenTelemetry Attribution
 *
 * Empirically grounded in Google Chrome 158 (WebMCP + Event Timing + LoAF):
 * - Separates human INP from browser-agent / CDP automation clicks.
 * - Captures imperative WebMCP stalls via LoAF (`invoker === "ToolExecuteCallback"`)
 *   and `document.modelContext.ontoolactivated`.
 * - Captures declarative WebMCP form stalls via `SubmitEvent.agentInvoked` + LoAF.
 * - Emits structured OpenTelemetry Browser records aligned with
 *   semantic-conventions-client-side#35 and opentelemetry-browser#486.
 */

export const ACTOR_TYPES = Object.freeze({
  HUMAN: 'human',
  AGENT_WEBMCP_IMPERATIVE: 'agent.webmcp.imperative',
  AGENT_WEBMCP_DECLARATIVE: 'agent.webmcp.declarative',
  AGENT_AUTOMATION: 'agent.automation',
  SYNTHETIC: 'synthetic',
});

export function classifyLoafScript(script, activeToolWindow = null) {
  if (!script) return { actorType: ACTOR_TYPES.HUMAN, reason: 'no-script' };
  const invoker = String(script.invoker || '');
  const invokerType = String(script.invokerType || '');

  // Verified live on Chrome 158.0.8127.38:
  // document.modelContext.executeTool() emits LoAF script invoker === "ToolExecuteCallback"
  if (invoker === 'ToolExecuteCallback' || invoker.includes('ToolExecuteCallback')) {
    return {
      actorType: ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE,
      reason: 'loaf-tool-execute-callback',
      toolName: activeToolWindow?.toolName || null,
      invoker,
      invokerType,
    };
  }

  // Verified live on Chrome 158.0.8127.38:
  // Declarative <form toolname toolautosubmit> emits FORM#...onsubmit in LoAF
  // paired with SubmitEvent.agentInvoked === true and ontoolactivated.
  if (
    activeToolWindow &&
    activeToolWindow.mode === 'declarative' &&
    invoker.toLowerCase().includes('.onsubmit')
  ) {
    return {
      actorType: ACTOR_TYPES.AGENT_WEBMCP_DECLARATIVE,
      reason: 'declarative-submit-agent-invoked',
      toolName: activeToolWindow.toolName || null,
      invoker,
      invokerType,
    };
  }

  return { actorType: ACTOR_TYPES.HUMAN, reason: 'standard-script', invoker, invokerType };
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

export function buildOtelRecord({
  eventName,
  actorType,
  metricName,
  valueMs,
  blockingDurationMs = null,
  interactionId = 0,
  targetSelector = null,
  toolName = null,
  invoker = null,
  sourceURL = null,
  provenanceMode = 'native-browser-signal',
  extraAttributes = {},
}) {
  const isAgent = actorType !== ACTOR_TYPES.HUMAN && actorType !== ACTOR_TYPES.SYNTHETIC;
  const attributes = {
    'browser.web_vital.name': metricName,
    'browser.web_vital.value': Math.round(valueMs * 100) / 100,
    'browser.web_vital.actor.type': actorType,
    'browser.web_vital.actor.provenance': provenanceMode,
    'user_agent.synthetic.type': isAgent ? 'agent' : (actorType === ACTOR_TYPES.SYNTHETIC ? 'test' : undefined),
    'browser.web_vital.interaction_id': interactionId || undefined,
    'browser.web_vital.attribution.interaction_target': targetSelector || undefined,
    'browser.web_vital.loaf.blocking_duration': blockingDurationMs !== null ? Math.round(blockingDurationMs) : undefined,
    'browser.agent.tool.name': toolName || undefined,
    'browser.agent.script.invoker': invoker || undefined,
    'browser.agent.script.source_url': sourceURL || undefined,
    ...extraAttributes,
  };

  // Strip undefined attributes for clean OTLP export
  for (const k of Object.keys(attributes)) {
    if (attributes[k] === undefined) delete attributes[k];
  }

  return {
    name: eventName,
    timestamp: Date.now(),
    attributes,
  };
}

export class AgentVitalsInstrumentation {
  constructor(options = {}) {
    this.onRecord = options.onRecord || (() => {});
    this.durationThreshold = options.durationThreshold ?? 16;
    this.records = [];
    this.toolWindows = [];
    this.automationWindows = [];
    this.seenLoafKeys = new Set();
    this.observers = [];
    this.started = false;
    this._onSubmit = null;
    this._prevOnToolActivated = null;
    this._prevOnToolCancel = null;
  }

  emit(record) {
    this.records.push(record);
    this.onRecord(record);
    return record;
  }

  /**
   * Explicit correlation boundary for browser automation / CDP agents.
   * Explicitly labeled `correlation-marker` (not cryptographic provenance) until
   * browsers expose native PerformanceEventTiming.agentInvoked.
   */
  beginAutomationTurn(turnId = `turn-${Date.now()}`, agentLabel = 'automation') {
    const win = {
      turnId,
      agentLabel,
      startTime: typeof performance !== 'undefined' ? performance.now() : 0,
      endTime: null,
    };
    this.automationWindows.push(win);
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark(`agent:${turnId}:begin`);
    }
    return win;
  }

  endAutomationTurn(turnId) {
    const win = [...this.automationWindows].reverse().find(w => w.turnId === turnId && w.endTime === null);
    if (win) {
      win.endTime = typeof performance !== 'undefined' ? performance.now() : win.startTime;
      if (typeof performance !== 'undefined' && performance.mark) {
        performance.mark(`agent:${turnId}:end`);
      }
    }
    return win;
  }

  recordToolActivation(toolName, mode = 'imperative', startTime = null) {
    const now = startTime ?? (typeof performance !== 'undefined' ? performance.now() : 0);
    // Verified live on Chrome 158: document.modelContext.ontoolactivated fires
    // AFTER synchronous tool execution completes, so the tool's LoAF startTime
    // precedes ontoolactivated by the tool's blocking duration. Preserve an
    // existing declarative SubmitEvent.agentInvoked window for the same tool.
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

  processEventTimingEntry(entry) {
    const startTime = entry.startTime ?? 0;
    const duration = entry.duration ?? 0;
    const interactionId = entry.interactionId ?? 0;
    if (interactionId === 0) return null;

    const autoWin = overlapsWindow(startTime, duration, this.automationWindows, 50);
    const actorType = autoWin ? ACTOR_TYPES.AGENT_AUTOMATION : ACTOR_TYPES.HUMAN;
    const provenanceMode = autoWin ? 'correlation-marker' : 'native-event-timing';

    const target = entry.target
      ? `${entry.target.tagName || ''}${entry.target.id ? '#' + entry.target.id : ''}`
      : null;

    return this.emit(buildOtelRecord({
      eventName: 'browser.web_vital.interaction',
      actorType,
      metricName: 'INP',
      valueMs: duration,
      interactionId,
      targetSelector: target || null,
      provenanceMode,
      extraAttributes: {
        'browser.event.name': entry.name,
        'browser.agent.turn_id': autoWin?.turnId,
      },
    }));
  }

  processLoafEntry(entry) {
    const startTime = entry.startTime ?? 0;
    const duration = entry.duration ?? 0;
    const key = `${Math.round(startTime)}:${Math.round(duration)}`;
    if (this.seenLoafKeys.has(key)) return null;
    this.seenLoafKeys.add(key);
    const blockingDuration = entry.blockingDuration ?? 0;
    const scripts = Array.isArray(entry.scripts) ? entry.scripts : [];
    const activeTool = overlapsWindow(startTime, duration, this.toolWindows, 80);

    for (const script of scripts) {
      const cls = classifyLoafScript(script, activeTool);
      if (
        cls.actorType === ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE ||
        cls.actorType === ACTOR_TYPES.AGENT_WEBMCP_DECLARATIVE
      ) {
        return this.emit(buildOtelRecord({
          eventName: 'browser.agent.tool_frame',
          actorType: cls.actorType,
          metricName: 'AGENT_LOAF',
          valueMs: duration,
          blockingDurationMs: blockingDuration,
          toolName: cls.toolName || activeTool?.toolName || 'unknown',
          invoker: cls.invoker,
          sourceURL: script.sourceURL || null,
          provenanceMode: cls.reason,
          extraAttributes: {
            'browser.agent.script.duration': Math.round(script.duration ?? 0),
            'browser.agent.script.function': script.sourceFunctionName || undefined,
          },
        }));
      }
    }
    return null;
  }

  processInPMetric(metric) {
    const entries = metric.entries || [];
    const first = entries[0] || {};
    const startTime = first.startTime ?? 0;
    const duration = metric.value ?? first.duration ?? 0;
    const autoWin = overlapsWindow(startTime, duration, this.automationWindows, 50);
    const actorType = autoWin ? ACTOR_TYPES.AGENT_AUTOMATION : ACTOR_TYPES.HUMAN;

    return this.emit(buildOtelRecord({
      eventName: 'browser.web_vital',
      actorType,
      metricName: 'INP',
      valueMs: metric.value,
      interactionId: first.interactionId || 0,
      targetSelector: metric.attribution?.interactionTarget || null,
      provenanceMode: autoWin ? 'correlation-marker' : 'web-vitals-onINP',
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
    this.started = true;

    // 1. Native Chrome 158 WebMCP activation hook
    if (typeof document !== 'undefined' && document.modelContext) {
      const mc = document.modelContext;
      this._prevOnToolActivated = mc.ontoolactivated;
      mc.ontoolactivated = (ev) => {
        this.recordToolActivation(ev?.toolName || 'unknown', 'imperative');
        if (typeof this._prevOnToolActivated === 'function') this._prevOnToolActivated(ev);
      };
      this._prevOnToolCancel = mc.ontoolcancel;
      mc.ontoolcancel = (ev) => {
        this.emit(buildOtelRecord({
          eventName: 'browser.agent.tool_cancel',
          actorType: ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE,
          metricName: 'AGENT_TOOL_CANCEL',
          valueMs: 0,
          toolName: ev?.toolName || 'unknown',
          provenanceMode: 'native-modelcontext-event',
        }));
        if (typeof this._prevOnToolCancel === 'function') this._prevOnToolCancel(ev);
      };
    }

    // 2. Native Chrome 158 SubmitEvent.agentInvoked hook (Declarative WebMCP forms)
    if (typeof document !== 'undefined') {
      this._onSubmit = (ev) => {
        if (ev && ev.agentInvoked === true) {
          const toolName = ev.target?.getAttribute?.('toolname') || 'declarative_form';
          this.recordToolActivation(toolName, 'declarative');
        }
      };
      document.addEventListener('submit', this._onSubmit, true);
    }

    // 3. PerformanceObserver for Event Timing + Long Animation Frames
    if (typeof PerformanceObserver !== 'undefined') {
      const supported = PerformanceObserver.supportedEntryTypes || [];
      if (supported.includes('event')) {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) this.processEventTimingEntry(entry);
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

    // 4. Optional official web-vitals/attribution onINP integration
    if (typeof onINP === 'function') {
      onINP((metric) => this.processInPMetric(metric), { reportAllChanges: true });
    }

    return this;
  }

  getSummary() {
    const humanInps = this.records.filter(
      r => r.attributes['browser.web_vital.name'] === 'INP' && r.attributes['browser.web_vital.actor.type'] === ACTOR_TYPES.HUMAN
    );
    const agentInps = this.records.filter(
      r => r.attributes['browser.web_vital.name'] === 'INP' && r.attributes['browser.web_vital.actor.type'] !== ACTOR_TYPES.HUMAN
    );
    const agentLoafs = this.records.filter(
      r => r.attributes['browser.web_vital.name'] === 'AGENT_LOAF'
    );
    const maxVal = (arr) => arr.length ? Math.max(...arr.map(x => x.attributes['browser.web_vital.value'])) : 0;
    return {
      totalRecords: this.records.length,
      humanInpCount: humanInps.length,
      humanMaxInpMs: maxVal(humanInps),
      agentAutomationInpCount: agentInps.length,
      agentAutomationMaxInpMs: maxVal(agentInps),
      agentWebMcpLoafCount: agentLoafs.length,
      agentWebMcpMaxLoafMs: maxVal(agentLoafs),
    };
  }

  stop() {
    this.observers.forEach(o => { try { o.disconnect(); } catch {} });
    this.observers = [];
    if (typeof document !== 'undefined' && this._onSubmit) {
      document.removeEventListener('submit', this._onSubmit, true);
    }
    this.started = false;
  }
}
