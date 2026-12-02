/**
 * Live Chrome 158 CDP WebMCP <-> LoAF <-> devtools.timeline Correlator
 * (`npm run repro:cdp-correlate`)
 *
 * Uses Chrome 158's real browser-side CDP WebMCP domain (`WebMCP.enable`,
 * `WebMCP.toolsAdded`, `WebMCP.invokeTool`, `WebMCP.toolInvoked`,
 * `WebMCP.toolResponded`) alongside `Tracing.start` (`devtools.timeline`),
 * `PerformanceObserver('event')` (durationThreshold: 16),
 * `PerformanceObserver('long-animation-frame')`, and `ontoolactivated`.
 *
 * Proves empirically on live Chrome 158 that:
 *   1. Real browser-initiated `WebMCP.invokeTool` emits a unique `invocationId`
 *      on `WebMCP.toolInvoked` and `WebMCP.toolResponded`.
 *   2. Delivered Event Timing entries remain 0 across every imperative and
 *      declarative WebMCP case.
 *   3. Across every macrotask/scheduler boundary (`setTimeout`, `scheduler.postTask`,
 *      `MessageChannel`, `requestAnimationFrame`), both LoAF `scripts[].invoker`
 *      and `devtools.timeline` `AnimationFrame::Script::Execute` drop
 *      `ToolExecuteCallback` AND contain zero `invocationId` trace annotations,
 *      proving why Blink's internal `ScriptToolContext` needs the trace-only
 *      `webmcp.invocation_at_dispatch` join key documented in
 *      `docs/blink-task-attribution-audit.md`.
 *
 * Writes:
 *   harness/results/cdp_webmcp_correlator.json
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

const BUSY_MS = 120;

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>CDP WebMCP Correlator Fixture</title></head>
<body>
  <h1>CDP WebMCP Correlator Fixture</h1>
  <div id="status">idle</div>
  <form id="decl-form" toolname="decl_sync_120" tooldescription="Declarative sync 120ms tool" toolautosubmit>
    <input name="note" value="ok" />
    <button type="submit">Submit</button>
  </form>
  <script>
    const BUSY_MS = ${BUSY_MS};
    function burnCpu(ms) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {}
    }

    const obs = {
      events: [],
      loafs: [],
      activations: [],
    };
    window.__CORR_OBS__ = obs;
    window.__resetCorrObs = () => {
      obs.events.length = 0;
      obs.loafs.length = 0;
      obs.activations.length = 0;
    };

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        obs.events.push({
          name: e.name,
          startTime: Math.round(e.startTime * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          interactionId: e.interactionId,
        });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });

    new PerformanceObserver((list) => {
      for (const l of list.getEntries()) {
        obs.loafs.push({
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

    document.getElementById('decl-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      burnCpu(BUSY_MS);
      document.getElementById('status').textContent = 'decl_done';
      if (typeof ev.respondWith === 'function') {
        ev.respondWith(Promise.resolve({ ok: true, mode: 'declarative' }));
      }
    });

    const mc = document.modelContext || navigator.modelContext;
    if (mc) {
      mc.ontoolactivated = (ev) => {
        obs.activations.push({
          toolName: ev?.toolName || null,
          now: Math.round(performance.now() * 100) / 100,
        });
      };

      const schema = { type: 'object', properties: {} };

      mc.registerTool({
        name: 'imp_sync_120',
        description: 'Sync imperative tool burning 120ms',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        execute: () => {
          burnCpu(BUSY_MS);
          document.getElementById('status').textContent = 'sync_done';
          return { ok: true, case: 'imp_sync_120' };
        },
      });

      mc.registerTool({
        name: 'imp_settimeout_120',
        description: 'Async setTimeout tool burning 120ms',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        execute: () => new Promise((resolve) => {
          setTimeout(() => {
            burnCpu(BUSY_MS);
            document.getElementById('status').textContent = 'settimeout_done';
            resolve({ ok: true, case: 'imp_settimeout_120' });
          }, 25);
        }),
      });

      mc.registerTool({
        name: 'imp_posttask_120',
        description: 'Async scheduler.postTask tool burning 120ms',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        execute: () => scheduler.postTask(() => {
          burnCpu(BUSY_MS);
          document.getElementById('status').textContent = 'posttask_done';
          return { ok: true, case: 'imp_posttask_120' };
        }, { delay: 25 }),
      });

      mc.registerTool({
        name: 'imp_messagechannel_120',
        description: 'Async pure MessageChannel tool burning 120ms',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        execute: () => new Promise((resolve) => {
          const ch = new MessageChannel();
          ch.port1.onmessage = () => {
            burnCpu(BUSY_MS);
            document.getElementById('status').textContent = 'messagechannel_done';
            resolve({ ok: true, case: 'imp_messagechannel_120' });
          };
          ch.port2.postMessage('go');
        }),
      });

      mc.registerTool({
        name: 'imp_raf_120',
        description: 'Async requestAnimationFrame tool burning 120ms',
        inputSchema: schema,
        annotations: { readOnlyHint: true },
        execute: () => new Promise((resolve) => {
          requestAnimationFrame(() => {
            burnCpu(BUSY_MS);
            document.getElementById('status').textContent = 'raf_done';
            resolve({ ok: true, case: 'imp_raf_120' });
          });
        }),
      });
    }
  </script>
</body>
</html>`;

const CASES = [
  { toolName: 'imp_sync_120', input: {}, kind: 'imperative_sync', expectedBlinkLayer: 'same_task' },
  { toolName: 'decl_sync_120', input: { note: 'probe' }, kind: 'declarative_form', expectedBlinkLayer: 'same_task' },
  { toolName: 'imp_settimeout_120', input: {}, kind: 'async_setTimeout', expectedBlinkLayer: 'layer2_dom_timer_probe_order' },
  { toolName: 'imp_posttask_120', input: {}, kind: 'async_scheduler_postTask', expectedBlinkLayer: 'layer1_monitor_missing_query' },
  { toolName: 'imp_messagechannel_120', input: {}, kind: 'async_messageChannel', expectedBlinkLayer: 'layer1_monitor_missing_query' },
  { toolName: 'imp_raf_120', input: {}, kind: 'async_requestAnimationFrame', expectedBlinkLayer: 'layer1_monitor_missing_query' },
];

async function main() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/`;

  const cdpPort = 9940 + Math.floor(Math.random() * 40);
  const tmpProfile = `/tmp/chrome158-cdp-corr-${cdpPort}-${Date.now()}`;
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
      if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result?.result?.value;
    };

    const version = (await send('Browser.getVersion')).result;
    await send('Page.enable');
    await send('Runtime.enable');

    const addedTools = [];
    const invokedMap = new Map();
    const respondedMap = new Map();
    const respondedWaiters = new Map();

    onEvent('WebMCP.toolsAdded', (p) => {
      for (const t of p.tools || []) addedTools.push(t);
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
    const nav = await send('Page.navigate', { url: baseUrl });
    const frameId = nav.result?.frameId;
    await new Promise((r) => setTimeout(r, 600));

    const results = [];
    for (const c of CASES) {
      await evalVal('window.__resetCorrObs()');
      await new Promise((r) => setTimeout(r, 80));

      // Capture devtools.timeline trace for this exact invocation
      const traceEvents = [];
      let traceDoneResolve;
      const traceDone = new Promise((r) => { traceDoneResolve = r; });
      const onChunk = (p) => {
        if (Array.isArray(p.value)) traceEvents.push(...p.value);
      };
      const onComplete = () => traceDoneResolve();
      onEvent('Tracing.dataCollected', onChunk);
      onEvent('Tracing.tracingComplete', onComplete);

      await send('Tracing.start', {
        categories: 'devtools.timeline,disabled-by-default-devtools.timeline,blink.user_timing',
        transferMode: 'ReportEvents',
      });

      const pageStartNow = await evalVal('performance.now()');
      const invokeCallTs = performance.now();
      const invokeRes = await send('WebMCP.invokeTool', {
        frameId,
        toolName: c.toolName,
        input: c.input,
      });
      if (invokeRes.error) {
        throw new Error(`WebMCP.invokeTool(${c.toolName}) failed: ${JSON.stringify(invokeRes.error)}`);
      }
      const invocationId = invokeRes.result?.invocationId;

      const respondedRec = respondedMap.get(invocationId) || await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for WebMCP.toolResponded(${c.toolName})`)), 5000);
        respondedWaiters.set(invocationId, (rec) => { clearTimeout(timer); resolve(rec); });
      });
      const pageRespondedNow = await evalVal('performance.now()');
      // Wait for paint/LoAF flush
      await evalVal('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      await new Promise((r) => setTimeout(r, 120));

      await send('Tracing.end');
      await Promise.race([traceDone, new Promise((r) => setTimeout(r, 4000))]);
      // Detach per-case trace listeners
      listeners.set('Tracing.dataCollected', (listeners.get('Tracing.dataCollected') || []).filter((f) => f !== onChunk));
      listeners.set('Tracing.tracingComplete', (listeners.get('Tracing.tracingComplete') || []).filter((f) => f !== onComplete));

      const obs = await evalVal('window.__CORR_OBS__');
      const invokedRec = invokedMap.get(invocationId);
      const invokeCallToInvokedMs = invokedRec ? Math.round((invokedRec.tsMs - invokeCallTs) * 100) / 100 : null;
      const invokeCallToRespondedMs = Math.round((respondedRec.tsMs - invokeCallTs) * 100) / 100;
      const invokedToRespondedMs = invokedRec ? Math.round((respondedRec.tsMs - invokedRec.tsMs) * 100) / 100 : null;

      // Inspect devtools.timeline AnimationFrame::Script::Execute events + search ALL trace events for invocationId
      const scriptExecTraces = traceEvents
        .filter((e) => e.name === 'AnimationFrame::Script::Execute' || (e.name && e.name.includes('AnimationFrame::Script')))
        .map((e) => ({
          name: e.name,
          cat: e.cat,
          durMs: e.dur ? Math.round((e.dur / 1000) * 100) / 100 : null,
          args: e.args || {},
        }));

      const rawTraceString = JSON.stringify(traceEvents);
      const invocationIdInDevtoolsTrace = invocationId ? rawTraceString.includes(invocationId) : false;
      const webmcpNamedTraceEvents = traceEvents
        .filter((e) => /webmcp|modelcontext|scripttool|toolexecute/i.test(`${e.name || ''} ${JSON.stringify(e.args || {})}`))
        .map((e) => ({ name: e.name, cat: e.cat, durMs: e.dur ? Math.round((e.dur / 1000) * 100) / 100 : null, args: e.args || {} }));

      const loafScripts = (obs.loafs || []).flatMap((l) => l.scripts || []);
      const hasToolExecuteInvoker = loafScripts.some((s) => s.invoker === 'ToolExecuteCallback');
      const act = (obs.activations || []).find((a) => a.toolName === c.toolName) || obs.activations[0] || null;

      results.push({
        toolName: c.toolName,
        kind: c.kind,
        expectedBlinkLayer: c.expectedBlinkLayer,
        cdp: {
          invocationId,
          status: respondedRec.params?.status || null,
          invokeCallToInvokedMs,
          invokeCallToRespondedMs,
          invokedToRespondedMs,
          toolInvokedReceived: Boolean(invokedRec),
          toolRespondedReceived: true,
        },
        ontoolactivated: act ? {
          toolName: act.toolName,
          offsetFromStartMs: Math.round((act.now - pageStartNow) * 100) / 100,
          offsetVsRespondedMs: Math.round((act.now - pageRespondedNow) * 100) / 100,
        } : null,
        eventTimingCount: obs.events.length,
        eventTimingEntries: obs.events,
        loafCount: obs.loafs.length,
        loafs: obs.loafs,
        loafRetainedToolExecuteCallback: hasToolExecuteInvoker,
        devtoolsTimeline: {
          totalTraceEvents: traceEvents.length,
          scriptExecuteTraceCount: scriptExecTraces.length,
          scriptExecuteSample: scriptExecTraces.slice(0, 5),
          invocationIdPresentInTrace: invocationIdInDevtoolsTrace,
          webmcpRelatedTraceEventCount: webmcpNamedTraceEvents.length,
          webmcpRelatedTraceSample: webmcpNamedTraceEvents.slice(0, 5),
        },
      });
    }

    const report = {
      generatedAt: new Date().toISOString(),
      chrome: {
        product: version.product,
        revision: version.revision,
        jsVersion: version.jsVersion,
      },
      busyCpuMs: BUSY_MS,
      registeredToolsViaCdp: addedTools.map((t) => ({
        name: t.name,
        kind: t.backendNodeId ? 'declarative' : 'imperative',
        backendNodeId: t.backendNodeId ?? null,
        hasStackTrace: Boolean(t.stackTrace),
        annotations: t.annotations || {},
      })),
      summary: {
        casesRun: results.length,
        allCdpInvocationsCompleted: results.every((r) => r.cdp.status === 'Completed' && Boolean(r.cdp.invocationId)),
        totalEventTimingEntries: results.reduce((acc, r) => acc + r.eventTimingCount, 0),
        asyncCasesDroppingToolExecuteInvoker: results.filter((r) => r.kind.startsWith('async_') && !r.loafRetainedToolExecuteCallback).length,
        asyncCasesTotal: results.filter((r) => r.kind.startsWith('async_')).length,
        casesWithInvocationIdInDevtoolsTrace: results.filter((r) => r.devtoolsTimeline.invocationIdPresentInTrace).length,
      },
      results,
    };

    const outPath = path.join(RESULTS_DIR, 'cdp_webmcp_correlator.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    console.log('Wrote:', outPath);
    console.log('Summary:', JSON.stringify(report.summary, null, 2));
    for (const r of results) {
      const invokers = r.loafs.flatMap((l) => l.scripts.map((s) => `${s.invoker}(${s.duration}ms)`)).join(', ') || 'none';
      console.log(
        `  ${r.toolName.padEnd(24)} call->resp=${String(r.cdp.invokeCallToRespondedMs).padStart(6)}ms inv->resp=${String(r.cdp.invokedToRespondedMs).padStart(6)}ms id=${r.cdp.invocationId?.slice(0, 8)} ET=${r.eventTimingCount} loafInvokers=[${invokers}] traceHasInvId=${r.devtoolsTimeline.invocationIdPresentInTrace}`
      );
    }
  } finally {
    if (ws) try { ws.close(); } catch {}
    try { proc.kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmpProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
