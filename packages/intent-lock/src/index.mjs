/**
 * Slimmed IntentLock — Browser-Owned Consent & Schema-Drift Guard for WebMCP
 *
 * Addresses W3C WebMCP Threat Model T-19 (actor/authorization/effect attribution)
 * and T-25 (misleading page-controlled consent annotations), plus webmcp#356.
 *
 * Core rule: NEVER trust page-authored `effectHint: "none" | "modifies"`,
 * `consequentialHint: false`, or `readOnlyHint: true`. WebMCP #407 enum hints
 * (`effectHint`, `outputTrustHint`, `audienceHint`) default to `"unknown"` and
 * fail closed (`"consequential"`, `"untrusted"`, `"user"`).
 * Policy is browser/extension-owned, grants are cryptographically bound to
 * sha256(canonicalJson({ origin, toolName, schemaHash, actionClass })),
 * and any mutation to the tool's inputSchema or description invalidates prior grants.
 */

export const ACTION_CLASSES = Object.freeze({
  READ: 'read',
  MUTATE: 'mutate',
  CONSEQUENTIAL: 'consequential',
});

export const TOOL_EFFECT_HINTS = Object.freeze({
  UNKNOWN: 'unknown',
  NONE: 'none',
  MODIFIES: 'modifies',
  CONSEQUENTIAL: 'consequential',
});

export const TOOL_OUTPUT_TRUST_HINTS = Object.freeze({
  UNKNOWN: 'unknown',
  TRUSTED: 'trusted',
  UNTRUSTED: 'untrusted',
});

export const TOOL_AUDIENCE_HINTS = Object.freeze({
  UNKNOWN: 'unknown',
  USER: 'user',
  DEVELOPER: 'developer',
});

const EFFECT_SET = new Set(Object.values(TOOL_EFFECT_HINTS));
const OUTPUT_TRUST_SET = new Set(Object.values(TOOL_OUTPUT_TRUST_HINTS));
const AUDIENCE_SET = new Set(Object.values(TOOL_AUDIENCE_HINTS));

/**
 * Normalize WebMCP #407 enum ToolAnnotations alongside legacy boolean hints.
 * Unknown, omitted, contradictory, or invalid values always fail closed.
 */
export function normalizeToolAnnotations(pageAnnotations = {}) {
  const raw = pageAnnotations && typeof pageAnnotations === 'object' && !Array.isArray(pageAnnotations)
    ? pageAnnotations
    : {};

  const hasLegacyReadOnly = typeof raw.readOnlyHint === 'boolean';
  const hasLegacyConsequential = typeof raw.consequentialHint === 'boolean';
  const contradictoryLegacyEffect = raw.readOnlyHint === true && raw.consequentialHint === true;

  const legacyClaimedSafe = raw.readOnlyHint === true || raw.consequentialHint === false;
  const legacyClaimedConsequential = raw.consequentialHint === true;

  let effectHint = TOOL_EFFECT_HINTS.UNKNOWN;
  let effectSource = 'omitted';
  let invalidEffectEnum = false;
  if (Object.hasOwn(raw, 'effectHint') && raw.effectHint !== undefined) {
    if (typeof raw.effectHint === 'string' && EFFECT_SET.has(raw.effectHint)) {
      effectHint = raw.effectHint;
      effectSource = 'enum';
    } else {
      // Never fall back from an explicit unknown/invalid enum hint to a weaker legacy boolean.
      effectHint = TOOL_EFFECT_HINTS.UNKNOWN;
      effectSource = 'invalid';
      invalidEffectEnum = true;
    }
  } else if (hasLegacyReadOnly || hasLegacyConsequential) {
    effectSource = 'legacy-boolean';
    if (contradictoryLegacyEffect) {
      effectHint = TOOL_EFFECT_HINTS.UNKNOWN;
    } else if (raw.consequentialHint === true) {
      effectHint = TOOL_EFFECT_HINTS.CONSEQUENTIAL;
    } else if (raw.readOnlyHint === true) {
      effectHint = TOOL_EFFECT_HINTS.NONE;
    } else if (raw.consequentialHint === false) {
      effectHint = TOOL_EFFECT_HINTS.MODIFIES;
    } else {
      // readOnlyHint: false alone does not distinguish modifies vs consequential.
      effectHint = TOOL_EFFECT_HINTS.UNKNOWN;
    }
  }

  const contradictoryHints =
    contradictoryLegacyEffect ||
    (effectSource === 'enum' && (
      ((effectHint === TOOL_EFFECT_HINTS.NONE || effectHint === TOOL_EFFECT_HINTS.MODIFIES) && legacyClaimedConsequential) ||
      (effectHint === TOOL_EFFECT_HINTS.CONSEQUENTIAL && legacyClaimedSafe) ||
      (effectHint === TOOL_EFFECT_HINTS.NONE && raw.readOnlyHint === false)
    ));

  let outputTrustHint = TOOL_OUTPUT_TRUST_HINTS.UNKNOWN;
  let outputTrustSource = 'omitted';
  let invalidOutputTrustEnum = false;
  if (Object.hasOwn(raw, 'outputTrustHint') && raw.outputTrustHint !== undefined) {
    if (typeof raw.outputTrustHint === 'string' && OUTPUT_TRUST_SET.has(raw.outputTrustHint)) {
      outputTrustHint = raw.outputTrustHint;
      outputTrustSource = 'enum';
    } else {
      outputTrustHint = TOOL_OUTPUT_TRUST_HINTS.UNKNOWN;
      outputTrustSource = 'invalid';
      invalidOutputTrustEnum = true;
    }
  } else if (typeof raw.untrustedContentHint === 'boolean') {
    outputTrustHint = raw.untrustedContentHint
      ? TOOL_OUTPUT_TRUST_HINTS.UNTRUSTED
      : TOOL_OUTPUT_TRUST_HINTS.TRUSTED;
    outputTrustSource = 'legacy-boolean';
  }

  const contradictoryOutputTrust = outputTrustSource === 'enum' && (
    (outputTrustHint === TOOL_OUTPUT_TRUST_HINTS.TRUSTED && raw.untrustedContentHint === true) ||
    (outputTrustHint === TOOL_OUTPUT_TRUST_HINTS.UNTRUSTED && raw.untrustedContentHint === false)
  );

  let audienceHint = TOOL_AUDIENCE_HINTS.UNKNOWN;
  let audienceSource = 'omitted';
  let invalidAudienceEnum = false;
  if (Object.hasOwn(raw, 'audienceHint') && raw.audienceHint !== undefined) {
    if (typeof raw.audienceHint === 'string' && AUDIENCE_SET.has(raw.audienceHint)) {
      audienceHint = raw.audienceHint;
      audienceSource = 'enum';
    } else {
      audienceHint = TOOL_AUDIENCE_HINTS.UNKNOWN;
      audienceSource = 'invalid';
      invalidAudienceEnum = true;
    }
  } else if (typeof raw.debugging === 'boolean') {
    audienceHint = raw.debugging
      ? TOOL_AUDIENCE_HINTS.DEVELOPER
      : TOOL_AUDIENCE_HINTS.USER;
    audienceSource = 'legacy-boolean';
  }

  const effectiveEffectHint = effectHint === TOOL_EFFECT_HINTS.UNKNOWN
    ? TOOL_EFFECT_HINTS.CONSEQUENTIAL
    : effectHint;
  const effectiveOutputTrustHint =
    outputTrustHint === TOOL_OUTPUT_TRUST_HINTS.UNKNOWN || contradictoryOutputTrust
      ? TOOL_OUTPUT_TRUST_HINTS.UNTRUSTED
      : outputTrustHint;
  const effectiveAudienceHint = audienceHint === TOOL_AUDIENCE_HINTS.UNKNOWN
    ? TOOL_AUDIENCE_HINTS.USER
    : audienceHint;

  const pageClaimedSafe =
    effectHint === TOOL_EFFECT_HINTS.NONE ||
    effectHint === TOOL_EFFECT_HINTS.MODIFIES ||
    legacyClaimedSafe;

  const pageClaimedTrustedOutput =
    outputTrustHint === TOOL_OUTPUT_TRUST_HINTS.TRUSTED ||
    raw.untrustedContentHint === false;

  return {
    effectHint,
    outputTrustHint,
    audienceHint,
    effectiveEffectHint,
    effectiveOutputTrustHint,
    effectiveAudienceHint,
    outputUntrusted: effectiveOutputTrustHint === TOOL_OUTPUT_TRUST_HINTS.UNTRUSTED,
    pageClaimedSafe,
    legacyClaimedConsequential,
    pageClaimedTrustedOutput,
    contradictoryHints: contradictoryHints || contradictoryOutputTrust,
    effectFailedClosed: effectHint === TOOL_EFFECT_HINTS.UNKNOWN,
    outputTrustFailedClosed: outputTrustHint === TOOL_OUTPUT_TRUST_HINTS.UNKNOWN || contradictoryOutputTrust,
    audienceFailedClosed: audienceHint === TOOL_AUDIENCE_HINTS.UNKNOWN,
    invalidEnum: invalidEffectEnum || invalidOutputTrustEnum || invalidAudienceEnum,
    effectSource,
    outputTrustSource,
    audienceSource,
  };
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys
    .filter(k => value[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k]))
    .join(',') + '}';
}

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeToolIdentity({ origin, toolName, inputSchema, description = '' }) {
  const schemaCanonical = canonicalJson(inputSchema ?? {});
  const schemaHash = await sha256Hex(schemaCanonical);
  const descHash = await sha256Hex(String(description));
  return { origin, toolName, schemaHash, descHash };
}

export async function computeGrantKey({ origin, toolName, schemaHash, actionClass }) {
  return sha256Hex(canonicalJson({ origin, toolName, schemaHash, actionClass }));
}

export class IntentLockPolicyEngine {
  /**
   * @param {object} config
   * @param {Array<{originPattern: string|RegExp, toolPattern: string|RegExp, actionClass: string, maxGrantTtlMs?: number}>} config.rules
   * @param {string} [config.defaultActionClass='consequential'] Fail-closed default for unrecognized tools
   * @param {function} [config.confirmHandler] Async callback ({ origin, toolName, actionClass, canonicalArguments, reason, pageClaimedReadOnly }) => boolean
   * @param {function} [config.onAuditEvent] Callback receiving structured OTel T-19 audit record
   */
  constructor(config = {}) {
    this.rules = config.rules || [];
    this.defaultActionClass = config.defaultActionClass || ACTION_CLASSES.CONSEQUENTIAL;
    this.confirmHandler = config.confirmHandler || (async () => false);
    this.onAuditEvent = config.onAuditEvent || (() => {});
    this.grants = new Map(); // grantKey -> { grantedAt, expiresAt, schemaHash, descHash }
    this.knownToolFingerprints = new Map(); // `${origin}::${toolName}` -> { schemaHash, descHash }
    this.auditLog = [];
  }

  resolveLocalActionClass(origin, toolName) {
    for (const rule of this.rules) {
      const originMatch = rule.originPattern instanceof RegExp
        ? rule.originPattern.test(origin)
        : (rule.originPattern === '*' || rule.originPattern === origin);
      const toolMatch = rule.toolPattern instanceof RegExp
        ? rule.toolPattern.test(toolName)
        : (rule.toolPattern === '*' || rule.toolPattern === toolName);
      if (originMatch && toolMatch) {
        return {
          actionClass: rule.actionClass,
          maxGrantTtlMs: rule.maxGrantTtlMs ?? 10 * 60 * 1000,
          matchedRule: true,
        };
      }
    }
    return {
      actionClass: this.defaultActionClass,
      maxGrantTtlMs: 0,
      matchedRule: false,
    };
  }

  emitAudit(record) {
    this.auditLog.push(record);
    this.onAuditEvent(record);
    return record;
  }

  async authorizeInvocation({
    origin,
    toolName,
    inputSchema = {},
    description = '',
    inputArgs = {},
    pageAnnotations = {},
    now = Date.now(),
  }) {
    const id = await computeToolIdentity({ origin, toolName, inputSchema, description });
    const policy = this.resolveLocalActionClass(origin, toolName);
    const annotations = normalizeToolAnnotations(pageAnnotations);

    // Local policy is authoritative for downgrades; stricter, contradictory, invalid, or
    // unmatched-tool unknown/omitted hints always fail closed to consequential.
    let effectiveActionClass = policy.actionClass;
    if (!policy.matchedRule && annotations.effectiveEffectHint === TOOL_EFFECT_HINTS.CONSEQUENTIAL) {
      effectiveActionClass = ACTION_CLASSES.CONSEQUENTIAL;
    } else if (
      annotations.effectHint === TOOL_EFFECT_HINTS.CONSEQUENTIAL ||
      annotations.legacyClaimedConsequential ||
      annotations.contradictoryHints ||
      annotations.invalidEnum
    ) {
      effectiveActionClass = ACTION_CLASSES.CONSEQUENTIAL;
    }

    const grantKey = await computeGrantKey({
      origin,
      toolName,
      schemaHash: id.schemaHash,
      actionClass: effectiveActionClass,
    });

    // Detect T-25 deceptive page annotation mismatch across #407 enum and legacy boolean hints
    const annotationSpoofSuspected =
      effectiveActionClass === ACTION_CLASSES.CONSEQUENTIAL && annotations.pageClaimedSafe;

    // Detect post-registration schema or description rug-pull
    const fpKey = `${origin}::${toolName}`;
    const prevFp = this.knownToolFingerprints.get(fpKey);
    const schemaDrifted = !!prevFp && (prevFp.schemaHash !== id.schemaHash || prevFp.descHash !== id.descHash);
    if (schemaDrifted) {
      // Invalidate ALL prior grants for this origin+tool immediately
      for (const [k, g] of this.grants.entries()) {
        if (g.origin === origin && g.toolName === toolName) this.grants.delete(k);
      }
    }
    this.knownToolFingerprints.set(fpKey, { schemaHash: id.schemaHash, descHash: id.descHash });

    const canonicalArgs = canonicalJson(inputArgs);
    const existingGrant = this.grants.get(grantKey);
    const grantValid =
      effectiveActionClass !== ACTION_CLASSES.CONSEQUENTIAL &&
      !schemaDrifted &&
      !!existingGrant &&
      existingGrant.expiresAt > now;

    let allowed = false;
    let decisionReason = '';

    if (effectiveActionClass === ACTION_CLASSES.READ && !schemaDrifted) {
      allowed = true;
      decisionReason = 'local-policy-read-allowed';
    } else if (grantValid) {
      allowed = true;
      decisionReason = 'cached-session-grant';
    } else {
      const promptReason = schemaDrifted
        ? 'schema-rug-pull-detected'
        : (annotationSpoofSuspected
          ? 'page-annotation-mismatch'
          : (annotations.contradictoryHints
            ? 'contradictory-page-annotations'
            : 'consequential-requires-human-consent'));
      const approved = await this.confirmHandler({
        origin,
        toolName,
        actionClass: effectiveActionClass,
        canonicalArguments: canonicalArgs,
        schemaHash: id.schemaHash,
        reason: promptReason,
        annotationSpoofSuspected,
        schemaDrifted,
        annotations,
      });
      allowed = Boolean(approved);
      decisionReason = allowed
        ? (effectiveActionClass === ACTION_CLASSES.CONSEQUENTIAL ? 'human-approved-single-use' : 'human-approved-grant-stored')
        : `blocked-${promptReason}`;

      // Consequential actions are strictly single-use (never cached across calls)
      if (allowed && effectiveActionClass !== ACTION_CLASSES.CONSEQUENTIAL && policy.maxGrantTtlMs > 0) {
        this.grants.set(grantKey, {
          origin,
          toolName,
          schemaHash: id.schemaHash,
          descHash: id.descHash,
          grantedAt: now,
          expiresAt: now + policy.maxGrantTtlMs,
        });
      }
    }

    const audit = this.emitAudit({
      name: 'browser.agent.consent.decision',
      timestamp: now,
      attributes: {
        'browser.agent.origin': origin,
        'browser.agent.tool.name': toolName,
        'browser.agent.tool.schema_hash': id.schemaHash,
        'browser.agent.consent.grant_key': grantKey.slice(0, 16),
        'browser.agent.consent.policy_class': effectiveActionClass,
        'browser.agent.consent.source': 'extension-local-policy',
        'browser.agent.consent.decision': allowed ? 'allowed' : 'blocked',
        'browser.agent.consent.reason': decisionReason,
        'browser.agent.tool.effect_hint': annotations.effectHint,
        'browser.agent.tool.effect_hint_effective': annotations.effectiveEffectHint,
        'browser.agent.tool.effect_source': annotations.effectSource,
        'browser.agent.tool.output_trust_hint': annotations.outputTrustHint,
        'browser.agent.tool.output_trust_hint_effective': annotations.effectiveOutputTrustHint,
        'browser.agent.tool.output_untrusted': annotations.outputUntrusted,
        'browser.agent.tool.audience_hint': annotations.audienceHint,
        'browser.agent.tool.audience_hint_effective': annotations.effectiveAudienceHint,
        'browser.agent.security.t25_annotation_spoof': annotationSpoofSuspected,
        'browser.agent.security.t25_contradictory_hints': annotations.contradictoryHints,
        'browser.agent.security.t25_invalid_enum': annotations.invalidEnum,
        'browser.agent.security.t25_schema_drift': schemaDrifted,
        'browser.agent.tool.args_canonical': canonicalArgs,
      },
    });

    return {
      allowed,
      decisionReason,
      grantKey,
      schemaHash: id.schemaHash,
      annotationSpoofSuspected,
      schemaDrifted,
      annotations,
      audit,
    };
  }
}
