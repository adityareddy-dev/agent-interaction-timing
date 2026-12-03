/**
 * Chromium 159 `document.modelContext.waitForToolsUntil()` Lifecycle Benchmark
 * (`npm run repro:wait-for-tools`)
 *
 * Separates all three WebMCP SPA readiness layers on live Chromium 159.0.8154.6
 * (`--enable-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil`):
 *   1. Tool discovery (`waitForToolsUntil()` + `getTools()` + CDP `WebMCP.toolsAdded`)
 *      during 2-wave post-load hydration.
 *   2. SPA route-transition handoff (`search_flights` -> `list_flights`, mirroring
 *      GoogleChromeLabs/webmcp-tools#683 and webmachinelearning/webmcp#402/#328):
 *      measures `waitForToolsUntil()` during route transition, `ontoolactivated`
 *      vs async resolve, Event Timing entries (0), and immediate vs paint-settled
 *      `list_flights` results.
 *   3. Promise lifecycle semantics: rejected holds settle cleanly without warning,
 *      while an unsettled hold triggers Blink's exact 10-second `waitForToolsUntil()`
 *      console warning (`kWaitForToolsWarningDelay`), proving live feature activation.
 *
 * Writes: harness/results/wait_for_tools_until_benchmark.json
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
const CHROMIUM159 =
  process.env.CHROMIUM159_BIN ||
  (fs.existsSync(DEFAULT_PLAYWRIGHT_CHROMIUM_159)
    ? DEFAULT_PLAYWRIGHT_CHROMIUM_159
    : chromium.executablePath());
const TRIALS = Number(process.env.WAIT_TOOLS_TRIALS || 5);
const FLAGS = [
  '--enable-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil',
  '--enable-experimental-web-platform-features',
];

if (!fs.existsSync(CHROMIUM159)) {
  throw new Error(`Missing Chromium 159 binary: ${CHROMIUM159}`);
}

const HYDRATION_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>waitForToolsUntil 2-Wave Hydration Fixture</title>
  <script>
    window.__STATE = {
      hasWaitForToolsUntil: Boolean(document.modelContext && typeof document.modelContext.waitForToolsUntil === 'function'),
      snapshots: [],
      holdResolvedAtMs: null,
      dclAtMs: null,
      loadAtMs: null,
    };
    let resolveHold;
    const holdPromise = new Promise((r) => { resolveHold = r; });
    if (window.__STATE.hasWaitForToolsUntil) {
      document.modelContext.waitForToolsUntil(holdPromise);
    }

    async function snap(label) {
      const t = Math.round(performance.now() * 100) / 100;
      const tools = document.modelContext ? await document.modelContext.getTools() : [];
      window.__STATE.snapshots.push({
        label,
        timeMs: t,
        toolCount: tools.length,
        toolNames: tools.map((x) => x.name).sort(),
      });
    }

    document.addEventListener('DOMContentLoaded', () => {
      window.__STATE.dclAtMs = Math.round(performance.now() * 100) / 100;
      snap('domcontentloaded');
    });

    window.addEventListener('load', () => {
      window.__STATE.loadAtMs = Math.round(performance.now() * 100) / 100;
      snap('load');

      // Wave 1: global tools (+150 ms after load)
      setTimeout(async () => {
        for (const name of ['global_help', 'global_nav']) {
          document.modelContext.registerTool({
            name,
            description: 'Global tool ' + name,
            inputSchema: { type: 'object', properties: {} },
            execute: () => ({ ok: true, tool: name }),
          });
        }
        await snap('during_hold_after_wave1');
      }, 150);

      // Wave 2: page-specific tools (+360 ms after load), then settle hold
      setTimeout(async () => {
        for (const name of ['page_calc', 'page_quote', 'page_export']) {
          document.modelContext.registerTool({
            name,
            description: 'Page tool ' + name,
            inputSchema: { type: 'object', properties: {} },
            execute: () => ({ ok: true, tool: name }),
          });
        }
        resolveHold();
        window.__STATE.holdResolvedAtMs = Math.round(performance.now() * 100) / 100;
        await snap('after_hold_settled');
      }, 360);
    });
  </script>
</head>
<body><h1>Hydration Fixture</h1></body>
</html>`;

const SPA_ROUTE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>waitForToolsUntil SPA Transition Fixture</title></head>
<body>
  <div id="route">/</div>
  <div id="results" data-request-id="" style="display:none"></div>
  <script>
    window.__SPA = {
      events: [],
      activations: [],
      route: '/',
      flights: [],
      toolMidHoldSnapshot: null,
      immediateListFlightsResult: null,
      settledListFlightsResult: null,
      searchResolvedAtMs: null,
      routeToolsReadyAtMs: null,
      uiPaintedAtMs: null,
    };

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__SPA.events.push({ name: e.name, interactionId: e.interactionId, duration: e.duration });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });

    const mc = document.modelContext;
    mc.ontoolactivated = (ev) => {
      window.__SPA.activations.push({
        toolName: ev?.toolName ?? null,
        timeMs: Math.round(performance.now() * 100) / 100,
      });
    };

    const listToolDef = {
      name: 'list_flights',
      description: 'Read currently rendered flights from the results view',
      inputSchema: { type: 'object', properties: {} },
      execute: () => {
        const container = document.getElementById('results');
        const visible = typeof container.checkVisibility === 'function'
          ? container.checkVisibility()
          : container.style.display !== 'none';
        const items = visible ? container.querySelectorAll('.flight-row').length : 0;
        return { visible, count: items, requestId: container.dataset.requestId || null };
      },
    };

    mc.registerTool({
      name: 'search_flights',
      description: 'Navigate to /results and populate flights asynchronously',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => {
        let resolveRouteHold;
        const routeHold = new Promise((r) => { resolveRouteHold = r; });
        mc.waitForToolsUntil(routeHold);

        // Snapshot getTools() while routeHold is pending (before /results tools register)
        setTimeout(async () => {
          const midTools = await mc.getTools();
          window.__SPA.toolMidHoldSnapshot = {
            timeMs: Math.round(performance.now() * 100) / 100,
            names: midTools.map((t) => t.name).sort(),
          };
        }, 35);

        // Register results tool at +90 ms and settle waitForToolsUntil
        await new Promise((r) => setTimeout(r, 90));
        window.__SPA.route = '/results';
        document.getElementById('route').textContent = '/results';
        mc.registerTool(listToolDef);
        resolveRouteHold();
        window.__SPA.routeToolsReadyAtMs = Math.round(performance.now() * 100) / 100;

        // Simulate React effect fetching + painting DOM results 90 ms AFTER tool registration
        setTimeout(() => {
          const container = document.getElementById('results');
          container.dataset.requestId = 'req-42';
          container.innerHTML = Array.from({ length: 12 }, (_, i) => '<div class="flight-row">FL-' + (i + 1) + '</div>').join('');
          container.style.display = 'block';
          requestAnimationFrame(() => requestAnimationFrame(() => {
            window.__SPA.uiPaintedAtMs = Math.round(performance.now() * 100) / 100;
          }));
        }, 90);

        return { ok: true, navigatedTo: '/results' };
      },
    });

    window.__runTransition = async () => {
      const execByName = async (name) => {
        const tools = await mc.getTools();
        const t = tools.find((x) => x.name === name);
        if (!t) throw new Error('Missing tool: ' + name);
        const raw = await mc.executeTool(t, {});
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
      };
      await execByName('search_flights');
      window.__SPA.searchResolvedAtMs = Math.round(performance.now() * 100) / 100;
      // Immediate agent follow-up right after search_flights resolves & waitForToolsUntil settled
      window.__SPA.immediateListFlightsResult = await execByName('list_flights');
      // Wait for DOM commit + double-rAF paint
      await new Promise((resolve) => {
        const check = () => {
          if (window.__SPA.uiPaintedAtMs !== null) resolve();
          else setTimeout(check, 15);
        };
        check();
      });
      window.__SPA.settledListFlightsResult = await execByName('list_flights');
      return window.__SPA;
    };
  </script>
</body>
</html>`;

const WARNING_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>waitForToolsUntil Promise Semantics Fixture</title></head>
<body>
  <script>
    window.__startRejectedHold = () => {
      const p = new Promise((_, reject) => setTimeout(() => reject(new Error('expected-fail')), 60));
      p.catch(() => {});
      document.modelContext.waitForToolsUntil(p);
    };
    window.__startUnsettledHold = () => {
      document.modelContext.waitForToolsUntil(new Promise(() => {}));
    };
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

const server = http.createServer((req, res) => {
  const p = (req.url || '/').split('?')[0];
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (p === '/spa') return res.end(SPA_ROUTE_HTML);
  if (p === '/warn') return res.end(WARNING_HTML);
  res.end(HYDRATION_HTML);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: true, executablePath: CHROMIUM159, args: FLAGS });
try {
  const version = browser.version();

  // 1. Two-wave hydration with inline head waitForToolsUntil() stub
  const hydrationRuns = [];
  for (let i = 0; i < TRIALS; i++) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    const warnings = [];
    const cdpToolWaves = [];
    page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
    const navStart = performance.now();
    cdp.on('WebMCP.toolsAdded', (ev) => {
      cdpToolWaves.push({
        elapsedMs: Math.round((performance.now() - navStart) * 100) / 100,
        names: (ev.tools || []).map((t) => t.name).sort(),
      });
    });
    await cdp.send('WebMCP.enable');
    await page.goto(`${base}/`, { waitUntil: 'load' });
    await page.waitForTimeout(550);
    const state = await page.evaluate(() => window.__STATE);
    await ctx.close();
    hydrationRuns.push({ trial: i + 1, state, cdpToolWaves, warnings });
  }

  // 2. SPA transition: waitForToolsUntil() settles before DOM results paint
  const spaRuns = [];
  for (let i = 0; i < TRIALS; i++) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${base}/spa`, { waitUntil: 'load' });
    await page.waitForTimeout(200);
    const spa = await page.evaluate(() => window.__runTransition());
    await page.waitForTimeout(150);
    const finalEvents = await page.evaluate(() => window.__SPA.events);
    await ctx.close();
    const searchAct = spa.activations.find((a) => a.toolName === 'search_flights') || null;
    spaRuns.push({
      trial: i + 1,
      toolMidHoldSnapshot: spa.toolMidHoldSnapshot,
      routeToolsReadyAtMs: spa.routeToolsReadyAtMs,
      searchResolvedAtMs: spa.searchResolvedAtMs,
      uiPaintedAtMs: spa.uiPaintedAtMs,
      postSettlePaintGapMs: Math.round((spa.uiPaintedAtMs - spa.routeToolsReadyAtMs) * 100) / 100,
      searchActivationDeltaMs: searchAct ? Math.round((searchAct.timeMs - spa.searchResolvedAtMs) * 100) / 100 : null,
      immediateListFlightsResult: spa.immediateListFlightsResult,
      settledListFlightsResult: spa.settledListFlightsResult,
      eventTimingCount: finalEvents.length,
    });
  }

  // 3. Promise semantics: rejected hold vs 10s unsettled hold warning
  const semantics = {};
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const warnings = [];
    page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
    await page.goto(`${base}/warn`, { waitUntil: 'load' });
    await page.evaluate(() => window.__startRejectedHold());
    await page.waitForTimeout(300);
    semantics.rejectedHoldWarnings = warnings.slice();
    await ctx.close();
  }
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const warnings = [];
    let warnAtMs = null;
    const t0 = performance.now();
    page.on('console', (m) => {
      if (m.type() === 'warning') {
        warnings.push(m.text());
        if (warnAtMs === null) warnAtMs = Math.round((performance.now() - t0) * 100) / 100;
      }
    });
    await page.goto(`${base}/warn`, { waitUntil: 'load' });
    const holdStart = performance.now();
    await page.evaluate(() => window.__startUnsettledHold());
    await page.waitForTimeout(10600);
    const elapsedToWarn = warnAtMs !== null ? Math.round((warnAtMs - (holdStart - t0)) * 100) / 100 : null;
    semantics.unsettledHoldWarningFired = warnings.some((w) => w.includes('waitForToolsUntil'));
    semantics.unsettledHoldWarningDelayMs = elapsedToWarn;
    semantics.unsettledHoldWarnings = warnings;
    await ctx.close();
  }

  const getCount = (runs, label) => runs.map((r) => r.state.snapshots.find((s) => s.label === label)?.toolCount ?? null);
  const report = {
    measuredAtUtc: new Date().toISOString(),
    browserVersion: version,
    flags: FLAGS,
    trialsPerScenario: TRIALS,
    hydration: {
      summary: {
        hasWaitForToolsUntil: hydrationRuns.every((r) => r.state.hasWaitForToolsUntil),
        dclToolCount: stats(getCount(hydrationRuns, 'domcontentloaded')),
        loadToolCount: stats(getCount(hydrationRuns, 'load')),
        midHoldWave1ToolCount: stats(getCount(hydrationRuns, 'during_hold_after_wave1')),
        postHoldSettledToolCount: stats(getCount(hydrationRuns, 'after_hold_settled')),
        getToolsReturnedPartialWhileHoldPending: hydrationRuns.filter(
          (r) => (r.state.snapshots.find((s) => s.label === 'during_hold_after_wave1')?.toolCount ?? 0) === 2,
        ).length,
        cdpToolsAddedEmittedBeforeHoldSettled: hydrationRuns.filter((r) => r.cdpToolWaves.length >= 2).length,
        warningCount: hydrationRuns.reduce((a, r) => a + r.warnings.length, 0),
      },
      runs: hydrationRuns,
    },
    spaTransition: {
      summary: {
        trials: spaRuns.length,
        midHoldGetToolsReturnedStaleRouteOnly: spaRuns.filter(
          (r) => r.toolMidHoldSnapshot && r.toolMidHoldSnapshot.names.length === 1 && r.toolMidHoldSnapshot.names[0] === 'search_flights',
        ).length,
        immediateListFlightsReturnedZeroVisible: spaRuns.filter(
          (r) => r.immediateListFlightsResult?.count === 0 && r.immediateListFlightsResult?.visible === false,
        ).length,
        settledListFlightsReturnedAll12: spaRuns.filter(
          (r) => r.settledListFlightsResult?.count === 12 && r.settledListFlightsResult?.visible === true,
        ).length,
        postSettlePaintGapMs: stats(spaRuns.map((r) => r.postSettlePaintGapMs)),
        searchActivationDeltaMs: stats(spaRuns.map((r) => r.searchActivationDeltaMs)),
        totalEventTimingEntries: spaRuns.reduce((a, r) => a + r.eventTimingCount, 0),
      },
      runs: spaRuns,
    },
    promiseSemantics: semantics,
  };

  console.log('=== waitForToolsUntil() Hydration Summary (Chromium ' + version + ') ===');
  console.log(JSON.stringify(report.hydration.summary, null, 2));
  console.log('=== SPA Route Transition Summary ===');
  console.log(JSON.stringify(report.spaTransition.summary, null, 2));
  console.log('=== Promise Semantics ===');
  console.log(JSON.stringify(report.promiseSemantics, null, 2));

  const outPath = path.join(RESULTS_DIR, 'wait_for_tools_until_benchmark.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nWrote waitForToolsUntil benchmark to ${outPath}`);
} finally {
  await browser.close();
  server.close();
}
