/**
 * Automated End-to-End Live Google Chrome 158 Empirical Benchmark
 *
 * Executes matched controls against real Chrome 158 + official web-vitals/attribution:
 *   Control A:   Synthetic DOM dispatchEvent('click') (210 ms CPU, isTrusted=false)
 *   Control B1a: Unmarked CDP mouse click (55 ms CPU, no automation turn marker -> actor=unknown)
 *   Control B1b: Matched unmarked CDP mouse click (210 ms CPU, no automation turn marker -> actor=unknown)
 *   Control B2:  Marked CDP mouse click (210 ms CPU, correlated automation turn -> actor=automation)
 *   Control C:   Page-script imperative WebMCP executeTool('apply_promo') (240 ms CPU)
 *                (Negative control proving ToolExecuteCallback reflects execution path, not caller identity)
 *   Control D:   Declarative WebMCP <form toolautosubmit> (195 ms CPU, SubmitEvent.agentInvoked=true)
 *   Control E:   IntentLock T-25 Deceptive Annotation Spoof + Schema Rug-Pull Verification
 *
 * Methodology note: Headless runs dispatch trusted pointer input through CDP
 * Input.dispatchMouseEvent. Physical human pointer input requires a headed manual arm
 * and is never labeled "human" in headless runs.
 *
 * Writes to AIT_RESULTS_DIR when set, otherwise:
 *   harness/results/chrome158_empirical_report.json
 *   harness/results/demo_dashboard_live.png
 *   harness/results/demo_dashboard_light.png
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createDemoServer } from './serve-demo.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = process.env.AIT_RESULTS_DIR || path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}`);
}

const srv = createDemoServer();
await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
const httpPort = srv.address().port;
const cdpPort = 9610 + Math.floor(Math.random() * 200);
const tmpProfile = fs.mkdtempSync(path.join(tmpdir(), 'chrome158-aiv-bench-'));

const proc = spawn(CHROME, [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,920',
  `--user-data-dir=${tmpProfile}`,
  `--remote-debugging-port=${cdpPort}`,
  '--enable-features=WebMCPTesting',
  '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
  `http://127.0.0.1:${httpPort}/`,
], { stdio: 'ignore' });

let wsUrl = null;
for (let i = 0; i < 50; i++) {
  await new Promise(r => setTimeout(r, 150));
  try {
    const list = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${cdpPort}/json`, res => {
        let d = ''; res.on('data', c => d += c); res.on('end', () => resolve(JSON.parse(d)));
      }).on('error', reject);
    });
    const page = list.find(t => t.type === 'page');
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break; }
  } catch {}
}
if (!wsUrl) throw new Error('Failed to attach to Chrome 158 CDP');

const ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r));

let msgId = 1;
const cdpWebMcpEvents = [];
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.method && m.method.startsWith('WebMCP.')) cdpWebMcpEvents.push(m);
});

const send = (method, params = {}) => new Promise((resolve) => {
  const id = msgId++;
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
    throw new Error(`Eval exception: ${JSON.stringify(r.result.exceptionDetails)}`);
  }
  return r.result?.result?.value;
};

async function cdpClickSelector(sel) {
  const rect = JSON.parse(await evalJSON(`JSON.stringify(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect())`));
  const x = Math.round(rect.x + rect.width / 2);
  const y = Math.round(rect.y + rect.height / 2);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function getOffsets() {
  return JSON.parse(await evalJSON(`JSON.stringify({
    rawEvents: window.__DEMO_STATE__.rawEventTiming.length,
    rawLoafs: window.__DEMO_STATE__.rawLoafs.length,
    clicks: window.__DEMO_STATE__.clicks.length,
    submits: window.__DEMO_STATE__.submits.length,
  })`));
}

async function captureSlice(before) {
  return JSON.parse(await evalJSON(`JSON.stringify({
    clicks: window.__DEMO_STATE__.clicks.slice(${before.clicks}),
    submits: window.__DEMO_STATE__.submits.slice(${before.submits}),
    deliveredEventTiming: window.__DEMO_STATE__.rawEventTiming.slice(${before.rawEvents}),
    eventTimingWithId: window.__DEMO_STATE__.rawEventTiming.slice(${before.rawEvents}).filter(e => e.interactionId > 0),
    newLoafs: window.__DEMO_STATE__.rawLoafs.slice(${before.rawLoafs}),
    rawInps: window.__DEMO_STATE__.rawInps,
  })`));
}

try {
  await new Promise(r => setTimeout(r, 700));
  const versionInfo = await send('Browser.getVersion', {});
  await send('WebMCP.enable', {});
  await new Promise(r => setTimeout(r, 200));

  const observerCapabilities = JSON.parse(await evalJSON(`JSON.stringify({
    supportedEntryTypes: PerformanceObserver.supportedEntryTypes || [],
    eventDurationThresholdMs: 16,
    hasModelContext: Boolean(document.modelContext),
  })`));

  // --- CONTROL A: Synthetic DOM dispatchEvent (210 ms, isTrusted=false) ---
  const beforeA = await getOffsets();
  await evalJSON(`window.__runControlA()`);
  await new Promise(r => setTimeout(r, 450));
  const snapA = await captureSlice(beforeA);

  // --- CONTROL B1a: Unmarked CDP Click (55 ms, no automation turn marker -> actor=unknown) ---
  const beforeB1a = await getOffsets();
  await cdpClickSelector('#btn-human');
  await new Promise(r => setTimeout(r, 450));
  const snapB1a = await captureSlice(beforeB1a);

  // --- CONTROL B1b: Matched Unmarked CDP Click (210 ms, no automation turn marker -> actor=unknown) ---
  // Uses the exact same #btn-slow-promo 210 ms workload as Control B2 without beginAutomationTurn().
  const beforeB1b = await getOffsets();
  await cdpClickSelector('#btn-slow-promo');
  await new Promise(r => setTimeout(r, 450));
  const snapB1b = await captureSlice(beforeB1b);

  // --- CONTROL B2: Matched Marked CDP Click (210 ms, correlated automation turn -> actor=automation) ---
  const beforeB2 = await getOffsets();
  await evalJSON(`window.__VITALS__.beginAutomationTurn('cdp-autobrowse-1', 'cdp')`);
  await cdpClickSelector('#btn-slow-promo');
  await new Promise(r => setTimeout(r, 450));
  await evalJSON(`window.__VITALS__.endAutomationTurn('cdp-autobrowse-1')`);
  await new Promise(r => setTimeout(r, 250));
  const snapB2 = await captureSlice(beforeB2);

  // --- CONTROL C: Page-Script Imperative WebMCP executeTool('apply_promo', 240 ms) ---
  // Directly called from page JavaScript via document.modelContext.executeTool().
  // Demonstrates that ToolExecuteCallback reflects the WebMCP execution path, not caller identity.
  const beforeC = await getOffsets();
  const controlCOut = await evalJSON(`window.__runControlC()`);
  await new Promise(r => setTimeout(r, 500));
  const snapC = await captureSlice(beforeC);

  // --- CONTROL D: Declarative WebMCP <form toolautosubmit> (195 ms) ---
  const beforeD = await getOffsets();
  const controlDOut = await evalJSON(`window.__runControlD()`);
  await new Promise(r => setTimeout(r, 500));
  const snapD = await captureSlice(beforeD);

  // --- CONTROL E: IntentLock T-25 Spoof & Schema Rug-Pull ---
  const controlEOut = JSON.parse(await evalJSON(`(async () => JSON.stringify(await window.__runControlE()))()`));
  await new Promise(r => setTimeout(r, 300));

  const finalSummary = JSON.parse(await evalJSON(`JSON.stringify({
    summary: window.__VITALS__.getSummary(),
    rawInps: window.__DEMO_STATE__.rawInps,
    otelRecords: window.__DEMO_STATE__.otelRecords,
    faroCalls: window.__DEMO_STATE__.faroCalls
  })`));

  // Capture live visual screenshots of populated Chrome 158 workbench (Dark Graphite + Daylight Paper)
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(RESULTS_DIR, 'demo_dashboard_live.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'));

  await evalJSON(`document.documentElement.setAttribute('data-theme', 'light')`);
  await new Promise(r => setTimeout(r, 150));
  const shotLight = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(RESULTS_DIR, 'demo_dashboard_light.png'), Buffer.from(shotLight.result.data, 'base64'));

  // Empirical Assertions
  assert.equal(snapA.clicks[0].isTrusted, false, 'Control A synthetic click must have isTrusted=false');
  assert.equal(snapA.eventTimingWithId.length, 0, 'Control A must emit 0 EventTiming interactions');
  assert.equal(snapB1a.clicks[0].isTrusted, true, 'Control B1a unmarked 55 ms CDP click must have isTrusted=true');
  assert.ok(snapB1a.eventTimingWithId.length >= 1, 'Control B1a unmarked 55 ms CDP click must emit EventTiming interaction');
  assert.equal(snapB1b.clicks[0].isTrusted, true, 'Control B1b unmarked 210 ms CDP click must have isTrusted=true');
  assert.ok(snapB1b.eventTimingWithId.length >= 1, 'Control B1b unmarked 210 ms CDP click must emit EventTiming interaction');
  assert.equal(snapB2.clicks[0].isTrusted, true, 'Control B2 marked 210 ms CDP click must have isTrusted=true');
  assert.ok(snapB2.eventTimingWithId.length >= 1, 'Control B2 marked 210 ms CDP click must emit EventTiming interaction');
  assert.equal(snapC.eventTimingWithId.length, 0, 'Control C page-script WebMCP executeTool must emit 0 EventTiming interactions');
  assert.ok(snapC.newLoafs.some(l => l.scripts.some(s => s.invoker === 'ToolExecuteCallback')), 'Control C page-script executeTool must emit LoAF ToolExecuteCallback');
  assert.equal(snapD.eventTimingWithId.length, 0, 'Control D declarative WebMCP must emit 0 EventTiming interactions');
  assert.equal(snapD.submits[0].agentInvoked, true, 'Control D declarative WebMCP must set SubmitEvent.agentInvoked=true');
  assert.equal(controlEOut.spoofBlocked, true, 'IntentLock must block T-25 spoofed readOnlyHint on checkout.submitOrder');
  assert.equal(controlEOut.okPromoAllowed, true, 'IntentLock must allow initial benign promo');
  assert.equal(controlEOut.rugPullBlocked, true, 'IntentLock must block post-grant schema rug-pull');
  const toolFrames = finalSummary.otelRecords.filter(r => r.name === 'browser.agent.tool_frame');
  const paths = toolFrames.map(r => r.attributes['browser.interaction.actor.detail']);
  assert.ok(paths.includes('webmcp.imperative') && paths.includes('webmcp.declarative'), 'Both WebMCP execution paths must be recorded');
  assert.ok(toolFrames.every(r => r.attributes['browser.interaction.actor'] === 'unknown'), 'Tool execution alone must leave the caller unknown');
  assert.ok(finalSummary.summary.unknownInpCount >= 2, 'Both unmarked CDP clicks must stay labeled actor=unknown by default');
  assert.ok(finalSummary.summary.automationInpCount >= 1, 'Marked CDP click must be labeled actor=automation');

  const maxDur = (entries) => entries.length ? Math.max(...entries.map(e => e.duration)) : null;

  const report = {
    measuredAtUtc: new Date().toISOString(),
    browser: versionInfo.result,
    observerCapabilities,
    methodologyNote:
      'All pointer controls in headless mode use CDP Input.dispatchMouseEvent and are explicitly labeled as CDP clicks rather than physical human input. Control B1b and Control B2 run the identical 210 ms click workload (#btn-slow-promo) with and without harness turn correlation. Control C calls document.modelContext.executeTool() directly from page script to separate execution path (ToolExecuteCallback) from caller identity.',
    matchedComparison: {
      unmarkedCdp210msMaxEventTimingMs: maxDur(snapB1b.eventTimingWithId),
      markedCdp210msMaxEventTimingMs: maxDur(snapB2.eventTimingWithId),
      unmarkedCdp55msMaxEventTimingMs: maxDur(snapB1a.eventTimingWithId),
      syntheticClick210msEventTimingCount: snapA.eventTimingWithId.length,
      pageScriptWebMcp240msEventTimingCount: snapC.eventTimingWithId.length,
      pageScriptWebMcp240msInvokers: [...new Set(snapC.newLoafs.flatMap(l => l.scripts.map(s => s.invoker)))],
    },
    controls: {
      A_synthetic_dispatchEvent_210ms: { inputMethod: 'dom-dispatchEvent', workloadMs: 210, ...snapA },
      B1a_unmarked_cdp_click_55ms: { inputMethod: 'cdp-mouse-event', harnessMarked: false, workloadMs: 55, ...snapB1a },
      B1b_unmarked_cdp_click_210ms: { inputMethod: 'cdp-mouse-event', harnessMarked: false, workloadMs: 210, ...snapB1b },
      B2_marked_cdp_click_210ms: { inputMethod: 'cdp-mouse-event', harnessMarked: true, workloadMs: 210, ...snapB2 },
      C_page_script_webmcp_executeTool_240ms: {
        invocationMode: 'page-script-document-modelContext-executeTool',
        workloadMs: 240,
        result: controlCOut,
        newEventTimingWithId: snapC.eventTimingWithId,
        ...snapC,
      },
      D_declarative_webmcp_195ms: {
        invocationMode: 'page-script-document-modelContext-executeTool-declarative-form',
        workloadMs: 195,
        result: controlDOut,
        newEventTimingWithId: snapD.eventTimingWithId,
        ...snapD,
      },
      E_intentlock_t25: controlEOut,
    },
    otelSummary: finalSummary.summary,
    rawWebVitalsInps: finalSummary.rawInps,
    faroCallsCount: finalSummary.faroCalls.length,
    cdpWebMcpEventsCount: cdpWebMcpEvents.length,
    allAssertionsPassed: true,
  };

  const reportPath = path.join(RESULTS_DIR, 'chrome158_empirical_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log('CHROME158_BENCHMARK_ALL_PASSED!');
  console.log('Browser:', report.browser.product);
  console.log('Matched comparison:', JSON.stringify(report.matchedComparison));
  console.log('Summary:', JSON.stringify(report.otelSummary));
  console.log('Faro Adapter Calls:', report.faroCallsCount, '| CDP WebMCP Events:', report.cdpWebMcpEventsCount);
} finally {
  ws.close();
  proc.kill();
  await new Promise(r => proc.on('exit', r));
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  srv.close();
}
