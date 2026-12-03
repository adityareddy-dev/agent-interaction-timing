/**
 * Local Chrome 158 runner for the HTML checks in `wpt/`. It serves loopback
 * HTTP with testharness and CDP-backed testdriver shims. Upstream WPT uses
 * its own HTTPS harness for the WebMCP tests.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

if (!fs.existsSync(CHROME)) {
  throw new Error(`Google Chrome binary not found at ${CHROME}. Set CHROME_BIN to override.`);
}

const WPT_FILES = [
  'wpt/event-timing/agent-originated-interaction.tentative.html',
  'wpt/webmcp/tool-execution-event-timing-and-loaf.tentative.html',
  'wpt/webmcp/consequential-consent-isolation.tentative.html',
];

const TESTHARNESS_SHIM = `
window.__WPT_RESULTS__ = [];
window.__WPT_DONE__ = false;
const __tasks = [];
window.assert_equals = (a, b, msg) => { if (a !== b) throw new Error((msg || 'assert_equals') + ': got ' + JSON.stringify(a) + ', expected ' + JSON.stringify(b)); };
window.assert_true = (v, msg) => { if (v !== true) throw new Error((msg || 'assert_true') + ': got ' + JSON.stringify(v)); };
window.assert_false = (v, msg) => { if (v !== false) throw new Error((msg || 'assert_false') + ': got ' + JSON.stringify(v)); };
window.assert_greater_than = (a, b, msg) => { if (!(a > b)) throw new Error((msg || 'assert_greater_than') + ': ' + a + ' <= ' + b); };
window.assert_greater_than_equal = (a, b, msg) => { if (!(a >= b)) throw new Error((msg || 'assert_greater_than_equal') + ': ' + a + ' < ' + b); };
window.assert_not_equals = (a, b, msg) => { if (a === b) throw new Error((msg || 'assert_not_equals') + ': both ' + JSON.stringify(a)); };
window.assert_array_equals = (a, b, msg) => { if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.some((v, i) => v !== b[i])) throw new Error((msg || 'assert_array_equals') + ': got ' + JSON.stringify(a) + ', expected ' + JSON.stringify(b)); };
window.assert_implements = (cond, msg) => { if (!cond) throw new Error('PRECONDITION_FAILED: ' + (msg || 'assert_implements')); };
window.assert_implements_optional = (cond, msg) => { if (!cond) throw new Error('PRECONDITION_FAILED: ' + (msg || 'assert_implements_optional')); };
window.promise_rejects_dom = async (_t, name, p, msg) => {
  try { await p; } catch (e) { if (!name || e?.name === name) return; throw new Error((msg || 'promise_rejects_dom') + ': got ' + e?.name); }
  throw new Error((msg || 'promise_rejects_dom') + ': promise resolved');
};
window.promise_rejects_js = async (_t, ctor, p, msg) => {
  try { await p; } catch (e) { if (!ctor || e instanceof ctor) return; throw new Error((msg || 'promise_rejects_js') + ': wrong error'); }
  throw new Error((msg || 'promise_rejects_js') + ': promise resolved');
};
window.promise_test = (fn, name) => {
  __tasks.push(async () => {
    const cleanups = [];
    const ac = new AbortController();
    const t = {
      add_cleanup: (f) => cleanups.push(f),
      step_func: (f) => f,
      get_signal: () => ac.signal,
      step_wait: async (cond, desc = 'step_wait', timeout = 5000, interval = 25) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          if (cond()) return;
          await new Promise((r) => setTimeout(r, interval));
        }
        throw new Error('Timed out waiting for: ' + desc);
      },
    };
    try {
      await fn(t);
      window.__WPT_RESULTS__.push({ name, status: 'PASS' });
    } catch (e) {
      window.__WPT_RESULTS__.push({ name, status: 'FAIL', message: String(e && e.message ? e.message : e) });
    } finally {
      ac.abort();
      for (const fnClean of cleanups.reverse()) { try { await fnClean(); } catch {} }
    }
  });
};
window.test = (fn, name) => window.promise_test(() => fn(), name);
window.addEventListener('load', async () => {
  for (const run of __tasks) await run();
  window.__WPT_DONE__ = true;
});
`;

const TESTDRIVER_SHIM = `
window.test_driver = {
  click: (el) => new Promise((resolve, reject) => {
    const rect = el.getBoundingClientRect();
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    window.__PENDING_CLICK__ = { x, y, resolve, reject };
  }),
};
`;

const srv = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/resources/testharness.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(TESTHARNESS_SHIM);
    return;
  }
  if (urlPath === '/resources/testharnessreport.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end('');
    return;
  }
  if (urlPath === '/resources/testdriver.js' || urlPath === '/resources/testdriver-vendor.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(urlPath.endsWith('testdriver.js') ? TESTDRIVER_SHIM : '');
    return;
  }
  const rel = urlPath.replace(/^\/+/, '');
  const abs = path.resolve(ROOT, rel);
  if (!abs.startsWith(ROOT) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ct = abs.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/javascript; charset=utf-8';
  res.writeHead(200, { 'Content-Type': ct });
  fs.createReadStream(abs).pipe(res);
});

console.log('Local Chrome 158 checks on loopback HTTP with testharness and testdriver shims');
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const cdpPort = 9710 + Math.floor(Math.random() * 180);
const tmpProfile = `/tmp/chrome158-wpt-${cdpPort}`;
fs.rmSync(tmpProfile, { recursive: true, force: true });

const proc = spawn(CHROME, [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,800',
  `--user-data-dir=${tmpProfile}`,
  `--remote-debugging-port=${cdpPort}`,
  '--enable-features=WebMCPTesting',
  '--enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP',
  'about:blank',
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
if (!wsUrl) throw new Error('Failed to connect to Chrome CDP for WPT run');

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

const evalVal = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value;
};

let totalPass = 0;
let totalFail = 0;
let incompleteFiles = 0;

try {
  const ver = await send('Browser.getVersion', {});
  await send('Page.enable', {});
  await send('WebMCP.enable', {});

  for (const rel of WPT_FILES) {
    const url = `http://127.0.0.1:${port}/${rel}`;
    await send('Page.navigate', { url });
    const start = Date.now();
    let state;
    while (Date.now() - start < 15000) {
      const clickReq = await evalVal(`window.__PENDING_CLICK__ ? { x: window.__PENDING_CLICK__.x, y: window.__PENDING_CLICK__.y } : null`);
      if (clickReq) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickReq.x, y: clickReq.y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickReq.x, y: clickReq.y, button: 'left', clickCount: 1 });
        await evalVal(`if (window.__PENDING_CLICK__) { const fn = window.__PENDING_CLICK__.resolve; window.__PENDING_CLICK__ = null; fn(); }`);
      }
      state = await evalVal(`location.href === ${JSON.stringify(url)} ? {
        done: window.__WPT_DONE__ === true, results: window.__WPT_RESULTS__ || []
      } : null`);
      if (state?.done) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    const results = state?.results ?? [];
    if (!state?.done || results.length === 0) {
      incompleteFiles++;
      const reason = state?.done ? 'no subtest results' : 'timed out waiting for completion';
      console.log(`FAIL | ${rel} | ${reason}`);
    }
    for (const r of results) {
      if (r.status === 'PASS') totalPass++;
      else totalFail++;
      console.log(`${r.status} | ${rel} | ${r.name}${r.message ? ' -> ' + r.message : ''}`);
    }
  }

  console.log(`\nLocal WPT summary (${ver.result?.product || 'Chrome'}): ${totalPass} subtests passed, ${totalFail} subtests failed, ${incompleteFiles} incomplete files`);
  if (totalFail > 0 || incompleteFiles > 0) process.exitCode = 1;
} finally {
  ws.close();
  proc.kill();
  await new Promise((r) => proc.on('exit', r));
  try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
  srv.close();
}
