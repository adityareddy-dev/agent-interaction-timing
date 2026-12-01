/**
 * Live Soft Navigations Cross-SDK Comparison Fixture (`npm run repro:softnavs`)
 *
 * Compares what `web-vitals` v6.2.3 emits alongside the exact context/attribute
 * extraction logic of:
 *   1. `open-telemetry/opentelemetry-browser#512` (merged Nov 5, 2026)
 *   2. `grafana/faro-web-sdk#2370` (open PR by nus3)
 *
 * Runs on an identical SPA route-changing user click across:
 *   - Chrome 158.0.8127.38 (supports soft-navigation API)
 *   - Firefox 157.0 (Gecko, no soft-navigation API)
 *   - WebKit 27.2 (Safari engine, no soft-navigation API)
 *
 * Writes reproducible trace JSON to:
 *   harness/results/soft_nav_comparison.json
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
const WEB_VITALS_JS = fs.readFileSync(
  path.join(ROOT, 'node_modules/web-vitals/dist/web-vitals.attribution.iife.js'),
  'utf8'
);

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

const SPA_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Soft Navigation Cross-SDK Comparison Fixture</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; }
    .hero { width: 720px; height: 280px; background: #18181b; color: #f4f4f5; padding: 28px; font-size: 32px; margin-top: 16px; }
    button { padding: 10px 18px; font-size: 16px; cursor: pointer; }
  </style>
</head>
<body>
  <nav>
    <button id="btn-nav-checkout" type="button">Go to /checkout-route</button>
    <button id="btn-post-click" type="button">Interact on route (90ms)</button>
  </nav>
  <main id="app">
    <div class="hero" id="landing-hero">Initial Landing Route Hero Banner</div>
  </main>
  <script src="/web-vitals.iife.js"></script>
  <script>
    function burnCpu(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }

    // Exact soft-nav capability check from open-telemetry/opentelemetry-browser#512
    function otelIsSoftNavSupported() {
      return (
        typeof PerformanceObserver !== 'undefined' &&
        (PerformanceObserver.supportedEntryTypes || []).includes('soft-navigation') &&
        typeof globalThis.PerformanceSoftNavigation?.prototype?.getLargestInteractionContentfulPaint === 'function'
      );
    }

    // Exact attribute projection from open-telemetry/opentelemetry-browser#512
    function projectOtel512(metric, reportSoftNavs) {
      const softNavsActive = Boolean(reportSoftNavs) && otelIsSoftNavSupported();
      const attrs = {
        'browser.web_vital.name': metric.name,
        'browser.web_vital.value': Math.round(metric.value * 10) / 10,
        'browser.web_vital.navigation_type': metric.navigationType,
      };
      if (metric.navigationId) {
        attrs['browser.web_vital.navigation_id'] = metric.navigationId;
      }
      if (softNavsActive && metric.navigationURL !== undefined) {
        attrs['browser.web_vital.navigation_url'] = metric.navigationURL;
      }
      return attrs;
    }

    // Exact context projection from grafana/faro-web-sdk#2370 (current PR)
    function projectFaro2370(metric, reportSoftNavs) {
      if (metric.name === 'TTFB' && metric.navigationType === 'soft-navigation') {
        return null;
      }
      const ctx = {
        name: metric.name,
        value: Math.round(metric.value * 10) / 10,
        navigation_type: metric.navigationType,
      };
      if (reportSoftNavs) {
        ctx['navigation_id'] = String(metric.navigationId);
        if (metric.navigationURL) {
          ctx['navigation_url'] = metric.navigationURL;
        }
      }
      return ctx;
    }

    // Guarded Faro projection applying the exact review fix (if metric.navigationId + isSoftNavSupported + reportSoftNavs: false on onTTFB)
    function projectFaro2370Guarded(metric, reportSoftNavs) {
      const softNavsActive = Boolean(reportSoftNavs) && otelIsSoftNavSupported();
      const ctx = {
        name: metric.name,
        value: Math.round(metric.value * 10) / 10,
        navigation_type: metric.navigationType,
      };
      if (reportSoftNavs) {
        if (metric.navigationId) {
          ctx['navigation_id'] = String(metric.navigationId);
        }
        if (softNavsActive && metric.navigationURL) {
          ctx['navigation_url'] = metric.navigationURL;
        }
      }
      return ctx;
    }

    window.__SOFTNAV_TRACE__ = {
      ua: navigator.userAgent,
      locationStart: location.href,
      locationEnd: null,
      supportsSoftNavEntry: typeof PerformanceObserver !== 'undefined' && (PerformanceObserver.supportedEntryTypes || []).includes('soft-navigation'),
      otelIsSoftNavSupported: otelIsSoftNavSupported(),
      softNavEntries: [],
      rawWebVitals: [],
      otel512Emissions: [],
      faro2370Emissions: [],
      faro2370GuardedEmissions: [],
    };

    if (window.__SOFTNAV_TRACE__.supportsSoftNavEntry) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__SOFTNAV_TRACE__.softNavEntries.push({
            name: e.name,
            startTime: Math.round(e.startTime * 10) / 10,
            navigationId: e.navigationId ?? null,
          });
        }
      }).observe({ type: 'soft-navigation', buffered: true });
    }

    const opts = { reportAllChanges: true, reportSoftNavs: true };
    const ttfbOtelOpts = { reportAllChanges: true, reportSoftNavs: false };

    function recordMetric(metric, skipOtelTtfb = false) {
      window.__SOFTNAV_TRACE__.rawWebVitals.push({
        name: metric.name,
        value: Math.round(metric.value * 10) / 10,
        navigationType: metric.navigationType,
        navigationId: metric.navigationId ?? null,
        navigationURL: metric.navigationURL ?? null,
        currentHrefAtEmit: location.href,
      });
      if (!skipOtelTtfb) {
        window.__SOFTNAV_TRACE__.otel512Emissions.push(projectOtel512(metric, true));
        window.__SOFTNAV_TRACE__.faro2370GuardedEmissions.push(projectFaro2370Guarded(metric, true));
      }
      const faro = projectFaro2370(metric, true);
      if (faro) window.__SOFTNAV_TRACE__.faro2370Emissions.push(faro);
    }

    const wv = window.webVitals;
    wv.onFCP((m) => recordMetric(m), opts);
    wv.onLCP((m) => recordMetric(m), opts);
    wv.onCLS((m) => recordMetric(m), opts);
    wv.onINP((m) => recordMetric(m), opts);
    wv.onTTFB((m) => {
      // OTel #512 and guarded Faro pass reportSoftNavs: false on onTTFB
      window.__SOFTNAV_TRACE__.otel512Emissions.push(projectOtel512(m, true));
      window.__SOFTNAV_TRACE__.faro2370GuardedEmissions.push(projectFaro2370Guarded(m, true));
    }, ttfbOtelOpts);
    wv.onTTFB((m) => {
      // Faro #2370 passes reportSoftNavs: true to onTTFB and filters navigationType === 'soft-navigation'
      const faro = projectFaro2370(m, true);
      if (faro) window.__SOFTNAV_TRACE__.faro2370Emissions.push(faro);
    }, opts);

    document.getElementById('btn-nav-checkout').addEventListener('click', () => {
      history.pushState({ route: 'checkout' }, '', '/checkout-route');
      const main = document.getElementById('app');
      main.innerHTML = '';
      const hero = document.createElement('section');
      hero.className = 'hero';
      hero.id = 'checkout-hero';
      hero.style.background = '#064e3b';
      hero.textContent = 'Checkout Route Loaded - New Large Contentful Paint Element for Soft Navigation Verification';
      main.appendChild(hero);
      window.__SOFTNAV_TRACE__.locationEnd = location.href;
    });

    document.getElementById('btn-post-click').addEventListener('click', () => {
      burnCpu(90);
      const el = document.getElementById('checkout-hero') || document.getElementById('landing-hero');
      el.setAttribute('data-clicked', '1');
      el.textContent += ' [clicked]';
    });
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
  res.end(SPA_HTML);
});

await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const startUrl = `http://127.0.0.1:${port}/landing-route?token=secret123`;

async function runEngine(label, launcher, opts = {}) {
  const browser = await launcher.launch({ headless: true, ...opts });
  const version = browser.version();
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const page = await ctx.newPage();
  try {
    await page.goto(startUrl, { waitUntil: 'load' });
    await page.waitForTimeout(400);
    // Route-changing click (triggers Soft Navigation on Chromium 151+ with soft-nav heuristics)
    await page.click('#btn-nav-checkout');
    await page.waitForTimeout(500);
    // Interaction on the new route (/checkout-route)
    await page.click('#btn-post-click');
    await page.waitForTimeout(500);
    const trace = await page.evaluate(() => window.__SOFTNAV_TRACE__);

    // Compute discrepancies between OTel #512, Faro #2370 current, and Faro #2370 guarded on this engine
    const faroPlaceholderZeros = trace.faro2370Emissions.filter((x) => x.navigation_id === '0').length;
    const faroGuardedPlaceholderZeros = trace.faro2370GuardedEmissions.filter((x) => x.navigation_id === '0').length;
    const otelPlaceholderZeros = trace.otel512Emissions.filter((x) => x['browser.web_vital.navigation_id'] === 0).length;
    const faroStaleLandingUrlsOnUnsupportedEngine = trace.otelIsSoftNavSupported
      ? 0
      : trace.rawWebVitals.filter(
          (r) => r.currentHrefAtEmit.includes('/checkout-route') && r.navigationURL && r.navigationURL.includes('/landing-route')
        ).length;
    const faroGuardedUrlsEmitted = trace.faro2370GuardedEmissions.filter((x) => 'navigation_url' in x).length;
    const otelUrlsEmitted = trace.otel512Emissions.filter((x) => 'browser.web_vital.navigation_url' in x).length;
    const faroUrlsEmitted = trace.faro2370Emissions.filter((x) => 'navigation_url' in x).length;

    return {
      label,
      browserVersion: version,
      supportsSoftNavEntry: trace.supportsSoftNavEntry,
      otelIsSoftNavSupported: trace.otelIsSoftNavSupported,
      softNavEntriesObserved: trace.softNavEntries,
      discrepancySummary: {
        otelEmissionsCount: trace.otel512Emissions.length,
        faroEmissionsCount: trace.faro2370Emissions.length,
        faroGuardedEmissionsCount: trace.faro2370GuardedEmissions.length,
        otelPlaceholderZeroNavIds: otelPlaceholderZeros,
        faroPlaceholderZeroNavIds: faroPlaceholderZeros,
        faroGuardedPlaceholderZeroNavIds: faroGuardedPlaceholderZeros,
        otelNavUrlsEmitted: otelUrlsEmitted,
        faroNavUrlsEmitted: faroUrlsEmitted,
        faroGuardedNavUrlsEmitted: faroGuardedUrlsEmitted,
        faroStaleLandingUrlsOnUnsupportedEngine,
        faroGuardedStaleLandingUrlsOnUnsupportedEngine: trace.otelIsSoftNavSupported ? 0 : faroGuardedUrlsEmitted,
      },
      otel512Sample: trace.otel512Emissions.slice(-4),
      faro2370Sample: trace.faro2370Emissions.slice(-4),
      faro2370GuardedSample: trace.faro2370GuardedEmissions.slice(-4),
    };
  } finally {
    await ctx.close();
    await browser.close();
  }
}

try {
  const results = [];
  if (fs.existsSync(CHROME)) {
    results.push(await runEngine('chrome_158_softnavs', chromium, {
      executablePath: CHROME,
      args: ['--enable-features=SoftNavigationHeuristics'],
    }));
  }
  const ffBin = process.env.FIREFOX_BIN || findPlaywrightBinary('firefox-', ['firefox/Nightly.app/Contents/MacOS/firefox', 'firefox/firefox']);
  results.push(await runEngine('firefox_157_gecko', firefox, ffBin ? { executablePath: ffBin } : {}));
  const wkBin = process.env.WEBKIT_BIN || findPlaywrightBinary('webkit-', ['pw_run.sh', 'Playwright.app/Contents/MacOS/Playwright']);
  results.push(await runEngine('webkit_27_safari', webkit, wkBin ? { executablePath: wkBin } : {}));

  const out = { measuredAtUtc: new Date().toISOString(), engines: results };
  const outPath = path.join(RESULTS_DIR, 'soft_nav_comparison.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  srv.close();
}
