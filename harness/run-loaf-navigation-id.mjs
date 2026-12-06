/**
 * Long Animation Frames #52 probe: when Chromium captures `navigationId` for
 * `PerformanceLongAnimationFrameTiming` and `PerformanceScriptTiming` across
 * soft-navigation boundaries (`npm run repro:loaf-nav-id`).
 *
 * w3c/long-animation-frames#52 asks whether `navigationId` should be captured when
 * scripts or frames start rather than at entry creation / end of paint.
 *
 * This harness runs four deterministic cases on Chromium-family browsers with
 * SoftNavigationHeuristics enabled:
 *   1. same-frame-soft-nav       click handler burns 75 ms, mounts DOM, calls pushState
 *                                -> compares Event Timing navigationId vs LoAF and script navigationId.
 *   2. mid-frame-late-pushstate  Frame 1 paints under nav0; in Frame 2, script1 starts under nav0
 *                                and calls pushState, then script2 runs in the same animation frame.
 *   3. prenav-presentation-race  Frame 1 burns 75 ms and mounts an `elementtiming` hero with NO
 *                                pushState yet; a post-rAF MessageChannel task calls pushState
 *                                between Frame 1's paintTime and presentationTime.
 *                                Compares Element Timing (uses paint_timing.cc:375 snapshot) vs
 *                                LoAF and its click script (reads live NavigationId at flush).
 *   4. same-origin-iframe-script Click triggers soft nav and schedules a child-defined rAF callback
 *                                in a same-origin iframe (`windowAttribution === "descendant"`),
 *                                comparing child iframe navigationId vs script.navigationId.
 *
 * Writes: harness/results/loaf_navigation_id_52.json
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

const TRIALS = Number(process.env.LOAF_TRIALS || 5);
if (!Number.isInteger(TRIALS) || TRIALS < 1 || TRIALS > 30) {
  throw new Error('LOAF_TRIALS must be an integer between 1 and 30');
}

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
  {
    key: 'chrome-stable',
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  },
  {
    key: 'chromium-playwright',
    executablePath: process.env.CHROMIUM_BIN || findPlaywrightChromium(),
  },
].filter((b) => b.executablePath && fs.existsSync(b.executablePath));

const IFRAME_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Same-origin child iframe</title></head>
<body>
  <div id="child">child-initial</div>
  <script>
    'use strict';
    window.__CHILD_NAV_ID__ = performance.getEntriesByType('navigation')[0]?.navigationId ?? null;
    window.__SCHEDULE_CHILD_RAF__ = function scheduleChildRaf(burnMs) {
      window.requestAnimationFrame(function childFrameCallback() {
        const end = performance.now() + burnMs;
        while (performance.now() < end) {}
        document.getElementById('child').textContent = 'child-ran-' + Math.round(performance.now());
      });
    };
  </script>
</body>
</html>
`;

const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>LoAF #52 navigationId capture probe</title>
  <style>
    body { font: 16px system-ui; margin: 16px; }
    .hero { width: 720px; height: 320px; background: #1e293b; color: #f8fafc; padding: 24px; font-size: 30px; margin-top: 12px; }
  </style>
</head>
<body>
  <button id="btn-case1">Case 1: same-frame-soft-nav</button>
  <button id="btn-case2">Case 2: mid-frame-late-pushstate</button>
  <button id="btn-case3">Case 3: prenav-presentation-race</button>
  <button id="btn-case4">Case 4: same-origin-iframe-script</button>
  <iframe id="child-frame" src="/iframe.html" width="220" height="60"></iframe>
  <main id="app"><div class="hero" id="initial-hero">Initial route content</div></main>
  <script>
    'use strict';
    function round1(v) {
      return typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null;
    }
    function burn(ms) {
      const end = performance.now() + ms;
      while (performance.now() < end) {}
    }
    function mountHero(label, elementTimingTag) {
      const app = document.getElementById('app');
      app.innerHTML = '';
      const section = document.createElement('section');
      section.className = 'hero';
      if (elementTimingTag) section.setAttribute('elementtiming', elementTimingTag);
      section.textContent = label + ' — ' + 'Updated Soft Navigation Content '.repeat(6);
      app.appendChild(section);
    }

    const log = window.__LOG__ = {
      ua: navigator.userAgent,
      initialNavId: performance.getEntriesByType('navigation')[0]?.navigationId ?? null,
      supported: PerformanceObserver.supportedEntryTypes || [],
      marks: {},
      events: [],
      softNavs: [],
      icps: [],
      elements: [],
      loafs: [],
    };

    for (const type of ['event', 'soft-navigation', 'interaction-contentful-paint', 'element', 'long-animation-frame']) {
      if (!log.supported.includes(type)) continue;
      const opts = type === 'event' ? { type, durationThreshold: 16, buffered: true } : { type, buffered: true };
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (type === 'event') {
            log.events.push({
              name: e.name,
              startTime: round1(e.startTime),
              processingStart: round1(e.processingStart),
              duration: round1(e.duration),
              interactionId: e.interactionId ?? 0,
              navigationId: e.navigationId ?? null,
            });
          } else if (type === 'soft-navigation') {
            log.softNavs.push({
              name: e.name,
              startTime: round1(e.startTime),
              paintTime: round1(e.paintTime),
              navigationId: e.navigationId ?? null,
            });
          } else if (type === 'interaction-contentful-paint') {
            log.icps.push({
              startTime: round1(e.startTime),
              paintTime: round1(e.paintTime),
              navigationId: e.navigationId ?? null,
              size: e.size ?? null,
            });
          } else if (type === 'element') {
            log.elements.push({
              identifier: e.identifier || null,
              startTime: round1(e.startTime),
              renderTime: round1(e.renderTime),
              paintTime: round1(e.paintTime),
              presentationTime: round1(e.presentationTime),
              navigationId: e.navigationId ?? null,
            });
          } else if (type === 'long-animation-frame') {
            const ut = Array.isArray(e.userTimingEntries)
              ? e.userTimingEntries.map((u) => ({
                  name: u.name,
                  entryType: u.entryType,
                  startTime: round1(u.startTime),
                  navigationId: u.navigationId ?? null,
                }))
              : null;
            log.loafs.push({
              startTime: round1(e.startTime),
              duration: round1(e.duration),
              renderStart: round1(e.renderStart),
              paintTime: round1(e.paintTime),
              presentationTime: round1(e.presentationTime),
              blockingDuration: round1(e.blockingDuration),
              navigationId: e.navigationId ?? null,
              userTimingEntries: ut,
              scripts: (e.scripts || []).map((s) => ({
                invoker: s.invoker,
                invokerType: s.invokerType,
                windowAttribution: s.windowAttribution,
                startTime: round1(s.startTime),
                duration: round1(s.duration),
                navigationId: s.navigationId ?? null,
              })),
            });
          }
        }
      }).observe(opts);
    }

    // Case 1: Same-frame click handler burns 75 ms, updates DOM, calls pushState
    document.getElementById('btn-case1').addEventListener('click', () => {
      log.marks.clickStart = round1(performance.now());
      burn(75);
      mountHero('Case 1 Same-Frame Soft Nav', 'case1-hero');
      history.pushState({ c: 1 }, '', '/case1-route');
      log.marks.pushStateAt = round1(performance.now());
    });

    // Case 2: Frame 1 paints under nav0; in Frame 2, script1 starts under nav0 and calls pushState,
    // then script2 runs under nav1 in the same animation frame.
    document.getElementById('btn-case2').addEventListener('click', () => {
      log.marks.clickStart = round1(performance.now());
      mountHero('Case 2 Painted First', 'case2-hero');
      requestAnimationFrame(() => {
        setTimeout(() => {
          setTimeout(function script1BeforeAndPushState() {
            log.marks.script1Start = round1(performance.now());
            burn(35);
            history.pushState({ c: 2 }, '', '/case2-route');
            log.marks.pushStateAt = round1(performance.now());
            const hero = document.querySelector('.hero');
            if (hero) hero.style.outline = '4px solid #38bdf8';
          }, 0);
          requestAnimationFrame(function script2AfterPushState() {
            log.marks.script2Start = round1(performance.now());
            burn(35);
          });
        }, 220);
      });
    });

    // Case 3: Frame 1 burns 75 ms and mounts an elementtiming hero with NO pushState yet.
    // Right after Frame 1's rAF, a MessageChannel task calls pushState between paintTime and presentationTime.
    document.getElementById('btn-case3').addEventListener('click', () => {
      log.marks.clickStart = round1(performance.now());
      burn(75);
      mountHero('Case 3 Pre-Nav Painted LoAF', 'case3-hero');
      requestAnimationFrame(() => {
        const mc = new MessageChannel();
        mc.port1.onmessage = function latePushStateBetweenPaintAndPresentation() {
          log.marks.pushStateAt = round1(performance.now());
          history.pushState({ c: 3 }, '', '/case3-race');
        };
        mc.port2.postMessage(0);
      });
    });

    // Case 4: Same-origin iframe child-defined rAF callback runs in the same frame as top-level soft nav
    document.getElementById('btn-case4').addEventListener('click', () => {
      const frameWin = document.getElementById('child-frame').contentWindow;
      log.marks.childInitialNavId = frameWin.__CHILD_NAV_ID__;
      log.marks.clickStart = round1(performance.now());
      burn(35);
      mountHero('Case 4 Same-Origin Iframe Route', 'case4-hero');
      history.pushState({ c: 4 }, '', '/case4-route');
      log.marks.pushStateAt = round1(performance.now());
      frameWin.__SCHEDULE_CHILD_RAF__(40);
    });
  </script>
</body>
</html>
`;

function tagNav(id, nav0, nav1, childNav) {
  if (id == null) return null;
  if (id === nav0) return 'nav0';
  if (nav1 != null && id === nav1) return 'nav1';
  if (childNav != null && id === childNav) return 'childNav';
  return `other(${id})`;
}

async function runCaseTrial(browser, baseUrl, caseName, btnId) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await ctx.newPage();
  try {
    await page.goto(baseUrl, { timeout: 15000 });
    await page.waitForFunction(() => Boolean(document.getElementById('child-frame')?.contentWindow?.__CHILD_NAV_ID__), {
      timeout: 5000,
    });
    await sleep(220);
    await page.click(btnId);
    await sleep(850);
    const log = await page.evaluate(() => window.__LOG__);
    const nav0 = log.initialNavId;
    const nav1 = log.softNavs[0]?.navigationId ?? null;
    const childNav = log.marks.childInitialNavId ?? null;
    const tag = (id) => tagNav(id, nav0, nav1, childNav);

    const clickEvents = log.events
      .filter((e) => ['pointerdown', 'pointerup', 'click'].includes(e.name))
      .map((e) => ({ name: e.name, startTime: e.startTime, duration: e.duration, nav: tag(e.navigationId) }));

    const elements = log.elements.map((e) => ({
      identifier: e.identifier,
      paintTime: e.paintTime,
      presentationTime: e.presentationTime,
      nav: tag(e.navigationId),
    }));

    const icps = log.icps.map((e) => ({
      startTime: e.startTime,
      paintTime: e.paintTime,
      nav: tag(e.navigationId),
    }));

    const loafs = log.loafs.map((l) => ({
      startTime: l.startTime,
      duration: l.duration,
      renderStart: l.renderStart,
      paintTime: l.paintTime,
      presentationTime: l.presentationTime,
      nav: tag(l.navigationId),
      scripts: l.scripts.map((s) => ({
        invoker: s.invoker,
        invokerType: s.invokerType,
        windowAttribution: s.windowAttribution,
        startTime: s.startTime,
        duration: s.duration,
        nav: tag(s.navigationId),
      })),
    }));

    return {
      caseName,
      nav0,
      nav1,
      childNav,
      marks: log.marks,
      softNavCount: log.softNavs.length,
      clickEvents,
      elements,
      icps,
      loafs,
    };
  } finally {
    await ctx.close();
  }
}

function summarizeCase(caseName, runs) {
  const base = {
    trials: runs.length,
    softNavCommitted: runs.filter((r) => r.softNavCount === 1 && r.nav1 != null && r.nav1 !== r.nav0).length,
  };

  if (caseName === 'same-frame-soft-nav') {
    const clickNav0 = runs.filter((r) => {
      const click = r.clickEvents.find((e) => e.name === 'click');
      return click?.nav === 'nav0';
    }).length;
    const loafNav1 = runs.filter((r) => r.loafs.some((l) => l.nav === 'nav1' && l.scripts.some((s) => s.invoker === 'BUTTON#btn-case1.onclick' && s.nav === 'nav1'))).length;
    const elemNav1 = runs.filter((r) => r.elements.some((e) => e.identifier === 'case1-hero' && e.nav === 'nav1')).length;
    const splitEventVsLoaf = runs.filter((r) => {
      const click = r.clickEvents.find((e) => e.name === 'click');
      const loaf = r.loafs.find((l) => l.scripts.some((s) => s.invoker === 'BUTTON#btn-case1.onclick'));
      return click?.nav === 'nav0' && loaf?.nav === 'nav1';
    }).length;
    return { ...base, clickEventNav0: clickNav0, elementTimingNav1: elemNav1, clickScriptAndLoafNav1: loafNav1, clickNav0VsLoafNav1Split: splitEventVsLoaf };
  }

  if (caseName === 'mid-frame-late-pushstate') {
    const matched = runs.map((r) => {
      const loaf = r.loafs.find(
        (l) =>
          l.scripts.some((s) => s.invoker === 'TimerHandler:setTimeout') &&
          l.scripts.some((s) => s.invoker === 'FrameRequestCallback')
      );
      if (!loaf) return null;
      const s1 = loaf.scripts.find((s) => s.invoker === 'TimerHandler:setTimeout');
      const s2 = loaf.scripts.find((s) => s.invoker === 'FrameRequestCallback');
      return {
        loafNav: loaf.nav,
        s1StartedBeforePushState: r.marks.script1Start < r.marks.pushStateAt,
        s2StartedAfterPushState: r.marks.script2Start >= r.marks.pushStateAt,
        s1Nav: s1?.nav ?? null,
        s2Nav: s2?.nav ?? null,
      };
    });
    return {
      ...base,
      bothScriptsInSameLoaf: matched.filter(Boolean).length,
      script1StartedUnderNav0TaggedNav1: matched.filter((m) => m && m.s1StartedBeforePushState && m.s1Nav === 'nav1').length,
      script2StartedUnderNav1TaggedNav1: matched.filter((m) => m && m.s2StartedAfterPushState && m.s2Nav === 'nav1').length,
      frameLoafTaggedNav1: matched.filter((m) => m && m.loafNav === 'nav1').length,
    };
  }

  if (caseName === 'prenav-presentation-race') {
    const matched = runs.map((r) => {
      const elem = r.elements.find((e) => e.identifier === 'case3-hero');
      const loaf = r.loafs.find((l) => l.scripts.some((s) => s.invoker === 'BUTTON#btn-case3.onclick'));
      const click = r.clickEvents.find((e) => e.name === 'click');
      const script = loaf?.scripts.find((s) => s.invoker === 'BUTTON#btn-case3.onclick');
      if (!elem || !loaf || !script) return null;
      const pushStateBetweenPaintAndPres =
        loaf.paintTime != null &&
        loaf.presentationTime != null &&
        r.marks.pushStateAt != null &&
        loaf.paintTime <= r.marks.pushStateAt &&
        r.marks.pushStateAt <= loaf.presentationTime;
      const samePaintTime = elem.paintTime != null && loaf.paintTime != null && Math.abs(elem.paintTime - loaf.paintTime) <= 0.1;
      return {
        pushStateBetweenPaintAndPres,
        samePaintTime,
        clickNav: click?.nav ?? null,
        elemNav: elem.nav,
        loafNav: loaf.nav,
        scriptNav: script.nav,
        paintTime: loaf.paintTime,
        pushStateAt: r.marks.pushStateAt,
        presentationTime: loaf.presentationTime,
      };
    });
    return {
      ...base,
      pushStateBetweenPaintAndPresentation: matched.filter((m) => m?.pushStateBetweenPaintAndPres).length,
      sameFramePaintTimeMatched: matched.filter((m) => m?.samePaintTime).length,
      elementTimingPreservedNav0: matched.filter((m) => m?.elemNav === 'nav0').length,
      clickEventNav0: matched.filter((m) => m?.clickNav === 'nav0').length,
      loafAndScriptMisattributedToNav1: matched.filter((m) => m && m.loafNav === 'nav1' && m.scriptNav === 'nav1').length,
      samePaintTimeElementNav0VsLoafNav1Split: matched.filter(
        (m) => m && m.samePaintTime && m.elemNav === 'nav0' && m.loafNav === 'nav1' && m.scriptNav === 'nav1'
      ).length,
    };
  }

  if (caseName === 'same-origin-iframe-script') {
    const matched = runs.map((r) => {
      const loaf = r.loafs.find((l) => l.scripts.some((s) => s.windowAttribution === 'descendant'));
      const desc = loaf?.scripts.find((s) => s.windowAttribution === 'descendant') ?? null;
      return desc
        ? {
            childNavDistinctFromParent: r.childNav != null && r.childNav !== r.nav0 && r.childNav !== r.nav1,
            descendantWindowAttribution: desc.windowAttribution,
            descendantInvoker: desc.invoker,
            descendantScriptNav: desc.nav,
            loafNav: loaf.nav,
          }
        : null;
    });
    return {
      ...base,
      descendantScriptObserved: matched.filter(Boolean).length,
      childIframeHadOwnDistinctNavId: matched.filter((m) => m?.childNavDistinctFromParent).length,
      descendantScriptTaggedParentNav1NotChildNav: matched.filter((m) => m?.descendantScriptNav === 'nav1').length,
      descendantScriptTaggedChildNav: matched.filter((m) => m?.descendantScriptNav === 'childNav').length,
    };
  }

  return base;
}

async function main() {
  if (!BROWSERS.length) throw new Error('No Chromium-family browser found. Set CHROME_BIN or CHROMIUM_BIN.');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.url === '/iframe.html' ? IFRAME_HTML : PAGE_HTML);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/`;

  const report = {
    measuredAtUtc: new Date().toISOString(),
    platform: `${os.platform()}-${os.arch()}`,
    trialsPerCase: TRIALS,
    flags: ['--enable-blink-features=SoftNavigationHeuristics', '--enable-experimental-web-platform-features'],
    browsers: {},
  };

  const cases = [
    ['same-frame-soft-nav', '#btn-case1'],
    ['mid-frame-late-pushstate', '#btn-case2'],
    ['prenav-presentation-race', '#btn-case3'],
    ['same-origin-iframe-script', '#btn-case4'],
  ];

  try {
    for (const def of BROWSERS) {
      const browser = await chromium.launch({
        headless: true,
        executablePath: def.executablePath,
        args: report.flags,
        timeout: 15000,
      });
      try {
        const browserOut = { version: browser.version(), cases: {} };
        for (const [caseName, btnId] of cases) {
          const runs = [];
          for (let t = 1; t <= TRIALS; t++) {
            runs.push({ trial: t, ...(await runCaseTrial(browser, baseUrl, caseName, btnId)) });
          }
          browserOut.cases[caseName] = { summary: summarizeCase(caseName, runs), runs };
        }
        report.browsers[def.key] = browserOut;
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const outPath = path.join(RESULTS_DIR, 'loaf_navigation_id_52.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log('Wrote:', outPath);
  for (const [bKey, out] of Object.entries(report.browsers)) {
    console.log(`\n${bKey} ${out.version}`);
    for (const [caseName, { summary }] of Object.entries(out.cases)) {
      console.log(`  ${caseName}:`, JSON.stringify(summary));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
