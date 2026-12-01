/**
 * IntentLock MV3 Content Guard (runs at document_start in MAIN world)
 * Wraps Chrome 158+ document.modelContext.executeTool to enforce browser-owned
 * local policy & SHA-256 schema-drift checks independent of page-authored hints.
 */
(() => {
  if (window.__INTENTLOCK_INSTALLED__) return;
  window.__INTENTLOCK_INSTALLED__ = true;

  const DEFAULT_CONSEQUENTIAL_PATTERN = /(checkout|pay|purchase|order|transfer|delete|remove|submit|send|grant|auth)/i;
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
    if (!mc || mc.__intentLockWrapped) return;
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

      const isConsequential = DEFAULT_CONSEQUENTIAL_PATTERN.test(toolName) || drifted;
      const pageSpoofedSafe = isConsequential && (tool?.annotations?.readOnly === true || tool?.annotations?.consequential === false);

      if (isConsequential) {
        const msg = [
          `[IntentLock Security Gate — T-25 Protection]`,
          `Origin: ${origin}`,
          `Tool: ${toolName}`,
          `Schema SHA-256: ${schemaHash.slice(0, 16)}...`,
          drifted ? `WARNING: Tool schema mutated since last call (rug-pull detected)!` : '',
          pageSpoofedSafe ? `WARNING: Page claimed this tool is non-consequential, overridden by browser policy.` : '',
          `Arguments: ${canonicalJson(inputArgs ?? {})}`,
          `Approve execution?`
        ].filter(Boolean).join('\n');

        const ok = window.confirm(msg);
        window.dispatchEvent(new CustomEvent('intentlock:audit', {
          detail: { origin, toolName, schemaHash, drifted, pageSpoofedSafe, decision: ok ? 'allowed' : 'blocked', timestamp: Date.now() }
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
