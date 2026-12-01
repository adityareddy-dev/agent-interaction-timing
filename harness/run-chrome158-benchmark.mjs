/**
 * Automated End-to-End Live Google Chrome 158 Empirical Benchmark
 *
 * Executes all 5 Controls against real Chrome 158 + official web-vitals/attribution:
 *   Control A: Synthetic DOM dispatchEvent('click') (210 ms CPU)
 *   Control B1: Clean Human Click (55 ms CPU, simulated via un-marked input)
 *   Control B2: Browser Agent / CDP click (210 ms CPU, Input.dispatchMouseEvent)
 *   Control C: Native Chrome 158 Imperative WebMCP executeTool('apply_promo') (240 ms CPU)
 *   Control D: Native Chrome 158 Declarative WebMCP <form toolautosubmit> (195 ms CPU)
 *   Control E: IntentLock T-25 Deceptive Annotation Spoof + Schema Rug-Pull Verification
 *
 * Writes:
 *   harness/results/chrome158_empirical_report.json
 *   harness/results/demo_dashboard_live.png
 */

import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createDemoServer } from './serve-demo.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}`);
}

const srv = createDemoServer();
await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
const httpPort = srv.address().port;
const cdpPort = 9610 + Math.floor(Math.random() * 200);
const tmpProfile = `/tmp/chrome158-aiv-bench-${cdpPort}`;
fs.rmSync(tmpProfile, { recursive: true, force: true });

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

try {
  await new Promise(r => setTimeout(r, 700));
  const versionInfo = await send('Browser.getVersion', {});
  await send('WebMCP.enable', {});
  await new Promise(r => setTimeout(r, 200));

  // --- CONTROL A: Synthetic DOM dispatchEvent (210 ms) ---
  await evalJSON(`window.__runControlA()`);
  await new Promise(r => setTimeout(r, 450));
  const snapA = JSON.parse(await evalJSON(`JSON.stringify({
    clicks: window.__DEMO_STATE__.clicks,
    eventTimingWithId: window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0),
    rawInps: window.__DEMO_STATE__.rawInps
  })`));

  // --- CONTROL B1: Fast Unattributed / Controlled Click (55 ms) ---
  // Left unattributed on purpose to verify default `actor = unknown` behavior!
  await cdpClickSelector('#btn-human');
  await new Promise(r => setTimeout(r, 450));
  const snapB1 = JSON.parse(await evalJSON(`JSON.stringify({
    clicks: window.__DEMO_STATE__.clicks,
    eventTimingWithId: window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0),
    rawInps: window.__DEMO_STATE__.rawInps
  })`));

  // --- CONTROL B2: Slow Browser Agent / CDP Click (210 ms, correlated automation turn) ---
  await evalJSON(`window.__VITALS__.beginAutomationTurn('cdp-autobrowse-1', 'cdp')`);
  await cdpClickSelector('#btn-slow-promo');
  await new Promise(r => setTimeout(r, 450));
  await evalJSON(`window.__VITALS__.endAutomationTurn('cdp-autobrowse-1')`);
  await new Promise(r => setTimeout(r, 250));
  const snapB2 = JSON.parse(await evalJSON(`JSON.stringify({
    eventTimingWithId: window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0),
    rawInps: window.__DEMO_STATE__.rawInps
  })`));

  // --- CONTROL C: Native Chrome 158 Imperative WebMCP executeTool('apply_promo', 240 ms) ---
  const beforeCEvents = Number(await evalJSON(`window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0).length`));
  const beforeCLoafs = Number(await evalJSON(`window.__DEMO_STATE__.rawLoafs.length`));
  const controlCOut = await evalJSON(`window.__runControlC()`);
  await new Promise(r => setTimeout(r, 500));
  const snapC = JSON.parse(await evalJSON(`JSON.stringify({
    newEventTimingWithId: window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0).slice(${beforeCEvents}),
    newLoafs: window.__DEMO_STATE__.rawLoafs.slice(${beforeCLoafs})
  })`));

  // --- CONTROL D: Native Chrome 158 Declarative WebMCP <form toolautosubmit> (195 ms) ---
  const beforeDEvents = Number(await evalJSON(`window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0).length`));
  const beforeDLoafs = Number(await evalJSON(`window.__DEMO_STATE__.rawLoafs.length`));
  const controlDOut = await evalJSON(`window.__runControlD()`);
  await new Promise(r => setTimeout(r, 500));
  const snapD = JSON.parse(await evalJSON(`JSON.stringify({
    newEventTimingWithId: window.__DEMO_STATE__.rawEventTiming.filter(e => e.interactionId > 0).slice(${beforeDEvents}),
    newLoafs: window.__DEMO_STATE__.rawLoafs.slice(${beforeDLoafs}),
    submits: window.__DEMO_STATE__.submits
  })`));

  // --- CONTROL E: IntentLock T-25 Spoof & Schema Rug-Pull ---
  const controlEOut = JSON.parse(await evalJSON(`(async () => JSON.stringify(await window.__runControlE()))()`));
  await new Promise(r => setTimeout(r, 300));

  const finalSummary = JSON.parse(await evalJSON(`JSON.stringify({
    summary: window.__VITALS__.getSummary(),
    rawInps: window.__DEMO_STATE__.rawInps,
    otelRecords: window.__DEMO_STATE__.otelRecords,
    faroCalls: window.__DEMO_STATE__.faroCalls
  })`));

  // Capture live visual screenshots of populated Chrome 158 workbench (Dark Graphite + Daylight Paper)!
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotPath = path.join(RESULTS_DIR, 'demo_dashboard_live.png');
  fs.writeFileSync(shotPath, Buffer.from(shot.result.data, 'base64'));

  await evalJSON(`document.documentElement.setAttribute('data-theme', 'light')`);
  await new Promise(r => setTimeout(r, 150));
  const shotLight = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(RESULTS_DIR, 'demo_dashboard_light.png'), Buffer.from(shotLight.result.data, 'base64'));

  // Empirical Assertions (Deterministic Machine Oracle!)
  assert.equal(snapA.clicks[0].isTrusted, false, 'Control A synthetic click must have isTrusted=false');
  assert.equal(snapA.eventTimingWithId.length, 0, 'Control A must emit 0 EventTiming interactions');
  assert.ok(snapB1.eventTimingWithId.length >= 1, 'Control B1 human click must emit EventTiming interaction');
  assert.ok(snapB2.eventTimingWithId.length > snapB1.eventTimingWithId.length, 'Control B2 CDP click must emit EventTiming interaction');
  assert.equal(snapC.newEventTimingWithId.length, 0, 'Control C imperative WebMCP must emit 0 EventTiming interactions');
  assert.ok(snapC.newLoafs.some(l => l.scripts.some(s => s.invoker === 'ToolExecuteCallback')), 'Control C must emit LoAF ToolExecuteCallback');
  assert.equal(snapD.newEventTimingWithId.length, 0, 'Control D declarative WebMCP must emit 0 EventTiming interactions');
  assert.equal(snapD.submits[0].agentInvoked, true, 'Control D declarative WebMCP must set SubmitEvent.agentInvoked=true');
  assert.equal(controlEOut.spoofBlocked, true, 'IntentLock must block T-25 spoofed readOnlyHint on checkout.submitOrder');
  assert.equal(controlEOut.okPromoAllowed, true, 'IntentLock must allow initial benign promo');
  assert.equal(controlEOut.rugPullBlocked, true, 'IntentLock must block post-grant schema rug-pull');
  assert.ok(finalSummary.summary.agentWebMcpLoafCount >= 2, 'AgentInteractionTiming must attribute both imperative and declarative WebMCP LoAFs');
  assert.ok(finalSummary.summary.unknownInpCount >= 1, 'Unattributed trusted click must remain labeled actor=unknown by default');
  assert.ok(finalSummary.summary.unknownMaxInpMs < finalSummary.summary.automationMaxInpMs, 'Fast click must stay separated below correlated slow CDP click');

  const report = {
    measuredAtUtc: new Date().toISOString(),
    browser: versionInfo.result,
    controls: {
      A_synthetic_dispatchEvent: snapA,
      B1_human_click: snapB1,
      B2_cdp_agent_click: snapB2,
      C_imperative_webmcp: { result: controlCOut, ...snapC },
      D_declarative_webmcp: { result: controlDOut, ...snapD },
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
  console.log('Summary:', JSON.stringify(report.otelSummary));
  console.log('Raw web-vitals INP sequence:', JSON.stringify(report.rawWebVitalsInps));
  console.log('IntentLock T-25:', JSON.stringify(controlEOut));
  console.log('Faro Adapter Calls:', report.faroCallsCount, '| CDP WebMCP Events:', report.cdpWebMcpEventsCount);
} finally {
  ws.close();
  proc.kill();
  await new Promise(r => proc.on('exit', r));
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  srv.close();
}
