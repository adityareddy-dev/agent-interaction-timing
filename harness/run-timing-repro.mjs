/**
 * Chrome 158 WebMCP `ontoolactivated` & LoAF Phase Timing Repro (`npm run repro`)
 *
 * Compares 3 WebMCP execution paths across N=20 trials each on a single
 * monotonic `performance.now()` clock:
 *   1. `executeTool_sync_200ms`: imperative executeTool() with 200 ms synchronous CPU work
 *   2. `executeTool_async_100ms_await_100ms_cpu`: imperative executeTool() with 100 ms async await + 100 ms sync CPU
 *   3. `declarative_toolautosubmit_195ms`: declarative <form toolname toolautosubmit> with 195 ms sync submit work
 *
 * Exports ALL delivered Event Timing entries (including `interactionId === 0`),
 * full LoAF `scripts[]` arrays, observer capability metadata, and per-trial +
 * summary JSON to:
 *   harness/results/ontoolactivated_timing_experiment.json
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
const TRIALS = Number(process.env.TRIALS || 20);

if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}. Set CHROME_BIN to override.`);
}

const REPRO_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>WebMCP ontoolactivated Timing Repro</title></head>
<body>
<form id="decl-form" toolname="decl_sync_195" tooldescription="Declarative form timing repro" toolautosubmit>
  <input name="code" value="REPRO" />
  <button type="submit">Submit</button>
</form>
<div id="out"></div>
<script>
function burnCpu(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
}

window.__REPRO_LOG__ = {
  eventTiming: [],
  loafs: [],
  toolActivatedEvents: [],
  handlerTrace: null,
};

new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    window.__REPRO_LOG__.eventTiming.push({
      name: e.name,
      startTime: e.startTime,
      duration: e.duration,
      interactionId: e.interactionId,
      targetId: e.target?.id || e.target?.tagName || null,
    });
  }
}).observe({ type: 'event', buffered: false, durationThreshold: 16 });

new PerformanceObserver((list) => {
  for (const l of list.getEntries()) {
    window.__REPRO_LOG__.loafs.push({
      startTime: l.startTime,
      duration: l.duration,
      blockingDuration: l.blockingDuration,
      scripts: (l.scripts || []).map((s) => ({
        invoker: s.invoker,
        invokerType: s.invokerType,
        sourceFunctionName: s.sourceFunctionName,
        startTime: s.startTime,
        executionStart: s.executionStart,
        duration: s.duration,
      })),
    });
  }
}).observe({ type: 'long-animation-frame', buffered: false });

if (document.modelContext) {
  document.modelContext.ontoolactivated = (ev) => {
    window.__REPRO_LOG__.toolActivatedEvents.push({
      toolName: ev?.toolName || null,
      eventTimeStamp: ev?.timeStamp ?? null,
      listenerEntryNow: performance.now(),
    });
  };

  document.modelContext.registerTool({
    name: 'imp_sync_200',
    description: 'Synchronous 200 ms CPU tool',
    inputSchema: { type: 'object', properties: {} },
    execute: () => {
      const handlerEntry = performance.now();
      burnCpu(200);
      const handlerSyncReturn = performance.now();
      document.getElementById('out').textContent = 'sync-' + Math.round(handlerSyncReturn);
      window.__REPRO_LOG__.handlerTrace = {
        handlerEntry,
        handlerSyncReturn,
        handlerAsyncResolve: null,
      };
      return { ok: true };
    },
  });

  document.modelContext.registerTool({
    name: 'imp_async_100_100',
    description: 'Async 100 ms await then 100 ms sync CPU tool',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const handlerEntry = performance.now();
      const trace = {
        handlerEntry,
        handlerSyncReturn: null,
        handlerAfterAwait: null,
        handlerAsyncResolve: null,
      };
      window.__REPRO_LOG__.handlerTrace = trace;
      const p = new Promise((r) => setTimeout(r, 100));
      trace.handlerSyncReturn = performance.now();
      await p;
      trace.handlerAfterAwait = performance.now();
      burnCpu(100);
      trace.handlerAsyncResolve = performance.now();
      document.getElementById('out').textContent = 'async-' + Math.round(trace.handlerAsyncResolve);
      return { ok: true };
    },
  });
}

document.getElementById('decl-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const handlerEntry = performance.now();
  burnCpu(195);
  const handlerSyncReturn = performance.now();
  document.getElementById('out').textContent = 'decl-' + Math.round(handlerSyncReturn);
  window.__REPRO_LOG__.handlerTrace = {
    handlerEntry,
    handlerSyncReturn,
    handlerAsyncResolve: null,
    submitEventTimeStamp: ev.timeStamp,
    submitIsTrusted: ev.isTrusted,
    submitAgentInvoked: ev.agentInvoked,
  };
  if (typeof ev.respondWith === 'function') {
    ev.respondWith(Promise.resolve({ ok: true }));
  }
});

window.__runVariant = async (variant) => {
  const etStart = window.__REPRO_LOG__.eventTiming.length;
  const loafStart = window.__REPRO_LOG__.loafs.length;
  const actStart = window.__REPRO_LOG__.toolActivatedEvents.length;
  window.__REPRO_LOG__.handlerTrace = null;

  const tools = await document.modelContext.getTools();
  const findTool = (name) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error('Tool not registered: ' + name + ' (available: ' + tools.map((x) => x.name).join(',') + ')');
    return t;
  };

  const invokeStart = performance.now();
  let invokePromiseResolved = null;
  if (variant === 'executeTool_sync_200ms') {
    await document.modelContext.executeTool(findTool('imp_sync_200'), {});
    invokePromiseResolved = performance.now();
  } else if (variant === 'executeTool_async_100ms_await_100ms_cpu') {
    await document.modelContext.executeTool(findTool('imp_async_100_100'), {});
    invokePromiseResolved = performance.now();
  } else if (variant === 'declarative_toolautosubmit_195ms') {
    await document.modelContext.executeTool(findTool('decl_sync_195'), { code: 'REPRO' });
    invokePromiseResolved = performance.now();
  }

  // Wait for PerformanceObserver delivery and frame presentation
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))));

  const deliveredEventTiming = window.__REPRO_LOG__.eventTiming.slice(etStart);
  const positiveIdEventTiming = deliveredEventTiming.filter((e) => e.interactionId > 0);
  const newLoafs = window.__REPRO_LOG__.loafs.slice(loafStart);
  const newActs = window.__REPRO_LOG__.toolActivatedEvents.slice(actStart);
  const act = newActs[0] || null;
  const ht = window.__REPRO_LOG__.handlerTrace || {};
  const primaryLoaf = newLoafs[0] || null;
  const lastLoaf = newLoafs[newLoafs.length - 1] || null;

  return {
    invokeStart,
    invokePromiseResolved,
    handlerEntry: ht.handlerEntry ?? null,
    handlerSyncReturn: ht.handlerSyncReturn ?? null,
    handlerAfterAwait: ht.handlerAfterAwait ?? null,
    handlerAsyncResolve: ht.handlerAsyncResolve ?? null,
    submitIsTrusted: ht.submitIsTrusted ?? null,
    submitAgentInvoked: ht.submitAgentInvoked ?? null,
    toolActivatedFired: Boolean(act),
    toolActivatedEventTimeStamp: act ? act.eventTimeStamp : null,
    toolActivatedListenerNow: act ? act.listenerEntryNow : null,
    deliveredEventTimingCount: deliveredEventTiming.length,
    deliveredEventTiming,
    eventTimingCount: positiveIdEventTiming.length,
    interactionId: positiveIdEventTiming[0]?.interactionId ?? 0,
    loafCount: newLoafs.length,
    loafs: newLoafs,
    firstLoafStart: primaryLoaf ? primaryLoaf.startTime : null,
    firstLoafDuration: primaryLoaf ? primaryLoaf.duration : null,
    firstLoafBlocking: primaryLoaf ? primaryLoaf.blockingDuration : null,
    firstLoafInvoker: primaryLoaf?.scripts?.[0]?.invoker ?? null,
    lastLoafDuration: lastLoaf ? lastLoaf.duration : null,
    lastLoafInvoker: lastLoaf?.scripts?.[0]?.invoker ?? null,
  };
};
</script>
</body>
</html>`;

function stats(vals) {
  const clean = vals.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const pick = (p) => clean[Math.min(clean.length - 1, Math.floor((p / 100) * (clean.length - 1)))];
  const r = (x) => Math.round(x * 100) / 100;
  return {
    n: clean.length,
    min: r(clean[0]),
    median: r(pick(50)),
    p95: r(pick(95)),
    max: r(clean[clean.length - 1]),
  };
}

const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(REPRO_HTML);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const cdpPort = 9810 + Math.floor(Math.random() * 140);
const tmpProfile = `/tmp/chrome158-repro-${cdpPort}`;
fs.rmSync(tmpProfile, { recursive: true, force: true });

const proc = spawn(CHROME, [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1024,768',
  `--user-data-dir=${tmpProfile}`,
  `--remote-debugging-port=${cdpPort}`,
  '--enable-features=WebMCPTesting',
  '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
  `http://127.0.0.1:${port}/`,
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 50; i++) {
  await new Promise((r) => setTimeout(r, 120));
  try {
    const list = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${cdpPort}/json`, (res) => {
        let d = '';
        res.on('data', (c) => d += c);
        res.on('end', () => resolve(JSON.parse(d)));
      }).on('error', reject);
    });
    const page = list.find((t) => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch {}
}
if (!wsUrl) throw new Error('Failed to connect to Chrome CDP for timing repro');

const ws = new WebSocket(wsUrl);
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

const evalJSON = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) {
    throw new Error(`Eval error: ${JSON.stringify(r.result.exceptionDetails)}`);
  }
  return r.result?.result?.value;
};

const VARIANTS = [
  'executeTool_sync_200ms',
  'executeTool_async_100ms_await_100ms_cpu',
  'declarative_toolautosubmit_195ms',
];

try {
  await new Promise((r) => setTimeout(r, 500));
  const versionInfo = await send('Browser.getVersion', {});
  await send('WebMCP.enable', {});
  await new Promise((r) => setTimeout(r, 150));

  const observerConfig = await evalJSON(`({
    supportedEntryTypes: PerformanceObserver.supportedEntryTypes || [],
    eventDurationThresholdMs: 16,
    eventBuffered: false,
    loafBuffered: false,
    hasModelContext: Boolean(document.modelContext),
  })`);

  const output = {
    measuredAtUtc: new Date().toISOString(),
    browser: versionInfo.result,
    observerConfig,
    flags: [
      '--enable-features=WebMCPTesting',
      '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
    ],
    trialsPerVariant: TRIALS,
    variants: {},
  };

  for (const variant of VARIANTS) {
    const runs = [];
    for (let i = 0; i < TRIALS; i++) {
      const rec = await evalJSON(`window.__runVariant(${JSON.stringify(variant)})`);
      runs.push(rec);
    }

    const deltas = {
      handlerEntryFromInvokeMs: runs.map((x) => x.handlerEntry != null ? x.handlerEntry - x.invokeStart : null),
      handlerSyncReturnFromInvokeMs: runs.map((x) => x.handlerSyncReturn != null ? x.handlerSyncReturn - x.invokeStart : null),
      handlerAsyncResolveFromInvokeMs: runs.map((x) => x.handlerAsyncResolve != null ? x.handlerAsyncResolve - x.invokeStart : null),
      invokePromiseResolvedFromInvokeMs: runs.map((x) => x.invokePromiseResolved != null ? x.invokePromiseResolved - x.invokeStart : null),
      toolActivatedTsFromInvokeMs: runs.map((x) => x.toolActivatedEventTimeStamp != null ? x.toolActivatedEventTimeStamp - x.invokeStart : null),
      toolActivatedListenerFromInvokeMs: runs.map((x) => x.toolActivatedListenerNow != null ? x.toolActivatedListenerNow - x.invokeStart : null),
      toolActivatedListenerFromHandlerEntryMs: runs.map((x) => (x.toolActivatedListenerNow != null && x.handlerEntry != null) ? x.toolActivatedListenerNow - x.handlerEntry : null),
      toolActivatedListenerFromSyncReturnMs: runs.map((x) => (x.toolActivatedListenerNow != null && x.handlerSyncReturn != null) ? x.toolActivatedListenerNow - x.handlerSyncReturn : null),
      toolActivatedListenerFromAsyncResolveMs: runs.map((x) => (x.toolActivatedListenerNow != null && x.handlerAsyncResolve != null) ? x.toolActivatedListenerNow - x.handlerAsyncResolve : null),
      firstLoafDurationMs: runs.map((x) => x.firstLoafDuration),
      firstLoafBlockingMs: runs.map((x) => x.firstLoafBlocking),
    };

    const allLoafInvokersObserved = [
      ...new Set(
        runs.flatMap((r) => (r.loafs || []).flatMap((l) => (l.scripts || []).map((s) => s.invoker).filter(Boolean))),
      ),
    ];

    const summary = {
      trials: runs.length,
      deliveredEventTimingEntriesTotal: runs.reduce((a, x) => a + x.deliveredEventTimingCount, 0),
      trialsWithDeliveredEventTiming: runs.filter((x) => x.deliveredEventTimingCount > 0).length,
      eventTimingEntriesTotal: runs.reduce((a, x) => a + x.eventTimingCount, 0),
      trialsWithPositiveInteractionId: runs.filter((x) => x.eventTimingCount > 0).length,
      toolActivatedFiredCount: runs.filter((x) => x.toolActivatedFired).length,
      loafInvokersObserved: [...new Set(runs.map((x) => x.firstLoafInvoker).filter(Boolean))],
      allLoafInvokersObserved,
      submitAgentInvokedTrueCount: runs.filter((x) => x.submitAgentInvoked === true).length,
      intervals: Object.fromEntries(Object.entries(deltas).map(([k, v]) => [k, stats(v)])),
    };

    output.variants[variant] = { summary, runs };
    console.log(`\n=== ${variant} (n=${runs.length}) ===`);
    console.log(JSON.stringify(summary, null, 2));
  }

  const outPath = path.join(RESULTS_DIR, 'ontoolactivated_timing_experiment.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  console.log(`\nWrote timing repro JSON to ${outPath}`);
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => proc.on('exit', r));
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  srv.close();
}
