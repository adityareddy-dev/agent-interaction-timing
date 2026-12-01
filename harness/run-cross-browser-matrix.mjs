/**
 * Cross-Engine Browser Compatibility Sweep (`npm run repro:browsers`)
 *
 * Runs identical interaction fixtures (S1 synthetic click, S2 fast automated click,
 * S3 slow automated click, plus web-vitals v6 `reportSoftNavs` capability probe)
 * across:
 *   1. Google Chrome 158 (default flags, no WebMCP flags)
 *   2. Firefox (Gecko via Playwright)
 *   3. WebKit / Safari engine (via Playwright)
 *
 * Exports reproducible JSON trace to:
 *   harness/results/cross_browser_matrix.json
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.resolve(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function findPlaywrightBinary(prefix, candidates) {
  const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) return undefined;
  const dirs = fs.readdirSync(cacheDir).filter((d) => d.startsWith(prefix)).sort().reverse();
  for (const d of dirs) {
    for (const rel of candidates) {
      const p = path.join(cacheDir, d, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}
const WEB_VITALS_JS = fs.readFileSync(
  path.join(ROOT, 'node_modules/web-vitals/dist/web-vitals.attribution.iife.js'),
  'utf8'
);

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Cross-Engine Interaction Timing Fixture</title></head>
<body>
  <button id="btn-fast" type="button">Fast (55ms)</button>
  <button id="btn-slow" type="button">Slow (210ms)</button>
  <div id="out">ready</div>
  <script src="/web-vitals.iife.js"></script>
  <script>
    function burnCpu(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }

    window.__MATRIX__ = {
      ua: navigator.userAgent,
      hasModelContext: Boolean(document.modelContext),
      supportedEntryTypes: typeof PerformanceObserver !== 'undefined' ? (PerformanceObserver.supportedEntryTypes || []) : [],
      clicks: [],
      eventTiming: [],
      loafs: [],
      inpsDefault: [],
      inpsSoftNavOpt: [],
    };

    const supported = window.__MATRIX__.supportedEntryTypes;
    if (supported.includes('event')) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__MATRIX__.eventTiming.push({
            name: e.name,
            startTime: Math.round(e.startTime * 10) / 10,
            duration: Math.round(e.duration * 10) / 10,
            interactionId: e.interactionId ?? 0,
            targetId: e.target?.id || null,
          });
        }
      }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
    }
    if (supported.includes('long-animation-frame')) {
      new PerformanceObserver((list) => {
        for (const l of list.getEntries()) {
          window.__MATRIX__.loafs.push({
            startTime: Math.round(l.startTime * 10) / 10,
            duration: Math.round(l.duration * 10) / 10,
            blockingDuration: Math.round(l.blockingDuration * 10) / 10,
            invokers: (l.scripts || []).map((s) => s.invoker).filter(Boolean),
          });
        }
      }).observe({ type: 'long-animation-frame', buffered: true });
    }

    if (window.webVitals && typeof window.webVitals.onINP === 'function') {
      window.webVitals.onINP((m) => {
        window.__MATRIX__.inpsDefault.push({
          value: Math.round(m.value),
          rating: m.rating,
          navigationType: m.navigationType,
          navigationId: m.navigationId ?? null,
          navigationURL: m.navigationURL ?? null,
          target: m.attribution?.interactionTarget || null,
        });
      }, { reportAllChanges: true });

      window.webVitals.onINP((m) => {
        window.__MATRIX__.inpsSoftNavOpt.push({
          value: Math.round(m.value),
          rating: m.rating,
          navigationType: m.navigationType,
          navigationId: m.navigationId ?? null,
          navigationURL: m.navigationURL ?? null,
          target: m.attribution?.interactionTarget || null,
        });
      }, { reportAllChanges: true, reportSoftNavs: true });
    }

    document.getElementById('btn-fast').addEventListener('click', (ev) => {
      burnCpu(55);
      window.__MATRIX__.clicks.push({ id: 'btn-fast', isTrusted: ev.isTrusted });
      document.getElementById('out').textContent = 'fast-' + window.__MATRIX__.clicks.length;
    });

    document.getElementById('btn-slow').addEventListener('click', (ev) => {
      burnCpu(210);
      window.__MATRIX__.clicks.push({ id: 'btn-slow', isTrusted: ev.isTrusted });
      document.getElementById('out').textContent = 'slow-' + window.__MATRIX__.clicks.length;
    });

    window.__runSynthetic = () => {
      document.getElementById('btn-slow').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    };
  </script>
</body>
</html>`;

const srv = http.createServer((req, res) => {
  const u = (req.url || '/').split('?')[0];
  if (u === '/web-vitals.iife.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(WEB_VITALS_JS);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(FIXTURE_HTML);
});

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const url = `http://127.0.0.1:${port}/landing-route?token=secret123`;

async function runEngine(label, launcher, launchOpts = {}) {
  const browser = await launcher.launch({ headless: true, ...launchOpts });
  const version = browser.version();
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(300);

    // S1: Synthetic JS dispatchEvent('click') (210 ms)
    await page.evaluate(() => window.__runSynthetic());
    await page.waitForTimeout(350);
    const snapS1 = await page.evaluate(() => ({
      clicks: [...window.__MATRIX__.clicks],
      etWithId: window.__MATRIX__.eventTiming.filter((e) => e.interactionId > 0),
      inpsDefault: [...window.__MATRIX__.inpsDefault],
    }));

    // S2: Automated fast click via Playwright mouse (55 ms)
    await page.click('#btn-fast');
    await page.waitForTimeout(450);
    const snapS2 = await page.evaluate(() => ({
      clicks: [...window.__MATRIX__.clicks],
      etWithId: window.__MATRIX__.eventTiming.filter((e) => e.interactionId > 0),
      inpsDefault: [...window.__MATRIX__.inpsDefault],
    }));

    // Simulate SPA route pushState before S3 slow click to test reportSoftNavs navigationURL behavior
    await page.evaluate(() => history.pushState({}, '', '/checkout-route'));
    await page.click('#btn-slow');
    await page.waitForTimeout(500);
    const full = await page.evaluate(() => window.__MATRIX__);

    return {
      label,
      browserVersion: version,
      userAgent: full.ua,
      capabilities: {
        hasModelContext: full.hasModelContext,
        supportsEventTiming: full.supportedEntryTypes.includes('event'),
        supportsLoaf: full.supportedEntryTypes.includes('long-animation-frame'),
        supportsSoftNavigation: full.supportedEntryTypes.includes('soft-navigation'),
      },
      S1_synthetic_dispatchEvent: {
        isTrusted: snapS1.clicks[0]?.isTrusted ?? null,
        eventTimingWithInteractionIdCount: snapS1.etWithId.length,
        webVitalsInpCount: snapS1.inpsDefault.length,
      },
      S2_automated_fast_click_55ms: {
        isTrusted: snapS2.clicks[1]?.isTrusted ?? null,
        eventTimingWithInteractionIdCount: snapS2.etWithId.length,
        latestEventTiming: snapS2.etWithId[snapS2.etWithId.length - 1] || null,
        latestWebVitalsInp: snapS2.inpsDefault[snapS2.inpsDefault.length - 1] || null,
      },
      S3_automated_slow_click_210ms_after_pushState: {
        isTrusted: full.clicks[2]?.isTrusted ?? null,
        eventTimingWithInteractionIdCount: full.eventTiming.filter((e) => e.interactionId > 0).length,
        latestEventTiming: full.eventTiming.filter((e) => e.interactionId > 0).slice(-1)[0] || null,
        loafsObserved: full.loafs.length,
        latestLoaf: full.loafs.slice(-1)[0] || null,
        webVitalsDefaultSequence: full.inpsDefault,
        webVitalsReportSoftNavsSequence: full.inpsSoftNavOpt,
      },
    };
  } finally {
    await ctx.close();
    await browser.close();
  }
}

const report = {
  measuredAtUtc: new Date().toISOString(),
  engines: [],
};

try {
  if (fs.existsSync(CHROME)) {
    report.engines.push(await runEngine('chrome_158_default_flags', chromium, { executablePath: CHROME }));
  }
  const ffBin = process.env.FIREFOX_BIN || findPlaywrightBinary('firefox-', ['firefox/Nightly.app/Contents/MacOS/firefox', 'firefox/firefox']);
  report.engines.push(await runEngine('firefox_gecko', firefox, ffBin ? { executablePath: ffBin } : {}));
  const wkBin = process.env.WEBKIT_BIN || findPlaywrightBinary('webkit-', ['pw_run.sh', 'Playwright.app/Contents/MacOS/Playwright']);
  report.engines.push(await runEngine('webkit_safari_engine', webkit, wkBin ? { executablePath: wkBin } : {}));

  const outPath = path.join(RESULTS_DIR, 'cross_browser_matrix.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  srv.close();
}
