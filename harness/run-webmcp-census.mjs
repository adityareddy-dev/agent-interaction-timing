/**
 * Read-Only Multi-Site Live Public WebMCP Census (`npm run repro:census`)
 *
 * Probes public live WebMCP sites (production sites, developer tools, and
 * official reference demos) on real Chrome 158 (`WebMCP` CDP domain enabled).
 * Strictly read-only: records DOM declarative form attributes, JS surface
 * references (`navigator.modelContext`, `document.modelContext`,
 * `window.toolManager`, `registerTool`/`provideContext`, `ontoolactivated`),
 * CDP `WebMCP.toolsAdded` registration wave timelines, and for explicitly
 * allowlisted read-only zero-mutation tools, measures `WebMCP.invokeTool`
 * wall time vs `ontoolactivated`, Event Timing, and LoAF.
 *
 * Writes:
 *   harness/results/webmcp_live_census.json
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}. Set CHROME_BIN to override.`);
}

const TARGETS = [
  {
    id: 'craftquantities_webmcp',
    url: 'https://craftquantities.com/developers/webmcp/',
    category: 'production',
    safeReadOnlyTool: { name: 'get_my_project_summary', input: {} },
  },
  {
    id: 'craftquantities_concrete',
    url: 'https://craftquantities.com/calculators/materials-quantities/concrete-calculator/',
    category: 'production',
    safeReadOnlyTool: { name: 'get_calculator_method', input: {} },
  },
  {
    id: 'webperf_snippets',
    url: 'https://webperf-snippets.net/',
    category: 'production',
    safeReadOnlyTool: { name: 'list_snippets', input: {} },
  },
  {
    id: 'gcl_react_flightsearch',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/react-flightsearch/',
    category: 'official_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'gcl_french_bistro',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/french-bistro/',
    category: 'official_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'gcl_pizza_maker',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/pizza-maker/',
    category: 'official_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'gcl_hotel_chain',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/hotel-chain/',
    category: 'official_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'gcl_ticket_booking',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/ticket-booking/',
    category: 'official_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'flight_demo_declarative',
    url: 'https://webmcp-flight-demo.netlify.app/declarative.html',
    category: 'community_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'flight_demo_imperative',
    url: 'https://webmcp-flight-demo.netlify.app/',
    category: 'community_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'h3manth_webmcp',
    url: 'https://h3manth.com/ai/webmcp/',
    category: 'community_demo',
    safeReadOnlyTool: null,
  },
  {
    id: 'openforagents_demo',
    url: 'https://demo.openforagents.com/',
    category: 'community_demo',
    safeReadOnlyTool: null,
  },
];

const OBSERVER_INIT = `
(() => {
  if (window.__CENSUS_OBS__) return;
  const s = {
    domContentLoadedMs: null,
    loadMs: null,
    events: [],
    loafs: [],
    activations: [],
  };
  document.addEventListener('DOMContentLoaded', () => { s.domContentLoadedMs = Math.round(performance.now() * 100) / 100; }, { once: true });
  window.addEventListener('load', () => { s.loadMs = Math.round(performance.now() * 100) / 100; }, { once: true });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        s.events.push({ name: e.name, startTime: Math.round(e.startTime * 100) / 100, duration: Math.round(e.duration * 100) / 100, interactionId: e.interactionId });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const l of list.getEntries()) {
        s.loafs.push({
          startTime: Math.round(l.startTime * 100) / 100,
          duration: Math.round(l.duration * 100) / 100,
          blockingDuration: Math.round(l.blockingDuration * 100) / 100,
          scripts: (l.scripts || []).map((x) => ({ invoker: x.invoker, invokerType: x.invokerType, sourceFunctionName: x.sourceFunctionName, duration: Math.round(x.duration * 100) / 100 })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  const hook = () => {
    const mc = document.modelContext || navigator.modelContext;
    if (!mc || mc.__censusHooked) return;
    mc.__censusHooked = true;
    const rec = (ev) => s.activations.push({ toolName: ev?.toolName || null, now: Math.round(performance.now() * 100) / 100 });
    if (typeof mc.addEventListener === 'function') mc.addEventListener('toolactivated', rec);
    else mc.ontoolactivated = rec;
  };
  hook();
  document.addEventListener('DOMContentLoaded', hook, { once: true });
  window.__CENSUS_OBS__ = s;
})();
`;

async function probeTarget(target) {
  const cdpPort = 9960 + Math.floor(Math.random() * 150);
  const tmpProfile = `/tmp/chrome158-census-${target.id}-${Date.now()}`;
  fs.rmSync(tmpProfile, { recursive: true, force: true });

  const proc = spawn(CHROME, [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    `--user-data-dir=${tmpProfile}`,
    `--remote-debugging-port=${cdpPort}`,
    '--enable-features=WebMCPTesting',
    '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
    'about:blank',
  ], { stdio: 'ignore' });

  let ws = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 120));
      try {
        const list = await new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${cdpPort}/json`, (res) => {
            let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve(JSON.parse(d)));
          }).on('error', reject);
        });
        const page = list.find((t) => t.type === 'page');
        if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
      } catch {}
    }
    if (!wsUrl) throw new Error('Failed to attach to Chrome CDP');

    ws = new WebSocket(wsUrl);
    await new Promise((r) => ws.addEventListener('open', r));

    let nextId = 1;
    const listeners = new Map();
    const onEvent = (method, fn) => {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    };
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method && listeners.has(m.method)) {
        for (const fn of listeners.get(m.method)) fn(m.params);
      }
    });
    const send = (method, params = {}) => new Promise((resolve) => {
      const id = nextId++;
      const onMsg = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.id === id) { ws.removeEventListener('message', onMsg); resolve(m); }
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalVal = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text || 'eval error' };
      return r.result?.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER_INIT });

    let navStartMs = 0;
    let docHttpStatus = null;
    const jsRequestIds = [];
    const waves = [];
    const toolMap = new Map();
    const invokedMap = new Map();
    const respondedMap = new Map();
    const respondedWaiters = new Map();

    onEvent('Network.responseReceived', (p) => {
      if (p.type === 'Document' && docHttpStatus === null) {
        docHttpStatus = p.response?.status ?? null;
      }
      const mime = String(p.response?.mimeType || '').toLowerCase();
      if (p.type === 'Script' || mime.includes('javascript') || mime.endsWith('script')) {
        jsRequestIds.push({ requestId: p.requestId, url: p.response?.url || '' });
      }
    });

    onEvent('WebMCP.toolsAdded', (p) => {
      const atMs = Math.round((performance.now() - navStartMs) * 100) / 100;
      const tools = p.tools || [];
      for (const t of tools) {
        toolMap.set(t.name, {
          name: t.name,
          kind: t.backendNodeId ? 'declarative' : 'imperative',
          readOnly: Boolean(t.annotations?.readOnly),
          autosubmit: Boolean(t.annotations?.autosubmit),
          frameId: t.frameId,
          requiredParams: Array.isArray(t.inputSchema?.required) ? t.inputSchema.required : [],
        });
      }
      waves.push({ atMs, addedCount: tools.length, cumulativeTools: toolMap.size, sampleNames: tools.slice(0, 4).map((t) => t.name) });
    });

    onEvent('WebMCP.toolInvoked', (p) => {
      invokedMap.set(p.invocationId, { tsMs: performance.now(), params: p });
    });
    onEvent('WebMCP.toolResponded', (p) => {
      const rec = { tsMs: performance.now(), params: p };
      respondedMap.set(p.invocationId, rec);
      const w = respondedWaiters.get(p.invocationId);
      if (w) { respondedWaiters.delete(p.invocationId); w(rec); }
    });

    await send('WebMCP.enable');
    navStartMs = performance.now();
    const nav = await send('Page.navigate', { url: target.url });
    const mainFrameId = nav.result?.frameId;
    if (nav.result?.errorText) {
      return { id: target.id, url: target.url, category: target.category, reachable: false, error: nav.result.errorText };
    }

    // Wait up to 3.5s for multi-wave registrations to settle
    await new Promise((r) => setTimeout(r, 3500));

    const domInspect = await evalVal(`(() => {
      const forms = Array.from(document.querySelectorAll('form[toolname]'));
      const inlineScripts = Array.from(document.querySelectorAll('script:not([src])')).map(s => s.textContent || '').join('\\n');
      return {
        finalUrl: location.href,
        title: document.title,
        domContentLoadedMs: window.__CENSUS_OBS__?.domContentLoadedMs ?? null,
        loadMs: window.__CENSUS_OBS__?.loadMs ?? null,
        declarative: {
          formCount: forms.length,
          autosubmitCount: document.querySelectorAll('form[toolname][toolautosubmit]').length,
          withDescriptionCount: document.querySelectorAll('form[toolname][tooldescription]').length,
          paramTitleCount: document.querySelectorAll('[toolparamtitle]').length,
          paramDescriptionCount: document.querySelectorAll('[toolparamdescription]').length,
          toolNames: forms.map(f => f.getAttribute('toolname')).filter(Boolean).slice(0, 30),
        },
        inlineScriptRefs: {
          legacyFuguNavigatorDot: /\\bnavigator\\.modelContext\\b/.test(inlineScripts),
          navigatorModelContext: /\\bnavigator\\s*\\??\\.\\s*modelContext\\b|['"]modelContext['"]\\s+in\\s+navigator\\b/.test(inlineScripts),
          documentModelContext: /\\bdocument\\s*\\??\\.\\s*modelContext\\b|['"]modelContext['"]\\s+in\\s+document\\b/.test(inlineScripts),
          windowToolManager: /\\b(?:window|globalThis)\\s*\\??\\.\\s*toolManager\\b|['"]toolManager['"]\\s+in\\s+(?:window|globalThis)\\b/.test(inlineScripts),
          registerTool: /\\.(?:registerTool|provideContext)\\s*\\(/.test(inlineScripts),
          ontoolactivated: /\\b(?:ontoolactivated|toolactivated)\\b/.test(inlineScripts),
        },
      };
    })()`);

    // Scan external JS bodies (capped at first 60 scripts to stay fast)
    const extRefs = {
      legacyFuguNavigatorDot: false,
      navigatorModelContext: false,
      documentModelContext: false,
      windowToolManager: false,
      registerTool: false,
      ontoolactivated: false,
      scriptsScanned: 0,
    };
    for (const item of jsRequestIds.slice(0, 60)) {
      const bodyRes = await send('Network.getResponseBody', { requestId: item.requestId });
      const body = bodyRes.result?.body;
      if (!body || bodyRes.result?.base64Encoded) continue;
      extRefs.scriptsScanned++;
      if (/\bnavigator\.modelContext\b/.test(body)) extRefs.legacyFuguNavigatorDot = true;
      if (/\bnavigator\s*\??\.\s*modelContext\b|['"]modelContext['"]\s+in\s+navigator\b/.test(body)) extRefs.navigatorModelContext = true;
      if (/\bdocument\s*\??\.\s*modelContext\b|['"]modelContext['"]\s+in\s+document\b/.test(body)) extRefs.documentModelContext = true;
      if (/\b(?:window|globalThis)\s*\??\.\s*toolManager\b|['"]toolManager['"]\s+in\s+(?:window|globalThis)\b/.test(body)) extRefs.windowToolManager = true;
      if (/\.(?:registerTool|provideContext)\s*\(/.test(body)) extRefs.registerTool = true;
      if (/\b(?:ontoolactivated|addEventListener\s*\(\s*['"]toolactivated['"])/.test(body)) extRefs.ontoolactivated = true;
    }

    const jsRefs = {
      legacyFuguNavigatorDot: Boolean(domInspect?.inlineScriptRefs?.legacyFuguNavigatorDot || extRefs.legacyFuguNavigatorDot),
      navigatorModelContext: Boolean(domInspect?.inlineScriptRefs?.navigatorModelContext || extRefs.navigatorModelContext),
      documentModelContext: Boolean(domInspect?.inlineScriptRefs?.documentModelContext || extRefs.documentModelContext),
      windowToolManager: Boolean(domInspect?.inlineScriptRefs?.windowToolManager || extRefs.windowToolManager),
      registerTool: Boolean(domInspect?.inlineScriptRefs?.registerTool || extRefs.registerTool),
      ontoolactivated: Boolean(domInspect?.inlineScriptRefs?.ontoolactivated || extRefs.ontoolactivated),
      externalScriptsScanned: extRefs.scriptsScanned,
    };

    // Optional safe read-only tool invocation
    let readOnlyInvocation = null;
    let chosenTool = null;
    if (target.safeReadOnlyTool && toolMap.has(target.safeReadOnlyTool.name)) {
      chosenTool = { ...toolMap.get(target.safeReadOnlyTool.name), input: target.safeReadOnlyTool.input };
    } else if (!target.safeReadOnlyTool) {
      // Auto-pick ONLY if explicitly marked readOnly === true AND zero required params
      const safeAuto = Array.from(toolMap.values()).find((t) => t.kind === 'imperative' && t.readOnly && t.requiredParams.length === 0);
      if (safeAuto) chosenTool = { ...safeAuto, input: {} };
    }

    if (chosenTool) {
      const beforeEvents = await evalVal('window.__CENSUS_OBS__.events.length');
      const beforeLoafs = await evalVal('window.__CENSUS_OBS__.loafs.length');
      const beforeActs = await evalVal('window.__CENSUS_OBS__.activations.length');
      const pageStartNow = await evalVal('performance.now()');
      const callTs = performance.now();
      const invRes = await send('WebMCP.invokeTool', {
        frameId: chosenTool.frameId || mainFrameId,
        toolName: chosenTool.name,
        input: chosenTool.input,
      });
      if (!invRes.error && invRes.result?.invocationId) {
        const invId = invRes.result.invocationId;
        const resp = respondedMap.get(invId) || await new Promise((resolve) => {
          const t = setTimeout(() => resolve(null), 5000);
          respondedWaiters.set(invId, (rec) => { clearTimeout(t); resolve(rec); });
        });
        const pageEndNow = await evalVal('performance.now()');
        await evalVal('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
        await new Promise((r) => setTimeout(r, 100));
        const after = await evalVal(`({
          events: window.__CENSUS_OBS__.events.slice(${beforeEvents}),
          loafs: window.__CENSUS_OBS__.loafs.slice(${beforeLoafs}),
          activations: window.__CENSUS_OBS__.activations.slice(${beforeActs}),
        })`);
        const invRec = invokedMap.get(invId);
        const act = (after?.activations || []).find((a) => a.toolName === chosenTool.name) || after?.activations?.[0] || null;
        readOnlyInvocation = {
          toolName: chosenTool.name,
          invocationId: invId,
          status: resp?.params?.status || 'Timeout',
          invokeCallToRespondedMs: resp ? Math.round((resp.tsMs - callTs) * 100) / 100 : null,
          invokedToRespondedMs: (resp && invRec) ? Math.round((resp.tsMs - invRec.tsMs) * 100) / 100 : null,
          ontoolactivatedOffsetFromStartMs: act ? Math.round((act.now - pageStartNow) * 100) / 100 : null,
          ontoolactivatedOffsetVsRespondedMs: act ? Math.round((act.now - pageEndNow) * 100) / 100 : null,
          eventTimingCount: after?.events?.length ?? 0,
          loafCount: after?.loafs?.length ?? 0,
          loafInvokers: (after?.loafs || []).flatMap((l) => l.scripts.map((s) => `${s.invoker}(${s.duration}ms)`)),
        };
      }
    }

    const toolsArr = Array.from(toolMap.values());
    const waveTimes = waves.map((w) => w.atMs);
    return {
      id: target.id,
      url: target.url,
      finalUrl: domInspect?.finalUrl || target.url,
      category: target.category,
      reachable: true,
      httpStatus: docHttpStatus,
      title: domInspect?.title || null,
      domContentLoadedMs: domInspect?.domContentLoadedMs ?? null,
      loadMs: domInspect?.loadMs ?? null,
      declarative: domInspect?.declarative || null,
      jsRefs,
      fuguApisRegexWouldDetect: jsRefs.legacyFuguNavigatorDot,
      proposedWebmcpMetricWouldDetect: Boolean(
        (domInspect?.declarative?.formCount || 0) > 0 ||
        jsRefs.navigatorModelContext ||
        jsRefs.documentModelContext ||
        jsRefs.windowToolManager
      ),
      cdpTools: {
        totalTools: toolsArr.length,
        declarativeTools: toolsArr.filter((t) => t.kind === 'declarative').length,
        imperativeTools: toolsArr.filter((t) => t.kind === 'imperative').length,
        readOnlyTools: toolsArr.filter((t) => t.readOnly).length,
        waveCount: waves.length,
        firstWaveMs: waveTimes.length ? Math.min(...waveTimes) : null,
        lastWaveMs: waveTimes.length ? Math.max(...waveTimes) : null,
        waves,
        toolNames: toolsArr.map((t) => t.name).slice(0, 30),
      },
      readOnlyInvocation,
    };
  } catch (err) {
    return { id: target.id, url: target.url, category: target.category, reachable: false, error: err.message };
  } finally {
    if (ws) try { ws.close(); } catch {}
    try { proc.kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmpProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
}

async function main() {
  const sites = [];
  for (const t of TARGETS) {
    process.stdout.write(`Probing ${t.id} (${t.url})... `);
    const res = await probeTarget(t);
    sites.push(res);
    if (!res.reachable) {
      console.log(`UNREACHABLE (${res.error})`);
    } else {
      console.log(
        `HTTP ${res.httpStatus} | declForms=${res.declarative?.formCount ?? 0} cdpTools=${res.cdpTools.totalTools} (decl=${res.cdpTools.declarativeTools}, imp=${res.cdpTools.imperativeTools}) waves=${res.cdpTools.waveCount} [${res.cdpTools.firstWaveMs ?? '-'}..${res.cdpTools.lastWaveMs ?? '-'}ms] navMC=${res.jsRefs.navigatorModelContext} docMC=${res.jsRefs.documentModelContext} fuguHit=${res.fuguApisRegexWouldDetect}`
      );
      if (res.readOnlyInvocation) {
        const inv = res.readOnlyInvocation;
        console.log(`   -> readOnly ${inv.toolName}: status=${inv.status} call->resp=${inv.invokeCallToRespondedMs}ms inv->resp=${inv.invokedToRespondedMs}ms ontoolactVsResp=${inv.ontoolactivatedOffsetVsRespondedMs}ms ET=${inv.eventTimingCount} loafs=${inv.loafCount}`);
      }
    }
  }

  const reachable = sites.filter((s) => s.reachable && (s.httpStatus === 200 || s.httpStatus === 304));
  const withAnyWebMCP = reachable.filter((s) => (s.declarative?.formCount || 0) > 0 || s.cdpTools.totalTools > 0 || s.jsRefs.navigatorModelContext || s.jsRefs.documentModelContext || s.jsRefs.windowToolManager);
  const fuguHits = withAnyWebMCP.filter((s) => s.fuguApisRegexWouldDetect);
  const missedByFugu = withAnyWebMCP.filter((s) => !s.fuguApisRegexWouldDetect);
  const invoked = sites.filter((s) => s.readOnlyInvocation);

  const report = {
    generatedAt: new Date().toISOString(),
    summary: {
      targetsProbed: TARGETS.length,
      reachableOk: reachable.length,
      sitesWithWebMCP: withAnyWebMCP.length,
      sitesWithDeclarativeForms: withAnyWebMCP.filter((s) => (s.declarative?.formCount || 0) > 0).length,
      sitesWithCdpRegisteredTools: withAnyWebMCP.filter((s) => s.cdpTools.totalTools > 0).length,
      sitesDetectedByLegacyFuguNavigatorRegex: fuguHits.length,
      sitesMissedByLegacyFuguNavigatorRegex: missedByFugu.length,
      sitesDetectedByProposedWebmcpMetric: withAnyWebMCP.filter((s) => s.proposedWebmcpMetricWouldDetect).length,
      missedByLegacyFuguIds: missedByFugu.map((s) => s.id),
      readOnlyInvocationsRun: invoked.length,
      readOnlyEventTimingTotal: invoked.reduce((a, s) => a + (s.readOnlyInvocation?.eventTimingCount || 0), 0),
    },
    sites,
  };

  const outPath = path.join(RESULTS_DIR, 'webmcp_live_census.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log('\nWrote:', outPath);
  console.log('Summary:', JSON.stringify(report.summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
