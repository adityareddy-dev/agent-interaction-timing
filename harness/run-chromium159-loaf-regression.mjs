/**
 * Chrome 158 vs Chromium 159 ModelContext LoAF Regression Benchmark (`npm run repro:loaf-159`)
 *
 * Reproduces the Blink regression introduced by Chromium commit c4c0950cf8
 * (CL 8628070, Nov 3 2026: "WebMCP: Make ModelContextHost navigation-associated"):
 *   - Moving ModelContext to a navigation-associated Mojo receiver dispatches
 *     ModelContext::ExecuteScriptTool on ChannelAssociatedGroupController's
 *     proxy_task_runner_ instead of a frame-attributed task queue.
 *   - AnimationFrameTimingMonitor::OnMainThreadTaskCompleted receives
 *     LocalFrame* == nullptr (line numbers on Chromium main 4f7a0a5aee7f):
 *       1. Non-rendering executeTool() calls drop LoAF completely (line 505;
 *          528 on 159.0.8154.6) while longtask still fires via
 *          task_attributed_window_ (lines 434-447).
 *       2. DOM-updating executeTool() calls emit a ToolExecuteCallback LoAF
 *          (renderStart > 0) with blockingDuration == 0 (lines 472-474;
 *          493-496 on 159.0.8154.6).
 *   - Control: DevTools CDP WebMCP.invokeTool explicitly posts onto
 *     frame_->GetTaskRunner(TaskType::kInternalInspector) (local_frame_mojo_handler.cc:1072)
 *     and still emits full ToolExecuteCallback LoAFs with ~250 ms blockingDuration.
 *
 * Writes: harness/results/chromium159_loaf_regression.json
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const DEFAULT_PLAYWRIGHT_CHROMIUM_159 = path.join(
  os.homedir(),
  'Library',
  'Caches',
  'ms-playwright',
  'chromium-1255',
  'chrome-mac-arm64',
  'Google Chrome for Testing.app',
  'Contents',
  'MacOS',
  'Google Chrome for Testing'
);
const CHROME158 =
  process.env.CHROME158_BIN ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHROMIUM159 =
  process.env.CHROMIUM159_BIN ||
  (fs.existsSync(DEFAULT_PLAYWRIGHT_CHROMIUM_159)
    ? DEFAULT_PLAYWRIGHT_CHROMIUM_159
    : chromium.executablePath());
const TRIALS = Number(process.env.LOAF159_TRIALS || 5);
const FLAGS = [
  '--enable-features=WebMCPTesting',
  '--enable-experimental-web-platform-features',
];

for (const [label, bin] of [
  ['CHROME158_BIN', CHROME158],
  ['CHROMIUM159_BIN', CHROMIUM159],
]) {
  if (!fs.existsSync(bin)) {
    throw new Error(`Missing browser binary for ${label}: ${bin}`);
  }
}

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Chromium 159 ModelContext LoAF Regression Repro</title></head>
<body>
  <div id="out">idle</div>
  <script>
    window.__OBS = { loafs: [], longtasks: [] };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__OBS.loafs.push({
          startTime: Math.round(e.startTime * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          blockingDuration: Math.round(e.blockingDuration * 100) / 100,
          renderStart: Math.round(e.renderStart * 100) / 100,
          scripts: (e.scripts || []).map((s) => ({
            invoker: s.invoker,
            invokerType: s.invokerType,
            sourceFunctionName: s.sourceFunctionName,
            duration: Math.round(s.duration * 100) / 100,
          })),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__OBS.longtasks.push({
          startTime: Math.round(e.startTime * 100) / 100,
          duration: Math.round(e.duration * 100) / 100,
          name: e.name,
        });
      }
    }).observe({ type: 'longtask', buffered: true });

    function burn(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }

    if (document.modelContext) {
      document.modelContext.registerTool({
        name: 't_nodom_300',
        description: 'Pure 300 ms synchronous busy wait with no DOM update',
        inputSchema: { type: 'object', properties: {} },
        execute: () => {
          burn(300);
          return { ok: true };
        },
      });
      document.modelContext.registerTool({
        name: 't_dom_300',
        description: '300 ms synchronous busy wait plus DOM text update',
        inputSchema: { type: 'object', properties: {} },
        execute: () => {
          burn(300);
          document.getElementById('out').textContent = 'dom-' + Math.round(performance.now());
          return { ok: true };
        },
      });
    }

    window.__runExecuteTool = async (name) => {
      const tools = await document.modelContext.getTools();
      const t = tools.find((x) => x.name === name);
      if (!t) throw new Error('Tool not found: ' + name);
      return document.modelContext.executeTool(t, {});
    };

    window.__runTimerControl = () =>
      new Promise((resolve) => {
        setTimeout(() => {
          burn(300);
          resolve({ ok: true });
        }, 20);
      });
  </script>
</body>
</html>`;

function stats(nums) {
  const clean = nums.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const pick = (p) => clean[Math.min(clean.length - 1, Math.floor((p / 100) * (clean.length - 1)))];
  const r = (x) => Math.round(x * 100) / 100;
  return { n: clean.length, min: r(clean[0]), median: r(pick(50)), max: r(clean[clean.length - 1]) };
}

const CASES = [
  'executeTool_nodom_300ms',
  'executeTool_dom_300ms',
  'cdp_invokeTool_nodom_300ms',
  'cdp_invokeTool_dom_300ms',
  'control_setTimeout_nodom_300ms',
];

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(FIXTURE_HTML);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

async function runBrowser(label, executablePath) {
  const browser = await chromium.launch({ headless: true, executablePath, args: FLAGS });
  const version = browser.version();
  const byCase = {};
  try {
    for (const c of CASES) {
      const trials = [];
      for (let i = 0; i < TRIALS; i++) {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
        const page = await ctx.newPage();
        const cdp = await ctx.newCDPSession(page);
        const cdpTools = [];
        cdp.on('WebMCP.toolsAdded', (ev) => cdpTools.push(...(ev.tools || [])));
        await cdp.send('WebMCP.enable');

        await page.goto(url, { waitUntil: 'load' });
        await page.waitForTimeout(350);
        const preLoaf = await page.evaluate(() => window.__OBS.loafs.length);
        const preLt = await page.evaluate(() => window.__OBS.longtasks.length);

        if (c === 'executeTool_nodom_300ms') {
          await page.evaluate(() => window.__runExecuteTool('t_nodom_300'));
        } else if (c === 'executeTool_dom_300ms') {
          await page.evaluate(() => window.__runExecuteTool('t_dom_300'));
        } else if (c === 'cdp_invokeTool_nodom_300ms' || c === 'cdp_invokeTool_dom_300ms') {
          const toolName = c === 'cdp_invokeTool_nodom_300ms' ? 't_nodom_300' : 't_dom_300';
          const tool = cdpTools.find((t) => t.name === toolName);
          if (!tool) throw new Error(`CDP tool missing: ${toolName}`);
          await cdp.send('WebMCP.invokeTool', { frameId: tool.frameId, toolName: tool.name, input: {} });
          await page.waitForTimeout(400);
        } else if (c === 'control_setTimeout_nodom_300ms') {
          await page.evaluate(() => window.__runTimerControl());
        }

        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200)))));
        const obs = await page.evaluate(
          ({ preLoaf, preLt }) => ({
            loafs: window.__OBS.loafs.slice(preLoaf),
            longtasks: window.__OBS.longtasks.slice(preLt),
          }),
          { preLoaf, preLt },
        );
        await ctx.close();

        const targetInvoker = c.startsWith('control_') ? 'TimerHandler:setTimeout' : 'ToolExecuteCallback';
        const matchingLoaf = obs.loafs.find((l) => l.scripts.some((s) => s.invoker === targetInvoker)) || null;
        trials.push({
          trial: i + 1,
          longtaskCount: obs.longtasks.length,
          maxLongtaskMs: obs.longtasks.length ? Math.max(...obs.longtasks.map((t) => t.duration)) : null,
          loafCount: obs.loafs.length,
          matchingLoaf,
          rawLoafs: obs.loafs,
        });
      }

      const loafHits = trials.filter((t) => t.matchingLoaf != null).length;
      const blockingPositiveHits = trials.filter((t) => (t.matchingLoaf?.blockingDuration ?? 0) > 0).length;
      const longtaskHits = trials.filter((t) => t.longtaskCount > 0).length;
      byCase[c] = {
        summary: {
          trials: trials.length,
          longtaskHits,
          loafHits,
          blockingPositiveHits,
          longtaskMs: stats(trials.map((t) => t.maxLongtaskMs)),
          loafDurationMs: stats(trials.map((t) => t.matchingLoaf?.duration)),
          blockingDurationMs: stats(trials.map((t) => t.matchingLoaf?.blockingDuration)),
          renderStartMs: stats(trials.map((t) => t.matchingLoaf?.renderStart)),
        },
        trials,
      };
    }
  } finally {
    await browser.close();
  }
  return { label, version, cases: byCase };
}

try {
  const report = {
    measuredAtUtc: new Date().toISOString(),
    flags: FLAGS,
    trialsPerCase: TRIALS,
    browsers: {},
  };

  for (const [key, bin] of [
    ['chrome158', CHROME158],
    ['chromium159', CHROMIUM159],
  ]) {
    report.browsers[key] = await runBrowser(key, bin);
  }

  console.log('| Case (300 ms CPU, N=' + TRIALS + ') | Browser | LongTask hits | LoAF hits | Median LoAF (ms) | Median blockingDuration (ms) | blockingDuration > 0 | Median renderStart (ms) |');
  console.log('| --- | --- | :---: | :---: | ---: | ---: | :---: | ---: |');
  for (const c of CASES) {
    for (const key of ['chrome158', 'chromium159']) {
      const b = report.browsers[key];
      const s = b.cases[c].summary;
      console.log(
        `| ${c} | ${b.version} | ${s.longtaskHits}/${s.trials} | ${s.loafHits}/${s.trials} | ${s.loafDurationMs?.median ?? 'none'} | ${s.blockingDurationMs?.median ?? 'none'} | ${s.blockingPositiveHits}/${s.trials} | ${s.renderStartMs?.median ?? 'none'} |`,
      );
    }
  }

  const outPath = path.join(RESULTS_DIR, 'chromium159_loaf_regression.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nWrote Chromium 159 LoAF regression report to ${outPath}`);
} finally {
  server.close();
}
