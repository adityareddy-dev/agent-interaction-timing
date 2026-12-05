/**
 * Event Timing #169 follow-up: which page-observable signals mark that a composited
 * scroll started before `pointerdown` was dispatched (`npm run repro:scroll-start-169`).
 *
 * w3c/event-timing#169 asks whether "a composited scroll started before dispatch" can be
 * defined with easily available, speccable concepts, for example `pointercancel` and
 * `event.timeStamp`. This probe records, for every trial, the full sequence of trusted
 * pointer, touch, and scroll events (dispatch time, `timeStamp`, `cancelable`), the page's
 * scroll offset at the moment `pointerdown` and `touchstart` are dispatched, and every
 * Event Timing entry, in three cases:
 *   idle-pan     vertical touch swipe on an idle page
 *   blocked-pan  the same swipe started during a 350 ms main-thread task
 *   blocked-tap  a tap started during the same task (control, no scroll)
 *
 * Two listener variants run per case so the result does not depend on touch listeners:
 *   pointer      capture-phase passive pointer listeners only (same as the #169 run)
 *   pointer+touch  adds capture-phase passive touchstart/touchmove/touchend listeners
 *
 * Touch input is dispatched with CDP `Input.dispatchTouchEvent` because Playwright's public
 * touchscreen API exposes tap only, so this runs on Chromium-family browsers.
 *
 * Writes: harness/results/scroll_start_signals_169.json
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const TRIALS = Number(process.env.ET_TRIALS || 5);
if (!Number.isInteger(TRIALS) || TRIALS < 1 || TRIALS > 30) {
  throw new Error('ET_TRIALS must be an integer between 1 and 30');
}
const BLOCK_MS = 350;

function findPlaywrightChromium() {
  const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) return undefined;
  const dirs = fs
    .readdirSync(cacheDir)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const d of dirs) {
    for (const rel of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    ]) {
      const p = path.join(cacheDir, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

const BROWSERS = [
  { key: 'chromium-playwright', executablePath: process.env.CHROMIUM_BIN || findPlaywrightChromium() },
  {
    key: 'chrome-stable',
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  },
].filter((b) => b.executablePath && fs.existsSync(b.executablePath));

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Event Timing #169 scroll-start signals</title>
  <style>
    html { font: 14px system-ui; touch-action: pan-y; }
    body { min-height: 4000px; margin: 0; background: repeating-linear-gradient(#fff 0 190px, #d9e8f5 190px 205px); }
  </style>
</head>
<body>
  <script>
    'use strict';
    const params = new URLSearchParams(location.search);
    const withTouch = params.get('touch') === '1';
    const supported = PerformanceObserver.supportedEntryTypes || [];
    const log = window.__LOG__ = { ua: navigator.userAgent, withTouch, dom: [], entries: [], tasks: [] };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        log.entries.push({
          name: e.name,
          startTime: e.startTime,
          duration: e.duration,
          processingStart: e.processingStart,
          processingEnd: e.processingEnd,
          interactionId: e.interactionId ?? 0,
          cancelable: e.cancelable ?? null,
        });
      }
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
    const names = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'scroll', 'scrollend'];
    if (withTouch) names.push('touchstart', 'touchmove', 'touchend', 'touchcancel');
    for (const name of names) {
      addEventListener(name, (e) => {
        log.dom.push({
          name,
          at: performance.now(),
          stamp: e.timeStamp,
          cancelable: e.cancelable,
          isTrusted: e.isTrusted,
          pointerType: e.pointerType ?? null,
          scrollY: window.scrollY,
        });
      }, { capture: true, passive: true });
    }
    window.__ARM_BLOCK__ = (delayMs, durationMs) => {
      setTimeout(() => {
        const start = performance.now();
        const end = start + durationMs;
        while (performance.now() < end) {}
        log.tasks.push({ start, end: performance.now() });
      }, delayMs);
    };
    window.__SNAPSHOT__ = () => log;
  </script>
</body>
</html>
`;

function round1(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
}

function stats(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return { n: 0, min: null, median: null, max: null };
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return { n: nums.length, min: round1(nums[0]), median: round1(median), max: round1(nums[nums.length - 1]) };
}

async function runTrial(browser, url, { blockPage, swipe, withTouch }) {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 800, height: 640 } });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  try {
    await page.goto(`${url}?touch=${withTouch ? 1 : 0}`, { timeout: 15000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (blockPage) await page.evaluate((ms) => window.__ARM_BLOCK__(60, ms), BLOCK_MS);
    await sleep(125);
    const moves = swipe ? [460, 415, 350, 275, 200, 125] : [460];
    const steps = [...moves.map((y, i) => [i ? 'touchMove' : 'touchStart', y]), ['touchEnd', moves.at(-1)]];
    const sent = await Promise.allSettled(
      steps.map(async ([type, y], i) => {
        await sleep(i * 18);
        return client.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x: 150, y, id: 1 }],
          timestamp: Date.now() / 1000,
        });
      })
    );
    const failed = sent.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    await sleep(650);
    const log = await page.evaluate(() => window.__SNAPSHOT__());
    const trusted = log.dom.filter((e) => e.isTrusted);
    const first = (name) => trusted.find((e) => e.name === name) || null;
    const down = first('pointerdown');
    const up = first('pointerup');
    const cancel = first('pointercancel');
    const tStart = first('touchstart');
    const tMoves = trusted.filter((e) => e.name === 'touchmove');
    const firstScroll = first('scroll');
    const task = log.tasks[0] || null;
    const etDown = log.entries.find((e) => e.name === 'pointerdown') || null;
    const etUp = log.entries.find((e) => e.name === 'pointerup') || null;
    const etCancel = log.entries.find((e) => e.name === 'pointercancel') || null;
    const etTouchStart = log.entries.find((e) => e.name === 'touchstart') || null;
    const maxScrollY = trusted.reduce((m, e) => Math.max(m, e.scrollY), 0);
    return {
      inputDuringTask: !!(task && down && down.stamp >= task.start && down.stamp < task.end),
      maxScrollY: round1(maxScrollY),
      sequence: trusted
        .filter((e) => e.name !== 'pointermove' && e.name !== 'touchmove' && e.name !== 'scroll')
        .map((e) => e.name),
      counts: {
        pointermove: trusted.filter((e) => e.name === 'pointermove').length,
        touchmove: tMoves.length,
        scroll: trusted.filter((e) => e.name === 'scroll').length,
      },
      pointerdown: down
        ? {
            timeStamp: round1(down.stamp),
            dispatchedAt: round1(down.at),
            scrollYAtDispatch: round1(down.scrollY),
            cancelable: down.cancelable,
          }
        : null,
      pointerup: up ? { timeStamp: round1(up.stamp), dispatchedAt: round1(up.at), scrollYAtDispatch: round1(up.scrollY) } : null,
      pointercancel: cancel
        ? { timeStamp: round1(cancel.stamp), dispatchedAt: round1(cancel.at), scrollYAtDispatch: round1(cancel.scrollY) }
        : null,
      touchstart: tStart
        ? { timeStamp: round1(tStart.stamp), cancelable: tStart.cancelable, scrollYAtDispatch: round1(tStart.scrollY) }
        : null,
      touchmoveCancelable: tMoves.map((e) => e.cancelable),
      firstScroll: firstScroll ? { timeStamp: round1(firstScroll.stamp), dispatchedAt: round1(firstScroll.at), scrollY: round1(firstScroll.scrollY) } : null,
      task: task ? { start: round1(task.start), end: round1(task.end) } : null,
      eventTiming: {
        pointerdown: etDown
          ? {
              startTime: round1(etDown.startTime),
              processingStart: round1(etDown.processingStart),
              duration: round1(etDown.duration),
              interactionId: etDown.interactionId,
            }
          : null,
        pointerup: etUp ? { startTime: round1(etUp.startTime), duration: round1(etUp.duration), interactionId: etUp.interactionId } : null,
        pointercancel: etCancel ? { startTime: round1(etCancel.startTime), duration: round1(etCancel.duration) } : null,
        touchstart: etTouchStart
          ? { startTime: round1(etTouchStart.startTime), duration: round1(etTouchStart.duration), cancelable: etTouchStart.cancelable }
          : null,
      },
    };
  } finally {
    await client.detach();
    await context.close();
  }
}

function summarize(runs) {
  const seqs = {};
  for (const r of runs) {
    const k = r.sequence.join(' > ');
    seqs[k] = (seqs[k] || 0) + 1;
  }
  return {
    trials: runs.length,
    inputDuringTask: runs.filter((r) => r.inputDuringTask).length,
    scrolled: runs.filter((r) => r.maxScrollY > 0).length,
    pointercancelFired: runs.filter((r) => r.pointercancel).length,
    pointerupFired: runs.filter((r) => r.pointerup).length,
    scrolledBeforePointerdownDispatch: runs.filter((r) => (r.pointerdown?.scrollYAtDispatch || 0) > 0).length,
    scrollYAtPointerdownDispatch: stats(runs.map((r) => r.pointerdown?.scrollYAtDispatch)),
    scrollYAtPointerupDispatch: stats(runs.map((r) => r.pointerup?.scrollYAtDispatch)),
    touchstartCancelableFalse: runs.filter((r) => r.touchstart && r.touchstart.cancelable === false).length,
    anyTouchmoveCancelableFalse: runs.filter((r) => r.touchmoveCancelable.some((c) => c === false)).length,
    pointerdownTimeStampEqualsStartTime: runs.filter(
      (r) => r.pointerdown && r.eventTiming.pointerdown && Math.abs(r.pointerdown.timeStamp - r.eventTiming.pointerdown.startTime) <= 1
    ).length,
    pointerdownDispatchLagMs: stats(runs.map((r) => (r.pointerdown ? r.pointerdown.dispatchedAt - r.pointerdown.timeStamp : null))),
    firstScrollDispatchMinusPointerdownTimeStampMs: stats(
      runs.map((r) => (r.firstScroll && r.pointerdown ? r.firstScroll.dispatchedAt - r.pointerdown.timeStamp : null))
    ),
    pointerdownInteractionIdNonzero: runs.filter((r) => (r.eventTiming.pointerdown?.interactionId || 0) > 0).length,
    pointerdownDurationMs: stats(runs.map((r) => r.eventTiming.pointerdown?.duration)),
    sequences: seqs,
  };
}

async function main() {
  if (!BROWSERS.length) throw new Error('No Chromium-family browser found. Set CHROMIUM_BIN or CHROME_BIN.');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(FIXTURE_HTML);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/probe.html`;
  const report = {
    measuredAtUtc: new Date().toISOString(),
    platform: `${os.platform()}-${os.arch()}`,
    trialsPerCell: TRIALS,
    blockMs: BLOCK_MS,
    note: 'Touch input via CDP Input.dispatchTouchEvent (Chromium-family only). All listeners are capture-phase and passive. html has touch-action: pan-y.',
    browsers: {},
  };
  try {
    for (const def of BROWSERS) {
      const browser = await chromium.launch({ headless: true, executablePath: def.executablePath, timeout: 15000 });
      try {
        const out = { version: browser.version(), cells: {} };
        for (const variant of ['pointer', 'pointer+touch']) {
          for (const [label, blockPage, swipe] of [
            ['idle-pan', false, true],
            ['blocked-pan', true, true],
            ['blocked-tap', true, false],
          ]) {
            const runs = [];
            for (let t = 1; t <= TRIALS; t++) {
              runs.push({ trial: t, ...(await runTrial(browser, url, { blockPage, swipe, withTouch: variant === 'pointer+touch' })) });
            }
            out.cells[`${variant} / ${label}`] = { summary: summarize(runs), runs };
          }
        }
        report.browsers[def.key] = out;
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const outPath = path.join(RESULTS_DIR, 'scroll_start_signals_169.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log('Wrote:', outPath);
  for (const [b, out] of Object.entries(report.browsers)) {
    console.log(`\n${b} ${out.version}`);
    for (const [cell, { summary }] of Object.entries(out.cells)) {
      const { sequences, ...rest } = summary;
      console.log(cell, JSON.stringify(rest));
      console.log('   sequences', JSON.stringify(sequences));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
