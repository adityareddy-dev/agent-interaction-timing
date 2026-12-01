/**
 * OpenTelemetry Browser follow-up prototype for actor-attributed Web Vitals.
 *
 * Designed to compose directly on top of open-telemetry/opentelemetry-browser#486
 * (`browser.web_vital.inp.*`) without modifying existing attribute keys or
 * inferring `actor = "human"` from `isTrusted === true`.
 */

export const ATTR_WEB_VITAL_INP_INTERACTION_TARGET =
  'browser.web_vital.inp.interaction_target';
export const ATTR_WEB_VITAL_INP_INTERACTION_TYPE =
  'browser.web_vital.inp.interaction_type';
export const ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER =
  'browser.web_vital.inp.longest_script.invoker';

export const ATTR_BROWSER_INTERACTION_ACTOR = 'browser.interaction.actor';
export const ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE =
  'browser.interaction.actor.provenance';
export const ATTR_BROWSER_AGENT_TOOL_NAME = 'browser.agent.tool.name';
export const ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION =
  'browser.agent.loaf.blocking_duration';

export const CANONICAL_ACTORS = Object.freeze([
  'human',
  'agent',
  'automation',
  'unknown',
]);

/**
 * Classify interaction actor strictly from browser-established or explicit signals.
 * Strict default is `unknown` (`unattributed`). Never guesses `human` from `isTrusted`.
 */
export function classifyOtelInteractionActor(signals = {}) {
  const {
    loafInvoker = null,
    submitAgentInvoked = false,
    nativeActorSignal = null,
    automationMarker = false,
    controlledHumanHarness = false,
  } = signals;

  if (nativeActorSignal && CANONICAL_ACTORS.includes(nativeActorSignal)) {
    return {
      actor: nativeActorSignal,
      provenance: 'native-browser-signal',
    };
  }

  if (loafInvoker === 'ToolExecuteCallback' || submitAgentInvoked === true) {
    return {
      actor: 'agent',
      provenance: 'native-browser-signal',
    };
  }

  if (automationMarker === true) {
    return {
      actor: 'automation',
      provenance: 'correlation-marker',
    };
  }

  if (controlledHumanHarness === true) {
    return {
      actor: 'human',
      provenance: 'controlled-harness',
    };
  }

  return {
    actor: 'unknown',
    provenance: 'unattributed',
  };
}

/**
 * Compose actor attributes onto an existing OTel Browser #486 Web Vitals attribute map.
 * Never mutates the input map and never captures tool arguments, descriptions, or payloads.
 */
export function buildOtelWebVitalAttributesWithActor(
  existingAttributes = {},
  signals = {},
  options = {}
) {
  const {
    includeToolName = false,
    includeAgentLoafBlockingDuration = false,
  } = options;

  const loafInvoker =
    signals.loafInvoker ??
    existingAttributes[ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER] ??
    null;

  const classification = classifyOtelInteractionActor({
    ...signals,
    loafInvoker,
  });

  const out = {
    ...existingAttributes,
    [ATTR_BROWSER_INTERACTION_ACTOR]: classification.actor,
    [ATTR_BROWSER_INTERACTION_ACTOR_PROVENANCE]: classification.provenance,
  };

  if (
    includeToolName &&
    classification.actor === 'agent' &&
    typeof signals.toolName === 'string' &&
    signals.toolName.trim().length > 0
  ) {
    out[ATTR_BROWSER_AGENT_TOOL_NAME] = signals.toolName.trim();
  }

  if (
    includeAgentLoafBlockingDuration &&
    classification.actor === 'agent' &&
    typeof signals.loafBlockingDuration === 'number' &&
    Number.isFinite(signals.loafBlockingDuration) &&
    signals.loafBlockingDuration >= 0
  ) {
    out[ATTR_BROWSER_AGENT_LOAF_BLOCKING_DURATION] = signals.loafBlockingDuration;
  }

  return out;
}

/**
 * Tracks honest attribution coverage alongside OTel emissions so dashboards
 * never hide unattributed traffic behind an assumed human baseline.
 */
export function createOtelActorCoverageTracker() {
  const counts = { human: 0, agent: 0, automation: 0, unknown: 0 };

  return {
    record(attributes) {
      const actor = attributes?.[ATTR_BROWSER_INTERACTION_ACTOR];
      if (actor && Object.prototype.hasOwnProperty.call(counts, actor)) {
        counts[actor] += 1;
      } else {
        counts.unknown += 1;
      }
    },
    snapshot() {
      const total = counts.human + counts.agent + counts.automation + counts.unknown;
      const attributed = total - counts.unknown;
      const coveragePct = total === 0 ? 0 : Math.round((attributed / total) * 1000) / 10;
      return {
        total,
        attributed,
        unknown: counts.unknown,
        coveragePct,
        byActor: { ...counts },
      };
    },
  };
}
