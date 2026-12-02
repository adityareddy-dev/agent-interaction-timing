/**
 * Read-Only Live Production WebMCP Timing Probe (`npm run repro:prod`)
 *
 * Measures a real public production React site shipping native Chrome 158 WebMCP
 * tools (https://craftquantities.com, shared by @Axelima on webmachinelearning/webmcp#402
 * on December 2, 2026). Strictly read-only: discovers registered tools, records
 * post-navigation registration lag, invokes only read-only getter/list tools with
 * zero mutations, and records Event Timing (all delivered entries including
 * interactionId === 0), Long Animation Frames (LoAF), ontoolactivated, and paint settle.
 *
 * Writes:
 *   harness/results/production_craftquantities_probe.json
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

const TARGET_PAGES = [
  'https://craftquantities.com/developers/webmcp/',
  'https://craftquantities.com/calculators/materials-quantities/concrete-calculator/',
];

const OBSERVER_INIT_SCRIPT = `
(() => {
  if (window.__PROD_WEBMCP_OBS__) return;
  const state = {
    scriptInitNow: performance.now(),
    domContentLoadedNow: null,
    loadNow: null,
    events: [],
    loafs: [],
    activations: [],
    hasModelContext: 'modelContext' in document,
    supportedEntryTypes: (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes) || [],
  };
  document.addEventListener('DOMContentLoaded', () => { state.domContentLoadedNow = performance.now(); }, { once: true });
  window.addEventListener('load', () => { state.loadNow = performance.now(); }, { once: true });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        state.events.push({
          name: e.name,
          startTime: Math.round(e.startTime * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          interactionId: e.interactionId,
          target: e.target?.id || e.target?.tagName || null,
        });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const l of list.getEntries()) {
        state.loafs.push({
          startTime: Math.round(l.startTime * 100) / 100,
          duration: Math.round(l.duration * 100) / 100,
          blockingDuration: Math.round(l.blockingDuration * 100) / 100,
          scripts: (l.scripts || []).map((s) => ({
            invoker: s.invoker,
            invokerType: s.invokerType,
            sourceFunctionName: s.sourceFunctionName,
            duration: Math.round(s.duration * 100) / 100,
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  const attachActivation = () => {
    const mc = document.modelContext;
    if (!mc || mc.__prodObsHooked) return;
    mc.__prodObsHooked = true;
    state.hasModelContext = true;
    if (typeof mc.addEventListener === 'function') {
      mc.addEventListener('toolactivated', (ev) => {
        state.activations.push({
          toolName: ev?.toolName || null,
          eventTimeStamp: ev?.timeStamp ?? null,
          listenerNow: Math.round(performance.now() * 100) / 100,
        });
      });
    } else {
      mc.ontoolactivated = (ev) => {
        state.activations.push({
          toolName: ev?.toolName || null,
          eventTimeStamp: ev?.timeStamp ?? null,
          listenerNow: Math.round(performance.now() * 100) / 100,
        });
      };
    }
  };
  attachActivation();
  document.addEventListener('DOMContentLoaded', attachActivation, { once: true });
  window.__PROD_WEBMCP_OBS__ = state;
})();
`;

async function probePage(url) {
  const cdpPort = 9950 + Math.floor(Math.random() * 180);
  const tmpProfile = `/tmp/chrome158-prod-probe-${cdpPort}-${Date.now()}`;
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
    for (let i = 0; i < 50; i++) {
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
      if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result?.result?.value;
    };

    const version = (await send('Browser.getVersion', {})).result;
    await send('Page.enable', {});
    await send('WebMCP.enable', {});
    await send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER_INIT_SCRIPT });

    await send('Page.navigate', { url });

    // Poll document.modelContext.getTools() from navigation until tool count stabilizes
    // to measure real production registration lag cleanly.
    const timeline = [];
    let firstToolsAtMs = null;
    let lastCount = 0;
    let lastChangeWall = Date.now();
    const startWall = Date.now();
    let finalTools = [];

    while (Date.now() - startWall < 12000) {
      await new Promise((r) => setTimeout(r, 75));
      try {
        const snap = await evalVal(`(async () => {
          if (!document.modelContext || typeof document.modelContext.getTools !== 'function') {
            return { readyState: document.readyState, now: performance.now(), tools: null };
          }
          const tools = await document.modelContext.getTools();
          return {
            readyState: document.readyState,
            now: Math.round(performance.now() * 100) / 100,
            domContentLoadedNow: window.__PROD_WEBMCP_OBS__?.domContentLoadedNow ?? null,
            loadNow: window.__PROD_WEBMCP_OBS__?.loadNow ?? null,
            tools: tools.map((t) => ({
              name: t.name,
              description: (t.description || '').slice(0, 120),
              readOnlyHint: t.annotations?.readOnlyHint ?? null,
              requiredArgs: t.inputSchema?.required || [],
            })),
          };
        })()`);
        if (snap && Array.isArray(snap.tools)) {
          if (snap.tools.length !== lastCount) {
            if (firstToolsAtMs === null && snap.tools.length > 0) {
              firstToolsAtMs = snap.now;
            }
            timeline.push({
              perfNowMs: snap.now,
              readyState: snap.readyState,
              toolCount: snap.tools.length,
              toolNames: snap.tools.map((t) => t.name),
            });
            lastCount = snap.tools.length;
            lastChangeWall = Date.now();
            finalTools = snap.tools;
          } else if (lastCount > 0 && Date.now() - lastChangeWall >= 1500) {
            break;
          }
        }
      } catch {}
    }

    // Pick up to 2 strictly read-only, zero-required-arg tools to execute safely.
    const safeReadOnlyTools = finalTools.filter((t) => {
      const noRequired = !Array.isArray(t.requiredArgs) || t.requiredArgs.length === 0;
      const markedReadOnly = t.readOnlyHint === true;
      const clearlyReadOnlyName = /^(get|list|read|describe|current|inspect|show)_/i.test(t.name);
      return noRequired && (markedReadOnly || clearlyReadOnlyName);
    }).slice(0, 2);

    const toolExecutions = [];
    for (const candidate of safeReadOnlyTools) {
      const execRec = await evalVal(`(async () => {
        const obs = window.__PROD_WEBMCP_OBS__;
        const evStart = obs.events.length;
        const loafStart = obs.loafs.length;
        const actStart = obs.activations.length;
        const tools = await document.modelContext.getTools();
        const tool = tools.find((x) => x.name === ${JSON.stringify(candidate.name)});
        if (!tool) return { toolName: ${JSON.stringify(candidate.name)}, error: 'missing' };
        const invokeStart = performance.now();
        let ok = true;
        let err = null;
        let outputPreview = null;
        try {
          const out = await document.modelContext.executeTool(tool, {});
          outputPreview = typeof out === 'string' ? out.slice(0, 200) : JSON.stringify(out).slice(0, 200);
        } catch (e) {
          ok = false;
          err = String(e?.message || e);
        }
        const invokeEnd = performance.now();
        const paintStart = performance.now();
        const paintSettleMs = await new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round((performance.now() - paintStart) * 100) / 100)));
        });
        await new Promise((r) => setTimeout(r, 120));
        const deliveredEvents = obs.events.slice(evStart);
        const positiveIdEvents = deliveredEvents.filter((e) => e.interactionId > 0);
        const newLoafs = obs.loafs.slice(loafStart);
        const newActs = obs.activations.slice(actStart);
        const act = newActs[0] || null;
        return {
          toolName: ${JSON.stringify(candidate.name)},
          readOnlyHint: ${JSON.stringify(candidate.readOnlyHint)},
          ok,
          err,
          outputBytes: outputPreview ? outputPreview.length : 0,
          wallDurationMs: Math.round((invokeEnd - invokeStart) * 100) / 100,
          paintSettleMs,
          deliveredEventTimingCount: deliveredEvents.length,
          positiveIdEventTimingCount: positiveIdEvents.length,
          toolActivatedFired: Boolean(act),
          toolActivatedFromInvokeMs: act ? Math.round((act.listenerNow - invokeStart) * 100) / 100 : null,
          toolActivatedVsResolveMs: act ? Math.round((act.listenerNow - invokeEnd) * 100) / 100 : null,
          loafCount: newLoafs.length,
          loafInvokers: [...new Set(newLoafs.flatMap((l) => l.scripts.map((s) => s.invoker).filter(Boolean)))],
          maxLoafMs: newLoafs.length ? Math.max(...newLoafs.map((l) => l.duration)) : null,
          maxLoafBlockingMs: newLoafs.length ? Math.max(...newLoafs.map((l) => l.blockingDuration)) : null,
        };
      })()`);
      toolExecutions.push(execRec);
    }

    const pageSummary = await evalVal(`({
      title: document.title,
      url: location.href,
      domContentLoadedMs: window.__PROD_WEBMCP_OBS__?.domContentLoadedNow ? Math.round(window.__PROD_WEBMCP_OBS__.domContentLoadedNow * 100) / 100 : null,
      loadMs: window.__PROD_WEBMCP_OBS__?.loadNow ? Math.round(window.__PROD_WEBMCP_OBS__.loadNow * 100) / 100 : null,
      totalPageLoafsDuringLoad: window.__PROD_WEBMCP_OBS__?.loafs?.length ?? 0,
    })`);

    return {
      version,
      url,
      pageSummary,
      firstToolsAtMs,
      finalToolCount: finalTools.length,
      finalToolsStabilizedAtMs: timeline.length ? timeline[timeline.length - 1].perfNowMs : null,
      registrationTimeline: timeline,
      toolsSample: finalTools.slice(0, 12),
      toolExecutions,
    };
  } finally {
    if (ws) ws.close();
    proc.kill();
    await new Promise((r) => proc.on('exit', r));
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  }
}

const out = {
  measuredAtUtc: new Date().toISOString(),
  sourceIssue: 'https://github.com/webmachinelearning/webmcp/issues/402',
  site: 'https://craftquantities.com',
  mode: 'read-only-production-probe',
  browser: null,
  pages: [],
};

for (const u of TARGET_PAGES) {
  console.log(`\nProbing ${u} ...`);
  const rec = await probePage(u);
  if (!out.browser) out.browser = rec.version;
  out.pages.push(rec);
  console.log(JSON.stringify({
    url: rec.url,
    title: rec.pageSummary.title,
    domContentLoadedMs: rec.pageSummary.domContentLoadedMs,
    loadMs: rec.pageSummary.loadMs,
    firstToolsAtMs: rec.firstToolsAtMs,
    finalToolCount: rec.finalToolCount,
    finalToolsStabilizedAtMs: rec.finalToolsStabilizedAtMs,
    registrationSteps: rec.registrationTimeline.length,
    toolExecutions: rec.toolExecutions,
  }, null, 2));
}

const outPath = path.join(RESULTS_DIR, 'production_craftquantities_probe.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(`\nWrote production WebMCP probe JSON to ${outPath}`);
