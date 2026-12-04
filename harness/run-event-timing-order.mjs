/**
 * Cross-Engine Event Timing #164 (Reporting Order) and #169 (Blocked-Pan Quantification)
 * (`npm run repro:event-timing-order`)
 *
 * Runs two clean, reproducible live browser experiments over loopback HTTP:
 *   Part A (w3c/event-timing#164): held-key and held-pointer reporting order across
 *     Chromium (Playwright chromium-1255 / 159+), Firefox (Gecko), and WebKit.
 *   Part B (w3c/event-timing#169): idle-tap, idle-pan, blocked-tap, and blocked-pan
 *     (350 ms main-thread busy task + passive vertical touch swipe via CDP
 *     Input.dispatchTouchEvent) across N = 5 trials per case on Chromium, plus a
 *     held-touch buffering control.
 *
 * Writes: harness/results/event_timing_order_and_pan.json
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const TRIALS = Number(process.env.ET_TRIALS || 5);
if (!Number.isInteger(TRIALS) || TRIALS < 1 || TRIALS > 30) {
  throw new Error('ET_TRIALS must be an integer between 1 and 30');
}

function findPlaywrightBinary(prefix, candidates) {
  const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) return undefined;
  const dirs = fs
    .readdirSync(cacheDir)
    .filter((d) => d.startsWith(prefix))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const d of dirs) {
    for (const rel of candidates) {
      const p = path.join(cacheDir, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

const CHROMIUM_BIN =
  process.env.CHROMIUM_BIN ||
  findPlaywrightBinary('chromium-', [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  ]);
const FIREFOX_BIN =
  process.env.FIREFOX_BIN ||
  findPlaywrightBinary('firefox-', [
    'firefox/Nightly.app/Contents/MacOS/firefox',
    'firefox/Firefox.app/Contents/MacOS/firefox',
  ]);
const WEBKIT_BIN =
  process.env.WEBKIT_BIN ||
  findPlaywrightBinary('webkit-', ['pw_run.sh', 'Playwright.app/Contents/MacOS/Playwright']);

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>W3C Event Timing #164 and #169 Probe</title>
  <style>
    html { font: 14px system-ui; touch-action: pan-y; }
    body { min-height: 4000px; margin: 0; background: repeating-linear-gradient(#fff 0 190px, #d9e8f5 190px 205px); }
    #bar { position: fixed; top: 0; left: 0; right: 0; background: #fff; padding: 8px; }
    input { width: 16em; }
  </style>
</head>
<body>
  <div id="bar"><label>Input <input id="edit" autofocus></label> <span id="mark">0</span></div>
  <script>
    'use strict';
    const scenario = location.hash.slice(1) || 'order';
    const supported = PerformanceObserver.supportedEntryTypes || [];
    const log = window.__LOG__ = {
      scenario,
      ua: navigator.userAgent,
      timeOrigin: performance.timeOrigin,
      supported,
      dom: [],
      batches: [],
      tasks: [],
      scroll: [],
      checkpoints: [],
    };
    const trackedEvents = [
      'keydown', 'keyup', 'pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click',
    ];
    function burnCpu(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }
    const observer = new PerformanceObserver((list) => {
      const entries = list.getEntries().map((e) => {
        const row = {
          name: e.name,
          entryType: e.entryType,
          startTime: e.startTime,
          duration: e.duration,
        };
        for (const k of ['interactionId', 'processingStart', 'processingEnd', 'paintTime', 'presentationTime', 'renderStart']) {
          if (k in e) row[k] = e[k];
        }
        return row;
      });
      log.batches.push({ at: performance.now(), entries });
    });
    for (const type of ['event', 'long-animation-frame', 'longtask', 'paint']) {
      if (supported.includes(type)) {
        observer.observe(type === 'event' ? { type, durationThreshold: 16 } : { type });
      }
    }
    for (const name of trackedEvents) {
      addEventListener(name, (e) => {
        log.dom.push({
          name,
          at: performance.now(),
          stamp: e.timeStamp,
          isTrusted: e.isTrusted,
          key: e.key ?? null,
          code: e.code ?? null,
          pointerType: e.pointerType ?? null,
          pointerId: e.pointerId ?? null,
          target: e.target && e.target.id ? e.target.id : '',
        });
        if (scenario === 'order' && ['keydown', 'keyup', 'pointerdown', 'pointerup'].includes(name)) {
          burnCpu(name === 'keydown' ? 65 : 36);
          document.querySelector('#mark').textContent = String(log.dom.length);
        }
      }, { capture: true, passive: true });
    }
    addEventListener('scroll', () => {
      log.scroll.push({ at: performance.now(), y: window.scrollY });
    }, { passive: true });
    window.__ARM_BLOCK__ = (delayMs, durationMs) => {
      setTimeout(() => {
        const start = performance.now();
        burnCpu(durationMs);
        log.tasks.push({ start, end: performance.now() });
      }, delayMs);
    };
    window.__CHECKPOINT__ = (label) => {
      log.checkpoints.push({ label, at: performance.now(), batches: log.batches.length });
    };
    window.__SNAPSHOT__ = () => log;
    let rafFrames = 0;
    function pumpFrame() {
      if (++rafFrames < 900) requestAnimationFrame(pumpFrame);
    }
    requestAnimationFrame(pumpFrame);
    document.querySelector('#edit').focus();
  </script>
</body>
</html>
`;

function round1(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

function stats(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return { n: 0, min: null, median: null, max: null };
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return {
    n: nums.length,
    min: round1(nums[0]),
    median: round1(median),
    max: round1(nums[nums.length - 1]),
  };
}

async function renderCycle(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function flattenEventEntries(log) {
  return log.batches.flatMap((batch, batchIndex) =>
    batch.entries
      .filter((e) => e.entryType === 'event')
      .map((e) => ({ ...e, batchIndex, cbAt: batch.at }))
  );
}

function matchEntryByDom(entries, domEvent) {
  if (!domEvent) return null;
  const candidates = entries.filter((e) => e.name === domEvent.name);
  if (!candidates.length) return null;
  candidates.sort((a, b) => Math.abs(a.startTime - domEvent.stamp) - Math.abs(b.startTime - domEvent.stamp));
  return candidates[0];
}

function compactEntry(e) {
  if (!e) return null;
  return {
    name: e.name,
    startTimeMs: round1(e.startTime),
    cbAtMs: round1(e.cbAt),
    durationMs: round1(e.duration),
    interactionId: e.interactionId ?? 0,
    batchIndex: e.batchIndex,
  };
}

async function runHeldKey(browser, url) {
  const context = await browser.newContext({ viewport: { width: 800, height: 640 } });
  const page = await context.newPage();
  try {
    await page.goto(url + '#order', { timeout: 15000 });
    await page.locator('#edit').focus();
    await page.keyboard.down('a');
    await renderCycle(page);
    await page.mouse.click(120, 150, { delay: 70 });
    let sentinel = 'observed';
    try {
      await page.waitForFunction(
        () => window.__LOG__.batches.some((b) => b.entries.some((e) => e.entryType === 'event' && e.name === 'pointerup')),
        null,
        { timeout: 2000 }
      );
    } catch {
      sentinel = 'missing';
    }
    await page.evaluate((s) => window.__CHECKPOINT__('a_held_pointerup_' + s), sentinel);
    await page.keyboard.down('b');
    await page.keyboard.up('b');
    await page.keyboard.up('a');
    await sleep(450);
    const log = await page.evaluate(() => window.__SNAPSHOT__());
    const entries = flattenEventEntries(log);
    const domKeydownA = log.dom.find((e) => e.name === 'keydown' && e.key === 'a');
    const domKeyupA = log.dom.find((e) => e.name === 'keyup' && e.key === 'a');
    const domKeydownB = log.dom.find((e) => e.name === 'keydown' && e.key === 'b');
    const domKeyupB = log.dom.find((e) => e.name === 'keyup' && e.key === 'b');
    const domClick = log.dom.find((e) => e.name === 'click');
    const domPointerUp = log.dom.find((e) => e.name === 'pointerup');

    const kdA = matchEntryByDom(entries, domKeydownA);
    const kuA = matchEntryByDom(entries, domKeyupA);
    const kdB = matchEntryByDom(entries, domKeydownB);
    const kuB = matchEntryByDom(entries, domKeyupB);
    const clickOrUp = matchEntryByDom(entries, domClick) || matchEntryByDom(entries, domPointerUp);

    const ids = [kdA?.interactionId, clickOrUp?.interactionId, kdB?.interactionId];
    return {
      sentinel,
      keydownA: compactEntry(kdA),
      clickOrPointerUp: compactEntry(clickOrUp),
      keydownB: compactEntry(kdB),
      keyupB: compactEntry(kuB),
      keyupA: compactEntry(kuA),
      keydownADeliveredBeforeKeyupA: !!(kdA && kuA && kdA.cbAt + 5 < kuA.cbAt),
      keydownADeliveredWithKeyupA: !!(kdA && kuA && kdA.batchIndex === kuA.batchIndex),
      keydownAHoldDelayMs: kdA ? round1(kdA.cbAt - kdA.startTime) : null,
      interactionIdsInDispatchOrder:
        ids.every((v) => typeof v === 'number' && v > 0) && ids[0] < ids[1] && ids[1] < ids[2],
    };
  } finally {
    await context.close();
  }
}

async function runHeldPointer(browser, url) {
  const context = await browser.newContext({ viewport: { width: 800, height: 640 } });
  const page = await context.newPage();
  try {
    await page.goto(url + '#order', { timeout: 15000 });
    await page.mouse.move(110, 160);
    await page.mouse.down();
    await renderCycle(page);
    await page.keyboard.press('k');
    await renderCycle(page);
    await sleep(220);
    await page.evaluate(() => window.__CHECKPOINT__('pointer_held_after_k'));
    await page.mouse.up();
    await sleep(450);
    const log = await page.evaluate(() => window.__SNAPSHOT__());
    const entries = flattenEventEntries(log);
    const domPDown = log.dom.find((e) => e.name === 'pointerdown');
    const domPUp = log.dom.find((e) => e.name === 'pointerup');
    const domKeydownK = log.dom.find((e) => e.name === 'keydown' && e.key === 'k');
    const domKeyupK = log.dom.find((e) => e.name === 'keyup' && e.key === 'k');
    const checkpoint = log.checkpoints.find((c) => c.label === 'pointer_held_after_k');

    const pDown = matchEntryByDom(entries, domPDown);
    const pUp = matchEntryByDom(entries, domPUp);
    const kdK = matchEntryByDom(entries, domKeydownK);
    const kuK = matchEntryByDom(entries, domKeyupK);

    return {
      checkpointAtMs: checkpoint ? round1(checkpoint.at) : null,
      pointerupDomAtMs: domPUp ? round1(domPUp.at) : null,
      pointerdown: compactEntry(pDown),
      keydownK: compactEntry(kdK),
      keyupK: compactEntry(kuK),
      pointerup: compactEntry(pUp),
      keyKDeliveredWhilePointerHeld: !!(kdK && domPUp && kdK.cbAt + 5 < domPUp.at),
      keyKBlockedUntilPointerUp: !!(kdK && pUp && Math.abs(kdK.cbAt - pUp.cbAt) <= 5),
      keyKDelayAfterKeyupDomMs: kdK && domKeyupK ? round1(kdK.cbAt - domKeyupK.at) : null,
    };
  } finally {
    await context.close();
  }
}

async function runChromiumHeldTouch(browser, url) {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 800, height: 640 } });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  try {
    await page.goto(url + '#order', { timeout: 15000 });
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 150, y: 460, id: 1 }],
      timestamp: Date.now() / 1000,
    });
    await renderCycle(page);
    let downBeforeRelease = false;
    try {
      await page.waitForFunction(
        () => window.__LOG__.batches.some((b) => b.entries.some((e) => e.entryType === 'event' && e.name === 'pointerdown')),
        null,
        { timeout: 1500 }
      );
      downBeforeRelease = true;
    } catch {
      downBeforeRelease = false;
    }
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
      timestamp: Date.now() / 1000,
    });
    await sleep(450);
    const log = await page.evaluate(() => window.__SNAPSHOT__());
    const entries = flattenEventEntries(log);
    const pDown = entries.find((e) => e.name === 'pointerdown');
    return {
      downDeliveredBeforeRelease: downBeforeRelease,
      pointerdown: compactEntry(pDown),
      bufferedMs: pDown ? round1(pDown.cbAt - pDown.startTime) : null,
    };
  } finally {
    await client.detach();
    await context.close();
  }
}

async function runChromiumTouchCase(browser, url, blockPage, swipe) {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 800, height: 640 } });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  try {
    await page.goto(url + '#scroll', { timeout: 15000 });
    await renderCycle(page);
    if (blockPage) {
      await page.evaluate(() => window.__ARM_BLOCK__(60, 350));
    }
    await sleep(125);
    const moves = swipe ? [460, 415, 350, 275, 200, 125] : [460];
    const steps = [...moves.map((y, i) => [i ? 'touchMove' : 'touchStart', y]), ['touchEnd', moves.at(-1)]];
    const responses = await Promise.allSettled(
      steps.map(async ([type, y], i) => {
        await sleep(i * 18);
        return client.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: 150, y, id: 1 }],
          timestamp: Date.now() / 1000,
        });
      })
    );
    const failed = responses.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    await sleep(550);
    const log = await page.evaluate(() => window.__SNAPSHOT__());
    const entries = flattenEventEntries(log);
    const downDom = log.dom.find((e) => e.isTrusted && e.pointerType === 'touch' && e.name === 'pointerdown');
    const cancelDom =
      downDom &&
      log.dom.find((e) => e.isTrusted && e.name === 'pointercancel' && e.pointerId === downDom.pointerId && e.at >= downDom.at);
    const task = log.tasks[0] || null;
    const downEntries = entries.filter((e) => e.name === 'pointerdown');
    const e = downEntries.length === 1 ? downEntries[0] : downEntries[0] || null;
    const overlap = !!(task && e && task.start <= e.startTime && e.startTime < task.end && e.processingStart >= task.end);
    const maxScrollY = log.scroll.reduce((m, s) => Math.max(m, s.y), 0);

    return {
      scrollMoved: maxScrollY > 0,
      maxScrollY: round1(maxScrollY),
      matchingCancel: !!cancelDom,
      inputStartedDuringTaskAndDispatchedAfter: overlap,
      pointerdown: e
        ? {
            startTimeMs: round1(e.startTime),
            durationMs: round1(e.duration),
            interactionId: e.interactionId ?? 0,
            processingStartMs: round1(e.processingStart),
            processingEndMs: round1(e.processingEnd),
          }
        : null,
      inputDelayMs: e ? round1(e.processingStart - e.startTime) : null,
      processingMs: e ? round1(e.processingEnd - e.processingStart) : null,
      proposedFallbackMs: e ? round1(e.processingEnd - e.startTime) : null,
    };
  } finally {
    await client.detach();
    await context.close();
  }
}

async function main() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(FIXTURE_HTML);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/probe.html`;

  const report = {
    measuredAtUtc: new Date().toISOString(),
    platform: `${os.platform()}-${os.arch()}`,
    touchSwipeTrialsPerCase: TRIALS,
    note: 'Part A (#164) runs across Playwright Chromium, Firefox, and WebKit using public keyboard/mouse APIs. Part B (#169) runs on Chromium via CDP Input.dispatchTouchEvent because Playwright public touchscreen exposes tap only.',
    reportingOrder164: {},
    blockedPan169: {},
  };

  try {
    const engineDefs = [
      { key: 'chromium', launcher: chromium, executablePath: CHROMIUM_BIN },
      { key: 'firefox', launcher: firefox, executablePath: FIREFOX_BIN },
      { key: 'webkit', launcher: webkit, executablePath: WEBKIT_BIN },
    ];

    for (const def of engineDefs) {
      const launchOpts = { headless: true, timeout: 15000 };
      if (def.executablePath && fs.existsSync(def.executablePath)) {
        launchOpts.executablePath = def.executablePath;
      }
      const browser = await def.launcher.launch(launchOpts);
      try {
        const version = browser.version();
        const heldKey = await runHeldKey(browser, url);
        const heldPointer = await runHeldPointer(browser, url);
        report.reportingOrder164[def.key] = { version, heldKey, heldPointer };

        if (def.key === 'chromium') {
          const heldTouch = await runChromiumHeldTouch(browser, url);
          const cases = {};
          for (const [label, blockPage, swipe] of [
            ['idle-tap', false, false],
            ['idle-pan', false, true],
            ['blocked-tap', true, false],
            ['blocked-pan', true, true],
          ]) {
            const runs = [];
            for (let t = 1; t <= TRIALS; t++) {
              runs.push({ trial: t, ...(await runChromiumTouchCase(browser, url, blockPage, swipe)) });
            }
            cases[label] = {
              summary: {
                trials: runs.length,
                scrollMovedCount: runs.filter((r) => r.scrollMoved).length,
                matchingCancelCount: runs.filter((r) => r.matchingCancel).length,
                nonzeroInteractionIdCount: runs.filter((r) => (r.pointerdown?.interactionId || 0) > 0).length,
                interactionIds: runs.map((r) => r.pointerdown?.interactionId ?? null),
                durationMs: stats(runs.map((r) => r.pointerdown?.durationMs)),
                inputDelayMs: stats(runs.map((r) => r.inputDelayMs)),
                processingMs: stats(runs.map((r) => r.processingMs)),
                proposedFallbackMs: stats(runs.map((r) => r.proposedFallbackMs)),
              },
              runs,
            };
          }
          report.blockedPan169 = { browser: `Chromium ${version}`, heldTouch, cases };
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const outPath = path.join(RESULTS_DIR, 'event_timing_order_and_pan.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log('Wrote:', outPath);
  console.log(
    JSON.stringify(
      {
        reportingOrder164: report.reportingOrder164,
        blockedPan169Summary: {
          browser: report.blockedPan169.browser,
          heldTouch: report.blockedPan169.heldTouch,
          cases: Object.fromEntries(
            Object.entries(report.blockedPan169.cases).map(([k, v]) => [k, v.summary])
          ),
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
