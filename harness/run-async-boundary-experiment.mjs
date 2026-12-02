/**
 * Chrome 158 WebMCP Async-Boundary & Concurrency LoAF Attribution Matrix (`npm run repro:async`)
 *
 * Tests exactly which JavaScript async boundaries preserve vs drop Blink's
 * `ToolExecuteCallback` LoAF script invoker during `document.modelContext.executeTool()`,
 * plus two concurrency / isolation cases:
 *   1. sync_execute                        - 120 ms CPU synchronously inside execute()
 *   2. promise_resolve_microtask           - await Promise.resolve(); 120 ms CPU
 *   3. queueMicrotask_cb                   - queueMicrotask(() => 120 ms CPU)
 *   4. setTimeout_callback_body            - setTimeout(() => 120 ms CPU, 40)
 *   5. await_setTimeout_continuation       - await sleep(40); 120 ms CPU
 *   6. scheduler_postTask                  - await scheduler.postTask(() => 120 ms CPU)
 *   7. message_channel                     - MessageChannel port1.onmessage -> 120 ms CPU
 *   8. request_animation_frame             - requestAnimationFrame(() => 120 ms CPU)
 *   9. overlap_unrelated_timer             - Tool A pending across 80 ms while unrelated page Timer B burns 120 ms
 *  10. overlap_cross_resolved_promise      - Tool A awaits deferred Promise resolved by external non-tool timer, then burns 120 ms
 *
 * Preserves ALL delivered Event Timing entries (including `interactionId === 0`)
 * and full LoAF `scripts[]` arrays.
 *
 * Writes:
 *   harness/results/async_boundary_experiment.json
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
const TRIALS = Number(process.env.ASYNC_TRIALS || 5);

if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}. Set CHROME_BIN to override.`);
}

const HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>WebMCP Async Boundary &amp; Concurrency Matrix</title></head>
<body>
<div id="out">ready</div>
<script>
function burnCpu(ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
}

window.__LOG__ = {
  events: [],
  loafs: [],
  activations: [],
};

new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    window.__LOG__.events.push({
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
    window.__LOG__.loafs.push({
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

let externalResolver = null;

if (document.modelContext) {
  document.modelContext.ontoolactivated = (ev) => {
    window.__LOG__.activations.push({
      toolName: ev?.toolName || null,
      eventTimeStamp: ev?.timeStamp ?? null,
      listenerNow: performance.now(),
    });
  };

  const register = (name, execute) => document.modelContext.registerTool({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    execute,
  });

  register('sync_execute', () => {
    burnCpu(120);
    document.getElementById('out').textContent = 'sync_execute';
    return { ok: true };
  });

  register('promise_resolve_microtask', async () => {
    await Promise.resolve();
    burnCpu(120);
    document.getElementById('out').textContent = 'promise_resolve_microtask';
    return { ok: true };
  });

  register('queueMicrotask_cb', () => new Promise((resolve) => {
    queueMicrotask(() => {
      burnCpu(120);
      document.getElementById('out').textContent = 'queueMicrotask_cb';
      resolve({ ok: true });
    });
  }));

  register('setTimeout_callback_body', () => new Promise((resolve) => {
    setTimeout(() => {
      burnCpu(120);
      document.getElementById('out').textContent = 'setTimeout_callback_body';
      resolve({ ok: true });
    }, 40);
  }));

  register('await_setTimeout_continuation', async () => {
    await new Promise((r) => setTimeout(r, 40));
    burnCpu(120);
    document.getElementById('out').textContent = 'await_setTimeout_continuation';
    return { ok: true };
  });

  register('scheduler_postTask', async () => {
    if (typeof scheduler === 'undefined' || typeof scheduler.postTask !== 'function') {
      return { ok: false, unsupported: true };
    }
    await scheduler.postTask(() => {
      burnCpu(120);
      document.getElementById('out').textContent = 'scheduler_postTask';
    }, { delay: 30 });
    return { ok: true };
  });

  register('message_channel', () => new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      burnCpu(120);
      document.getElementById('out').textContent = 'message_channel';
      ch.port1.close();
      ch.port2.close();
      resolve({ ok: true });
    };
    setTimeout(() => ch.port2.postMessage('go'), 20);
  }));

  register('request_animation_frame', () => new Promise((resolve) => {
    requestAnimationFrame(() => {
      burnCpu(120);
      document.getElementById('out').textContent = 'request_animation_frame';
      resolve({ ok: true });
    });
  }));

  register('overlap_tool_a_idle_wait', async () => {
    await new Promise((r) => setTimeout(r, 180));
    document.getElementById('out').textContent = 'overlap_tool_a_done';
    return { ok: true };
  });

  register('overlap_cross_resolved_promise', async () => {
    await new Promise((resolve) => {
      externalResolver = resolve;
    });
    burnCpu(120);
    document.getElementById('out').textContent = 'overlap_cross_resolved_promise';
    return { ok: true };
  });
}

window.__runCase = async (caseName) => {
  const evStart = window.__LOG__.events.length;
  const loafStart = window.__LOG__.loafs.length;
  const actStart = window.__LOG__.activations.length;

  const tools = await document.modelContext.getTools();
  const findTool = (n) => {
    const t = tools.find((x) => x.name === n);
    if (!t) throw new Error('Missing tool: ' + n);
    return t;
  };

  let unsupported = false;
  const invokeStart = performance.now();

  if (caseName === 'overlap_unrelated_timer') {
    // Schedule an unrelated page timer BEFORE starting Tool A so its task lineage
    // originates outside WebMCP while its execution overlaps Tool A's active window.
    const unrelatedDone = new Promise((resolve) => {
      setTimeout(function unrelatedPageTimer() {
        burnCpu(120);
        document.getElementById('out').textContent = 'unrelated_timer_ran';
        resolve();
      }, 25);
    });
    const toolPromise = document.modelContext.executeTool(findTool('overlap_tool_a_idle_wait'), {});
    await Promise.all([unrelatedDone, toolPromise]);
  } else if (caseName === 'overlap_cross_resolved_promise') {
    externalResolver = null;
    // Schedule an external non-tool timer to resolve the Promise awaited by Tool A.
    setTimeout(function externalNonToolResolver() {
      if (externalResolver) externalResolver('resolved-by-external-timer');
    }, 35);
    await document.modelContext.executeTool(findTool('overlap_cross_resolved_promise'), {});
  } else {
    const res = await document.modelContext.executeTool(findTool(caseName), {});
    if (res && typeof res === 'object' && res.unsupported) unsupported = true;
  }

  const invokeEnd = performance.now();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 90))));

  const deliveredEvents = window.__LOG__.events.slice(evStart);
  const positiveIdEvents = deliveredEvents.filter((e) => e.interactionId > 0);
  const loafs = window.__LOG__.loafs.slice(loafStart);
  const activations = window.__LOG__.activations.slice(actStart);
  const allInvokers = [...new Set(loafs.flatMap((l) => (l.scripts || []).map((s) => s.invoker).filter(Boolean)))];

  return {
    caseName,
    unsupported,
    durationWallMs: Math.round((invokeEnd - invokeStart) * 100) / 100,
    deliveredEventCount: deliveredEvents.length,
    positiveIdEventCount: positiveIdEvents.length,
    deliveredEvents,
    activationCount: activations.length,
    activations,
    loafCount: loafs.length,
    loafs,
    allInvokers,
    hasToolExecuteCallback: allInvokers.includes('ToolExecuteCallback'),
    maxLoafDurationMs: loafs.length ? Math.round(Math.max(...loafs.map((l) => l.duration)) * 100) / 100 : null,
    maxLoafBlockingMs: loafs.length ? Math.round(Math.max(...loafs.map((l) => l.blockingDuration)) * 100) / 100 : null,
  };
};
</script>
</body>
</html>`;

function median(nums) {
  const clean = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!clean.length) return null;
  return clean[Math.floor((clean.length - 1) / 2)];
}

const CASES = [
  'sync_execute',
  'promise_resolve_microtask',
  'queueMicrotask_cb',
  'setTimeout_callback_body',
  'await_setTimeout_continuation',
  'scheduler_postTask',
  'message_channel',
  'request_animation_frame',
  'overlap_unrelated_timer',
  'overlap_cross_resolved_promise',
];

const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const cdpPort = 9860 + Math.floor(Math.random() * 120);
const tmpProfile = `/tmp/chrome158-async-matrix-${cdpPort}`;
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
if (!wsUrl) throw new Error('Failed to connect to Chrome CDP for async boundary experiment');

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

try {
  await new Promise((r) => setTimeout(r, 500));
  const versionInfo = await send('Browser.getVersion', {});
  await send('WebMCP.enable', {});
  await new Promise((r) => setTimeout(r, 150));

  const capabilities = await evalJSON(`({
    supportedEntryTypes: PerformanceObserver.supportedEntryTypes || [],
    hasModelContext: Boolean(document.modelContext),
    hasSchedulerPostTask: typeof scheduler !== 'undefined' && typeof scheduler.postTask === 'function',
  })`);

  const results = {
    measuredAtUtc: new Date().toISOString(),
    browser: versionInfo.result,
    capabilities,
    flags: [
      '--enable-features=WebMCPTesting',
      '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
    ],
    trialsPerCase: TRIALS,
    cases: {},
  };

  console.log(`\nChrome: ${versionInfo.result.product} | Trials per case: ${TRIALS}`);
  console.log('| Case | Delivered ET | Positive ID ET | ToolExecuteCallback Preserved | Observed LoAF Invokers | Median LoAF (ms) | Median Blocking (ms) |');
  console.log('| --- | ---: | ---: | :---: | --- | ---: | ---: |');

  for (const c of CASES) {
    const runs = [];
    for (let i = 0; i < TRIALS; i++) {
      runs.push(await evalJSON(`window.__runCase(${JSON.stringify(c)})`));
    }
    const observedInvokers = [...new Set(runs.flatMap((r) => r.allInvokers))];
    const preservedCount = runs.filter((r) => r.hasToolExecuteCallback).length;
    const summary = {
      trials: runs.length,
      unsupported: runs.every((r) => r.unsupported),
      deliveredEventCountTotal: runs.reduce((a, r) => a + r.deliveredEventCount, 0),
      positiveIdEventCountTotal: runs.reduce((a, r) => a + r.positiveIdEventCount, 0),
      toolExecuteCallbackCount: preservedCount,
      preservesToolExecuteCallback: preservedCount > 0,
      observedLoafInvokers: observedInvokers,
      medianLoafDurationMs: median(runs.map((r) => r.maxLoafDurationMs)),
      medianLoafBlockingMs: median(runs.map((r) => r.maxLoafBlockingMs)),
    };
    results.cases[c] = { summary, runs };
    console.log(
      `| ${c} | ${summary.deliveredEventCountTotal} | ${summary.positiveIdEventCountTotal} | ${preservedCount}/${runs.length} | ${observedInvokers.join(', ') || 'none'} | ${summary.medianLoafDurationMs ?? 'null'} | ${summary.medianLoafBlockingMs ?? 'null'} |`,
    );
  }

  const outPath = path.join(RESULTS_DIR, 'async_boundary_experiment.json');
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
  console.log(`\nWrote async boundary experiment JSON to ${outPath}`);
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => proc.on('exit', r));
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  srv.close();
}
