/**
 * Slimmed IntentLock — Browser-Owned Consent & Schema-Drift Guard for WebMCP
 *
 * Addresses W3C WebMCP Threat Model T-19 (actor/authorization/effect attribution)
 * and T-25 (misleading page-controlled consent annotations), plus webmcp#356.
 *
 * Core rule: NEVER trust page-authored `consequentialHint: false` or `readOnlyHint: true`.
 * Policy is browser/extension-owned, grants are cryptographically bound to
 * sha256(canonicalJson({ origin, toolName, schemaHash, actionClass })),
 * and any mutation to the tool's inputSchema or description invalidates prior grants.
 */

export const ACTION_CLASSES = Object.freeze({
  READ: 'read',
  MUTATE: 'mutate',
  CONSEQUENTIAL: 'consequential',
});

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
    const grantKey = await computeGrantKey({
      origin,
      toolName,
      schemaHash: id.schemaHash,
      actionClass: policy.actionClass,
    });

    // Detect T-25 deceptive page annotation mismatch
    const pageClaimedSafe = pageAnnotations.readOnlyHint === true || pageAnnotations.consequentialHint === false;
    const annotationSpoofSuspected =
      policy.actionClass === ACTION_CLASSES.CONSEQUENTIAL && pageClaimedSafe;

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
      policy.actionClass !== ACTION_CLASSES.CONSEQUENTIAL &&
      !schemaDrifted &&
      !!existingGrant &&
      existingGrant.expiresAt > now;

    let allowed = false;
    let decisionReason = '';

    if (policy.actionClass === ACTION_CLASSES.READ && !schemaDrifted) {
      allowed = true;
      decisionReason = 'local-policy-read-allowed';
    } else if (grantValid) {
      allowed = true;
      decisionReason = 'cached-session-grant';
    } else {
      const promptReason = schemaDrifted
        ? 'schema-rug-pull-detected'
        : (annotationSpoofSuspected ? 'page-annotation-mismatch' : 'consequential-requires-human-consent');
      const approved = await this.confirmHandler({
        origin,
        toolName,
        actionClass: policy.actionClass,
        canonicalArguments: canonicalArgs,
        schemaHash: id.schemaHash,
        reason: promptReason,
        annotationSpoofSuspected,
        schemaDrifted,
      });
      allowed = Boolean(approved);
      decisionReason = allowed
        ? (policy.actionClass === ACTION_CLASSES.CONSEQUENTIAL ? 'human-approved-single-use' : 'human-approved-grant-stored')
        : `blocked-${promptReason}`;

      // Consequential actions are strictly single-use (never cached across calls)
      if (allowed && policy.actionClass !== ACTION_CLASSES.CONSEQUENTIAL && policy.maxGrantTtlMs > 0) {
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
        'browser.agent.consent.policy_class': policy.actionClass,
        'browser.agent.consent.source': 'extension-local-policy',
        'browser.agent.consent.decision': allowed ? 'allowed' : 'blocked',
        'browser.agent.consent.reason': decisionReason,
        'browser.agent.security.t25_annotation_spoof': annotationSpoofSuspected,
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
      audit,
    };
  }
}
