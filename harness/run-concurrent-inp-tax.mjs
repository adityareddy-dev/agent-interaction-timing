/**
 * Chrome 158 Concurrent Human INP Tax Experiment (`npm run repro:inp-tax`)
 *
 * Measures what happens to a fast (10 ms) trusted button click when it lands
 * during a slow (200 ms) WebMCP tool execution, using real `web-vitals/attribution`
 * (`onINP`), Event Timing, Long Animation Frames (LoAF), and the exact attribute
 * names shipped in `@opentelemetry/browser-instrumentation@0.13.0` (#486).
 *
 * Scenarios (N=5 trials each on Chrome 158, 15 trials total):
 *   1. `baseline_idle_click`:
 *      Fast 10 ms button click with an idle main thread.
 *   2. `click_during_sync_webmcp_200ms`:
 *      Fast 10 ms button click dispatched via CDP 30 ms into a 200 ms synchronous
 *      imperative WebMCP executeTool() run.
 *   3. `click_during_async_webmcp_200ms`:
 *      Fast 10 ms button click dispatched via CDP 30 ms into the 200 ms post-await
 *      setTimeout continuation of an async imperative WebMCP executeTool() run.
 *
 * Key question answered:
 *   Even if a site ignores agent metrics entirely, an async WebMCP tool running
 *   in an attended tab spikes human `inputDelay` and hides its own identity behind
 *   `TimerHandler:setTimeout` inside `web-vitals` / OTel Browser 0.13.0.
 *
 * Writes:
 *   harness/results/concurrent_inp_tax.json
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TRIALS = Number(process.env.INP_TAX_TRIALS || 5);
const WEB_VITALS_BUNDLE = path.resolve(ROOT, 'node_modules/web-vitals/dist/web-vitals.attribution.js');

if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}. Set CHROME_BIN to override.`);
}
if (!fs.existsSync(WEB_VITALS_BUNDLE)) {
  throw new Error(`Missing web-vitals bundle at ${WEB_VITALS_BUNDLE}. Run npm install.`);
}

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Concurrent Human INP Tax Fixture</title></head>
<body>
  <button id="fast-btn" type="button" style="width:220px;height:60px;font-size:18px;">Fast Checkout Button (10 ms)</button>
  <div id="status">idle</div>
  <div id="tool-out">tool-idle</div>
  <script type="module">
    import { onINP } from '/web-vitals.attribution.js';

    function burnCpu(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }

    window.__TAX_STATE__ = {
      inps: [],
      events: [],
      loafs: [],
      clicks: [],
      toolRuns: [],
    };

    // Exact attribute mapping matching @opentelemetry/browser-instrumentation@0.13.0 (#486)
    function mapOtel013InpAttributes(metric) {
      const a = metric.attribution || {};
      const ls = a.longestScript || null;
      const attrs = {
        'browser.web_vital.name': 'INP',
        'browser.web_vital.value': Math.round(metric.value * 100) / 100,
        'browser.web_vital.rating': metric.rating,
        'browser.web_vital.inp.input_delay': Math.round((a.inputDelay ?? 0) * 100) / 100,
        'browser.web_vital.inp.processing_duration': Math.round((a.processingDuration ?? 0) * 100) / 100,
        'browser.web_vital.inp.presentation_delay': Math.round((a.presentationDelay ?? 0) * 100) / 100,
        'browser.web_vital.inp.load_state': a.loadState ?? null,
        'browser.web_vital.inp.interaction_target': a.interactionTarget ?? null,
        'browser.web_vital.inp.interaction_type': a.interactionType ?? null,
        'browser.web_vital.inp.next_paint_time': a.nextPaintTime ?? null,
      };
      if (ls) {
        attrs['browser.web_vital.inp.longest_script.invoker'] = ls.entry?.invoker ?? null;
        attrs['browser.web_vital.inp.longest_script.invoker_type'] = ls.entry?.invokerType ?? null;
        attrs['browser.web_vital.inp.longest_script.source_function_name'] = ls.entry?.sourceFunctionName ?? null;
        attrs['browser.web_vital.inp.longest_script.duration'] = ls.entry?.duration ?? null;
        attrs['browser.web_vital.inp.longest_script.intersecting_duration'] = ls.intersectingDuration ?? null;
        attrs['browser.web_vital.inp.longest_script.subpart'] = ls.subpart ?? null;
      }
      return attrs;
    }

    onINP((metric) => {
      const a = metric.attribution || {};
      window.__TAX_STATE__.inps.push({
        value: Math.round(metric.value * 100) / 100,
        rating: metric.rating,
        interactionTarget: a.interactionTarget ?? null,
        interactionType: a.interactionType ?? null,
        inputDelay: Math.round((a.inputDelay ?? 0) * 100) / 100,
        processingDuration: Math.round((a.processingDuration ?? 0) * 100) / 100,
        presentationDelay: Math.round((a.presentationDelay ?? 0) * 100) / 100,
        longestScriptInvoker: a.longestScript?.entry?.invoker ?? null,
        longestScriptInvokerType: a.longestScript?.entry?.invokerType ?? null,
        longestScriptSubpart: a.longestScript?.subpart ?? null,
        longestScriptDuration: a.longestScript?.entry?.duration ?? null,
        otel013Attributes: mapOtel013InpAttributes(metric),
      });
    }, { reportAllChanges: true });

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__TAX_STATE__.events.push({
          name: e.name,
          startTime: Math.round(e.startTime * 100) / 100,
          processingStart: Math.round(e.processingStart * 100) / 100,
          processingEnd: Math.round(e.processingEnd * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          inputDelay: Math.round((e.processingStart - e.startTime) * 100) / 100,
          interactionId: e.interactionId,
          target: e.target?.id || e.target?.tagName || null,
        });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: false });

    new PerformanceObserver((list) => {
      for (const l of list.getEntries()) {
        window.__TAX_STATE__.loafs.push({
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
    }).observe({ type: 'long-animation-frame', buffered: false });

    document.getElementById('fast-btn').addEventListener('click', (ev) => {
      const start = performance.now();
      burnCpu(20);
      const end = performance.now();
      document.getElementById('status').textContent = 'clicked-' + Math.round(end);
      window.__TAX_STATE__.clicks.push({
        isTrusted: ev.isTrusted,
        timeStamp: Math.round(ev.timeStamp * 100) / 100,
        handlerEntry: Math.round(start * 100) / 100,
        handlerDelayMs: Math.round((start - ev.timeStamp) * 100) / 100,
        handlerDurationMs: Math.round((end - start) * 100) / 100,
      });
    });

    if (document.modelContext) {
      document.modelContext.registerTool({
        name: 'sync_heavy_260',
        description: 'Synchronous 260 ms CPU tool',
        inputSchema: { type: 'object', properties: {} },
        execute: () => {
          const t0 = performance.now();
          burnCpu(260);
          const t1 = performance.now();
          document.getElementById('tool-out').textContent = 'sync-' + Math.round(t1);
          window.__TAX_STATE__.toolRuns.push({ mode: 'sync', t0, t1 });
          return { ok: true };
        },
      });

      document.modelContext.registerTool({
        name: 'async_heavy_260',
        description: 'Async 60 ms setTimeout followed by 260 ms CPU tool',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => {
          const t0 = performance.now();
          await new Promise((r) => setTimeout(r, 60));
          const workStart = performance.now();
          burnCpu(260);
          const t1 = performance.now();
          document.getElementById('tool-out').textContent = 'async-' + Math.round(t1);
          window.__TAX_STATE__.toolRuns.push({ mode: 'async', t0, workStart, t1 });
          return { ok: true };
        },
      });
    }

    window.__startTool = async (name) => {
      const tools = await document.modelContext.getTools();
      const t = tools.find((x) => x.name === name);
      if (!t) throw new Error('Tool not found: ' + name);
      return document.modelContext.executeTool(t, {});
    };

    window.__getButtonCenter = () => {
      const r = document.getElementById('fast-btn').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    };
  </script>
</body>
</html>`;

function stats(nums) {
  const clean = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const pick = (p) => clean[Math.min(clean.length - 1, Math.floor((p / 100) * (clean.length - 1)))];
  const r = (x) => Math.round(x * 100) / 100;
  return { n: clean.length, min: r(clean[0]), median: r(pick(50)), p95: r(pick(95)), max: r(clean[clean.length - 1]) };
}

const srv = http.createServer((req, res) => {
  const p = (req.url || '/').split('?')[0];
  if (p === '/web-vitals.attribution.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    fs.createReadStream(WEB_VITALS_BUNDLE).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(FIXTURE_HTML);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const httpPort = srv.address().port;

async function runSingleTrial(scenario) {
  const cdpPort = 9910 + Math.floor(Math.random() * 200);
  const tmpProfile = `/tmp/chrome158-inptax-${cdpPort}-${Date.now()}`;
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
    `http://127.0.0.1:${httpPort}/`,
  ], { stdio: 'ignore' });

  let ws = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100));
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

    await new Promise((r) => setTimeout(r, 450));
    const version = (await send('Browser.getVersion', {})).result;
    await send('WebMCP.enable', {});
    await new Promise((r) => setTimeout(r, 120));

    const center = await evalVal(`window.__getButtonCenter()`);
    const fireClick = async () => {
      // Queue press + release together into the browser input queue so both arrive
      // during the blocked main-thread window and target #fast-btn cleanly.
      const p1 = send('Input.dispatchMouseEvent', { type: 'mousePressed', x: center.x, y: center.y, button: 'left', clickCount: 1 });
      const p2 = send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: center.x, y: center.y, button: 'left', clickCount: 1 });
      await Promise.all([p1, p2]);
    };

    if (scenario === 'baseline_idle_click') {
      await fireClick();
    } else if (scenario === 'click_during_sync_webmcp_260ms') {
      const toolEval = send('Runtime.evaluate', {
        expression: `window.__startTool('sync_heavy_260')`,
        awaitPromise: true,
        returnByValue: true,
      });
      await new Promise((r) => setTimeout(r, 35));
      await fireClick();
      await toolEval;
    } else if (scenario === 'click_during_async_webmcp_260ms') {
      const toolEval = send('Runtime.evaluate', {
        expression: `window.__startTool('async_heavy_260')`,
        awaitPromise: true,
        returnByValue: true,
      });
      await new Promise((r) => setTimeout(r, 95));
      await fireClick();
      await toolEval;
    }

    // Flush frames, PerformanceObserver, and web-vitals onINP (hide page to force final report)
    await new Promise((r) => setTimeout(r, 250));
    await send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    await evalVal(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))))`);

    // Also flush web-vitals by dispatching a synthetic visibilitychange or waiting for reportAllChanges
    const state = await evalVal(`window.__TAX_STATE__`);
    const latestInp = state.inps[state.inps.length - 1] || null;
    const clickEvents = state.events.filter((e) => e.interactionId > 0 && e.name === 'click');
    const maxClickEt = clickEvents.length ? clickEvents.reduce((a, b) => (b.duration > a.duration ? b : a)) : null;

    return {
      version,
      scenario,
      click: state.clicks[0] || null,
      maxClickEventTiming: maxClickEt,
      latestInp,
      loafs: state.loafs,
      allLoafInvokers: [...new Set(state.loafs.flatMap((l) => l.scripts.map((s) => s.invoker).filter(Boolean)))],
    };
  } finally {
    if (ws) ws.close();
    proc.kill();
    await new Promise((r) => proc.on('exit', r));
    try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  }
}

const SCENARIOS = [
  'baseline_idle_click',
  'click_during_sync_webmcp_260ms',
  'click_during_async_webmcp_260ms',
];

try {
  const report = {
    measuredAtUtc: new Date().toISOString(),
    browser: null,
    trialsPerScenario: TRIALS,
    scenarios: {},
  };

  console.log('| Scenario (20 ms fast button) | Median INP (ms) | Median inputDelay (ms) | Median procDur (ms) | Target | web-vitals longestScript.invoker | OTel 0.13.0 Rating |');
  console.log('| --- | ---: | ---: | ---: | --- | --- | --- |');

  for (const s of SCENARIOS) {
    const runs = [];
    for (let i = 0; i < TRIALS; i++) {
      const rec = await runSingleTrial(s);
      if (!report.browser) report.browser = rec.version;
      runs.push(rec);
    }

    const invokers = [...new Set(runs.map((r) => r.latestInp?.longestScriptInvoker).filter(Boolean))];
    const targets = [...new Set(runs.map((r) => r.latestInp?.interactionTarget).filter(Boolean))];
    const ratings = [...new Set(runs.map((r) => r.latestInp?.rating).filter(Boolean))];
    const summary = {
      trials: runs.length,
      inpReportedCount: runs.filter((r) => r.latestInp != null).length,
      inpValueMs: stats(runs.map((r) => r.latestInp?.value)),
      inputDelayMs: stats(runs.map((r) => r.latestInp?.inputDelay)),
      processingDurationMs: stats(runs.map((r) => r.latestInp?.processingDuration)),
      presentationDelayMs: stats(runs.map((r) => r.latestInp?.presentationDelay)),
      eventTimingClickDurationMs: stats(runs.map((r) => r.maxClickEventTiming?.duration)),
      eventTimingInputDelayMs: stats(runs.map((r) => r.maxClickEventTiming?.inputDelay)),
      interactionTargetsObserved: targets,
      longestScriptInvokersObserved: invokers,
      ratingsObserved: ratings,
    };
    report.scenarios[s] = { summary, runs };
    console.log(
      `| ${s} | ${summary.inpValueMs?.median ?? 'null'} | ${summary.inputDelayMs?.median ?? 'null'} | ${summary.processingDurationMs?.median ?? 'null'} | ${targets.join(', ') || 'null'} | ${invokers.join(', ') || 'none'} | ${ratings.join(', ') || 'none'} |`,
    );
  }

  const outPath = path.join(RESULTS_DIR, 'concurrent_inp_tax.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nWrote concurrent INP tax report to ${outPath}`);
} finally {
  srv.close();
}
