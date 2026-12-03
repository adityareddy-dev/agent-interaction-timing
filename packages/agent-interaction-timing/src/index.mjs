/**
 * agent-interaction-timing - Browser Interaction & WebMCP Timing Reference Instrumentation
 *
 * Empirically grounded in Google Chrome 158 (WebMCP + Event Timing + LoAF):
 * - Uses a 4-value canonical actor enum (`human`, `agent`, `automation`, `unknown`)
 *   with `unknown` as the strict default. Unattributed trusted events (`isTrusted === true`)
 *   are never assumed to be human because CDP input also sets `isTrusted === true`.
 * - Attributes imperative WebMCP stalls via LoAF (`invoker === "ToolExecuteCallback"`)
 *   and `document.modelContext.ontoolactivated`.
 * - Attributes declarative WebMCP form stalls via `SubmitEvent.agentInvoked` + LoAF.
 * - Reports explicit attribution coverage (`getAttributionCoverage()`) alongside metrics.
 */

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
  // paired with SubmitEvent.agentInvoked === true and ontoolactivated.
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
    ...extraAttributes,
  };

  for (const k of Object.keys(attributes)) {
    if (attributes[k] === undefined) delete attributes[k];
  }

  return {
    name: eventName,
    timestamp: Date.now(),
    attributes,
  };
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
    // Observed on Chrome 158: document.modelContext.ontoolactivated fires
    // after synchronous tool execution returns, so the tool LoAF startTime
    // precedes ontoolactivated by the synchronous execution duration.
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
    const blockingDuration = entry.blockingDuration ?? 0;
    const scripts = Array.isArray(entry.scripts) ? entry.scripts : [];
    const activeTool = overlapsWindow(startTime, duration, this.toolWindows, 80);

    for (const script of scripts) {
      const cls = classifyLoafScript(script, activeTool);
      if (cls.actorDetail !== ACTOR_DETAILS.UNATTRIBUTED) {
        return this.emit(buildOtelRecord({
          eventName: 'browser.agent.tool_frame',
          actorType: cls.actorType,
          actorDetail: cls.actorDetail,
          metricName: 'WEBMCP_LOAF',
          valueMs: duration,
          blockingDurationMs: blockingDuration,
          toolName: cls.toolName || activeTool?.toolName || 'unknown',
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
    this.started = true;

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
          metricName: 'AGENT_TOOL_CANCEL',
          valueMs: 0,
          toolName: ev?.toolName || 'unknown',
        }));
        if (typeof this._prevOnToolCancel === 'function') this._prevOnToolCancel(ev);
      };
    }

    if (typeof document !== 'undefined') {
      this._onSubmit = (ev) => {
        if (ev && ev.agentInvoked === true) {
          const toolName = ev.target?.getAttribute?.('toolname') || 'declarative_form';
          this.recordToolActivation(toolName, 'declarative');
        }
      };
      document.addEventListener('submit', this._onSubmit, true);
    }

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

    if (typeof onINP === 'function') {
      onINP((metric) => this.processInPMetric(metric), { reportAllChanges: true });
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

  stop() {
    this.observers.forEach(o => { try { o.disconnect(); } catch {} });
    this.observers = [];
    if (typeof document !== 'undefined' && this._onSubmit) {
      document.removeEventListener('submit', this._onSubmit, true);
    }
    this.started = false;
  }
}

export const AgentVitalsInstrumentation = AgentInteractionTiming;
