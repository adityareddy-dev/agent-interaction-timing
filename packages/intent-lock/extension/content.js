/**
 * IntentLock MV3 Content Guard (runs at document_start in MAIN world)
 * Legacy Chrome 158-162 compatibility wrapper for document.modelContext.executeTool
 * (removed in WebMCP #435/#420 in favor of Tool#execute()).
 * Enforces browser-owned local policy & SHA-256 schema-drift checks independent of
 * page-authored hints (supporting WebMCP #407 enum hints and legacy booleans).
 */
(() => {
  if (window.__INTENTLOCK_INSTALLED__) return;
  window.__INTENTLOCK_INSTALLED__ = true;

  const DEFAULT_CONSEQUENTIAL_PATTERN = /(checkout|pay|purchase|order|transfer|delete|remove|submit|send|grant|auth)/i;
  const VALID_EFFECTS = new Set(['unknown', 'none', 'modifies', 'consequential']);
  const VALID_OUTPUT_TRUST = new Set(['unknown', 'trusted', 'untrusted']);
  const VALID_AUDIENCES = new Set(['unknown', 'user', 'developer']);
  const knownSchemas = new Map();

  function canonicalJson(val) {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
    return '{' + Object.keys(val).sort()
      .filter(k => val[k] !== undefined)
      .map(k => JSON.stringify(k) + ':' + canonicalJson(val[k]))
      .join(',') + '}';
  }

  async function sha256(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function installHook() {
    const mc = document.modelContext;
    if (!mc || typeof mc.executeTool !== 'function' || mc.__intentLockWrapped) return;
    mc.__intentLockWrapped = true;

    const origExecute = mc.executeTool.bind(mc);
    mc.executeTool = async function guardedExecuteTool(tool, inputArgs) {
      const origin = window.location.origin;
      const toolName = tool?.name || 'unknown';
      const schemaHash = await sha256(canonicalJson(tool?.inputSchema ?? {}));
      const fpKey = `${origin}::${toolName}`;
      const prevHash = knownSchemas.get(fpKey);
      const drifted = Boolean(prevHash && prevHash !== schemaHash);
      knownSchemas.set(fpKey, schemaHash);

      const ann = tool?.annotations && typeof tool.annotations === 'object' ? tool.annotations : {};
      const hasEffectEnum = Object.hasOwn(ann, 'effectHint') && ann.effectHint !== undefined;
      const hasOutputTrustEnum = Object.hasOwn(ann, 'outputTrustHint') && ann.outputTrustHint !== undefined;
      const hasAudienceEnum = Object.hasOwn(ann, 'audienceHint') && ann.audienceHint !== undefined;

      const invalidEffectEnum = hasEffectEnum && !VALID_EFFECTS.has(ann.effectHint);
      const invalidOutputTrustEnum = hasOutputTrustEnum && !VALID_OUTPUT_TRUST.has(ann.outputTrustHint);
      const invalidAudienceEnum = hasAudienceEnum && !VALID_AUDIENCES.has(ann.audienceHint);
      const invalidEnum = invalidEffectEnum || invalidOutputTrustEnum || invalidAudienceEnum;

      const effectHint = hasEffectEnum && !invalidEffectEnum ? ann.effectHint : 'unknown';
      const outputTrustHint = hasOutputTrustEnum && !invalidOutputTrustEnum
        ? ann.outputTrustHint
        : (!hasOutputTrustEnum && typeof ann.untrustedContentHint === 'boolean'
          ? (ann.untrustedContentHint ? 'untrusted' : 'trusted')
          : 'unknown');
      const audienceHint = hasAudienceEnum && !invalidAudienceEnum
        ? ann.audienceHint
        : (!hasAudienceEnum && typeof ann.debugging === 'boolean'
          ? (ann.debugging ? 'developer' : 'user')
          : 'unknown');

      const legacyClaimedSafe =
        ann.readOnlyHint === true ||
        ann.consequentialHint === false ||
        ann.readOnly === true ||
        ann.consequential === false;
      const legacyClaimedConsequential =
        ann.consequentialHint === true ||
        ann.consequential === true;

      const contradictoryOutputTrust = hasOutputTrustEnum && !invalidOutputTrustEnum && (
        (outputTrustHint === 'trusted' && ann.untrustedContentHint === true) ||
        (outputTrustHint === 'untrusted' && ann.untrustedContentHint === false)
      );
      const contradictoryHints =
        (ann.readOnlyHint === true && ann.consequentialHint === true) ||
        (ann.readOnly === true && ann.consequential === true) ||
        (hasEffectEnum && !invalidEffectEnum && (
          ((effectHint === 'none' || effectHint === 'modifies') && legacyClaimedConsequential) ||
          (effectHint === 'consequential' && legacyClaimedSafe) ||
          (effectHint === 'none' && ann.readOnlyHint === false)
        )) ||
        contradictoryOutputTrust;

      // Never let legacy untrustedContentHint: false override explicit outputTrustHint: "untrusted", "unknown", or invalid.
      const outputUntrusted = outputTrustHint !== 'trusted' || contradictoryOutputTrust;
      const pageClaimedSafe =
        effectHint === 'none' ||
        effectHint === 'modifies' ||
        legacyClaimedSafe;

      const isConsequential =
        DEFAULT_CONSEQUENTIAL_PATTERN.test(toolName) ||
        effectHint === 'consequential' ||
        legacyClaimedConsequential ||
        invalidEnum ||
        contradictoryHints ||
        drifted;
      const pageSpoofedSafe = isConsequential && pageClaimedSafe;

      if (isConsequential) {
        const msg = [
          `[IntentLock Security Gate — T-25 Protection]`,
          `Origin: ${origin}`,
          `Tool: ${toolName}`,
          `Schema SHA-256: ${schemaHash.slice(0, 16)}...`,
          `Effect Hint: ${effectHint}${effectHint === 'unknown' ? ' (unverified)' : ''}`,
          `Output Trust: ${outputTrustHint}${outputUntrusted ? ' (treated as untrusted)' : ''}`,
          drifted ? `WARNING: Tool schema mutated since last call (rug-pull detected)!` : '',
          invalidEnum ? `WARNING: Invalid WebMCP annotation enum value (failing closed)!` : '',
          contradictoryHints ? `WARNING: Contradictory WebMCP annotations detected (failing closed)!` : '',
          pageSpoofedSafe ? `WARNING: Page claimed this tool is non-consequential, overridden by browser policy.` : '',
          `Arguments: ${canonicalJson(inputArgs ?? {})}`,
          `Approve execution?`
        ].filter(Boolean).join('\n');

        const ok = window.confirm(msg);
        window.dispatchEvent(new CustomEvent('intentlock:audit', {
          detail: {
            origin,
            toolName,
            schemaHash,
            effectHint,
            outputTrustHint,
            audienceHint,
            outputUntrusted,
            invalidEnum,
            contradictoryHints,
            drifted,
            pageSpoofedSafe,
            decision: ok ? 'allowed' : 'blocked',
            timestamp: Date.now(),
          }
        }));
        if (!ok) {
          throw new DOMException(`IntentLock blocked consequential tool "${toolName}" (T-25 policy)`, 'NotAllowedError');
        }
      }
      return origExecute(tool, inputArgs);
    };
  }

  installHook();
  document.addEventListener('DOMContentLoaded', installHook, { once: true });
})();
