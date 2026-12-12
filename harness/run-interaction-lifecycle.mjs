import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { isMain } from './lab-browser.mjs';
import expectedRecords from './interaction-lifecycle.fixture.json' with { type: 'json' };

const fixturePage = `<!doctype html>
<meta charset="utf-8">
<title>Interaction lifecycle fixture</title>
<button id="begin">Begin instruction</button>
<button id="finish">Finish interaction</button>
<script>
  const journalKey = 'lifecycle-journal';
  const interactionKey = 'lifecycle-interaction';
  const interactionId = sessionStorage.getItem(interactionKey) || crypto.randomUUID();
  sessionStorage.setItem(interactionKey, interactionId);
  const documentId = crypto.randomUUID();
  const navigation = performance.getEntriesByType('navigation')[0];
  const readJournal = () => JSON.parse(sessionStorage.getItem(journalKey) || '[]');
  function record(event, browserEvent) {
    const nowMs = performance.now();
    const journal = readJournal();
    journal.push({
      sequence: journal.length + 1,
      event,
      origin: location.origin,
      path: location.pathname,
      documentId,
      interactionId,
      navigationType: navigation.type,
      timeOriginMs: performance.timeOrigin,
      nowMs,
      visibility: document.visibilityState,
      trusted: browserEvent?.isTrusted ?? null,
      persisted: browserEvent?.persisted ?? null,
    });
    sessionStorage.setItem(journalKey, JSON.stringify(journal));
  }

  record('boot');
  for (const type of ['pageshow', 'pagehide']) {
    window.addEventListener(type, event => record(type, event));
  }
  document.addEventListener('visibilitychange', event => record('visibilitychange', event));
  document.querySelector('#begin').addEventListener('click', event => record('instruction-start', event));
  document.querySelector('#finish').addEventListener('click', event => record('interaction-end', event));
  window.lifecycleFixture = {
    read: () => ({
      documentId, interactionId, journal: readJournal(),
      supportedAgentEntryTypes: PerformanceObserver.supportedEntryTypes.filter(type =>
        ['tool-call', 'agent-interaction', 'agent-outcome'].includes(type)),
      notRestoredReasons: navigation.notRestoredReasons?.toJSON() ?? null,
    }),
  };
</script>`;

const cases = [
  { name: 'completed', assessment: 'completed' },
  { name: 'abandoned', assessment: 'abandoned' },
  { name: 'repeated-delivery', assessment: 'completed', repeat: ['partial', 'final', 'outcome'] },
  { name: 'lost-outcome-then-retry', assessment: 'completed', drop: ['outcome'], repeat: ['outcome'] },
  { name: 'lost-final', assessment: 'completed', drop: ['final'] },
  { name: 'lost-outcome', assessment: 'completed', drop: ['outcome'] },
  { name: 'no-outcome-produced', assessment: null },
];

const round = value => Math.round(value * 1000) / 1000;

async function serve() {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || !['/main', '/away'].includes(request.url)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fixturePage);
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

const read = page => page.evaluate(() => window.lifecycleFixture.read());

async function requireRestore(page, previous, label) {
  await page.goBack({ waitUntil: 'commit' });
  const expectedURL = previous.journal[0].origin + '/main';
  await page.waitForURL(expectedURL, { waitUntil: 'commit' });
  await page.waitForFunction(({ documentId, after }) => {
    const current = window.lifecycleFixture?.read();
    return current && (current.documentId !== documentId ||
      current.journal.some(row => row.sequence > after && row.event === 'pageshow' && row.documentId === documentId));
  }, { documentId: previous.documentId, after: previous.journal.at(-1).sequence });
  const restored = await read(page);
  const lastShow = restored.journal.findLast(row => row.event === 'pageshow');
  assert.equal(restored.documentId, previous.documentId,
    `${label}: document replaced; BFCache reasons: ${JSON.stringify(restored.notRestoredReasons)}`);
  assert.ok(lastShow?.documentId === previous.documentId && lastShow.trusted && lastShow.persisted,
    `${label}: missing trusted pageshow.persisted; last pageshow: ${JSON.stringify(lastShow)}`);
  assert.ok(lastShow.sequence > previous.journal.at(-1).sequence);
  return restored;
}

async function capture(page, originA, originB) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(originA + '/main');
  await page.locator('#begin').click();
  const first = await read(page);

  await page.reload();
  const reloaded = await read(page);
  const reloadBoot = reloaded.journal.find(row => row.documentId === reloaded.documentId);
  assert.equal(reloadBoot.navigationType, 'reload');
  assert.notEqual(reloaded.documentId, first.documentId);
  assert.equal(reloaded.interactionId, first.interactionId);

  await page.goto(originA + '/away');
  const away = await read(page);
  assert.equal(away.interactionId, first.interactionId);
  const restored = await requireRestore(page, reloaded, 'same-origin return');
  const sameOriginRestore = restored.journal.findLast(row => row.event === 'pageshow');
  const lifecycle = restored.journal.filter(row =>
    row.documentId === reloaded.documentId && row.sequence > reloaded.journal.at(-1).sequence);
  const hidden = lifecycle.find(row => row.event === 'visibilitychange' && row.visibility === 'hidden');
  const visible = lifecycle.find(row => row.event === 'visibilitychange' && row.visibility === 'visible');
  assert.ok(hidden?.trusted && visible?.trusted && hidden.sequence < visible.sequence,
    'Navigation must emit trusted hidden and visible events on the restored document');

  await page.goto(originB + '/main');
  const isolated = await read(page);
  assert.notEqual(isolated.interactionId, first.interactionId);
  assert.ok(isolated.journal.every(row => row.origin === originB && row.interactionId === isolated.interactionId));
  assert.deepEqual(isolated.journal.map(row => row.event), ['boot', 'pageshow']);
  await requireRestore(page, restored, 'return from second origin');

  await page.locator('#finish').click();
  const finished = await read(page);
  assert.ok(finished.journal.every(row => row.origin === originA && row.interactionId === first.interactionId));
  assert.equal(finished.journal.filter(row => row.event === 'interaction-end').length, 1);
  assert.deepEqual(errors, []);

  return {
    browserA: finished,
    browserB: isolated,
    sequence: {
      firstDocument: first.documentId,
      reloadedDocument: reloaded.documentId,
      awayDocument: away.documentId,
      reloadBoot: reloadBoot.sequence,
      hidden: hidden.sequence,
      visible: visible.sequence,
      sameOriginRestore: sameOriginRestore.sequence,
    },
  };
}

function compareClocks(journal, checkpoints) {
  const start = journal.find(row => row.event === 'instruction-start');
  const end = journal.find(row => row.event === 'interaction-end');
  const original = journal.find(row => row.documentId === start.documentId);
  const reloaded = journal.find(row => row.sequence === checkpoints.reloadBoot);
  assert.notEqual(original.timeOriginMs, reloaded.timeOriginMs);
  assert.equal(journal.find(row => row.sequence === checkpoints.sameOriginRestore).timeOriginMs,
    reloaded.timeOriginMs);
  return {
    fromSequence: start.sequence,
    toSequence: end.sequence,
    rawStartNowMs: start.nowMs,
    rawEndNowMs: end.nowMs,
    rawNowDifferenceMs: round(end.nowMs - start.nowMs),
    rebasedElapsedMs: round(end.timeOriginMs - start.timeOriginMs + end.nowMs - start.nowMs),
    rows: journal.map(({ sequence, timeOriginMs, nowMs }) => ({
      sequence,
      elapsedFromInstructionStartMs: round(timeOriginMs - start.timeOriginMs + nowMs - start.nowMs),
    })),
  };
}

export function collector(origin, interactionId, start, end, partials = []) {
  const records = new Map();
  const checkpoints = new Set(partials);
  function receive(report) {
    if (report.origin !== origin) return 'wrong-origin';
    if (report.interactionId !== interactionId) return 'unknown-interaction';
    if (!['partial', 'final', 'outcome'].includes(report.kind)) return 'unknown-kind';
    if (report.kind === 'partial' && !checkpoints.has(report.browserSequence)) return 'wrong-checkpoint';
    const key = JSON.stringify([report.kind, report.kind === 'partial' ? report.browserSequence : null]);
    if (records.has(key)) return isDeepStrictEqual(records.get(key), report) ? 'duplicate' : 'conflict';
    if (report.kind === 'final' &&
        (report.startedAtBrowserSequence !== start || report.endedAtBrowserSequence !== end)) return 'wrong-checkpoint';
    if (report.kind === 'outcome' && report.relevantInteractionEndBrowserSequence !== end) return 'wrong-checkpoint';
    records.set(key, structuredClone(report));
    return 'accepted';
  }
  return { records, receive };
}

function compareToFixture(expected, attempts, retained) {
  return Object.fromEntries(['final', 'outcome'].map(kind => {
    const wanted = expected.filter(record => record.kind === kind);
    const actual = retained.filter(record => record.kind === kind);
    const arrivals = attempts.filter(({ report, disposition }) =>
      report.kind === kind && disposition !== 'dropped-before-collector');
    const matches = (a, b) => Object.entries(a).every(([key, value]) => value === b[key]);
    const matched = wanted.filter(report => actual.some(record => matches(report, record))).length;
    return [kind, {
      expected: wanted.length,
      received: arrivals.length,
      retained: actual.length,
      duplicates: arrivals.filter(({ disposition }) => disposition === 'duplicate').length,
      conflicts: arrivals.filter(({ disposition }) => disposition === 'conflict').length,
      rejected: arrivals.filter(({ disposition }) => disposition !== 'duplicate' && disposition !== 'accepted').length,
      missing: wanted.length - matched,
      unexpected: actual.filter(report => !wanted.some(record => matches(record, report))).length,
    }];
  }));
}

function replay(scenario, trace, hostNow) {
  const journal = trace.browserA.journal;
  const start = journal.find(row => row.event === 'instruction-start');
  const end = journal.find(row => row.event === 'interaction-end');
  const { origin, interactionId } = start;
  const originB = trace.browserB.journal[0].origin;
  const subject = { origin, interactionId };
  const partialSequences = [
    trace.sequence.reloadBoot, trace.sequence.hidden, trace.sequence.visible, trace.sequence.sameOriginRestore,
  ];
  const sink = collector(origin, interactionId, start.sequence, end.sequence, partialSequences);
  const sinkB = collector(originB, trace.browserB.interactionId, null, null);
  const attempts = [];
  const expected = expectedRecords[scenario.name].map(record => ({
    ...subject, ...record, ...(record.kind === 'final'
      ? { startedAtBrowserSequence: start.sequence, endedAtBrowserSequence: end.sequence }
      : { relevantInteractionEndBrowserSequence: end.sequence }),
  }));
  function deliver(report, drop = false) {
    const disposition = drop ? 'dropped-before-collector' : sink.receive(report);
    attempts.push({ report, disposition, hostAtMs: hostNow() });
  }

  const partials = partialSequences.map(browserSequence => {
    const checkpoint = journal.find(row => row.sequence === browserSequence);
    return {
      kind: 'partial', origin: checkpoint.origin, interactionId: checkpoint.interactionId, browserSequence,
      source: 'simulated snapshot of browser checkpoint',
    };
  });
  const terminal = {
    kind: 'final', origin: end.origin, interactionId: end.interactionId,
    source: 'simulated final at the fixture end checkpoint',
    startedAtBrowserSequence: start.sequence, endedAtBrowserSequence: end.sequence,
  };
  for (const report of [...partials, terminal]) {
    deliver(report, scenario.drop?.includes(report.kind));
  }
  if (scenario.repeat?.includes('partial')) deliver(partials[0]);
  if (scenario.repeat?.includes('final')) deliver(terminal);
  return () => {
    const outcome = scenario.assessment === null ? null : {
      kind: 'outcome',
      ...subject,
      assessment: scenario.assessment,
      source: 'simulated host assessment',
      relevantInteractionEndBrowserSequence: end.sequence,
      producedAtHostMs: hostNow(),
    };
    if (outcome) {
      assert.ok(outcome.producedAtHostMs > trace.close.hostAtMs);
      deliver(outcome, scenario.drop?.includes('outcome'));
      if (scenario.repeat?.includes('outcome')) deliver(outcome);
    }
    const foreignAttempts = [terminal, ...(outcome ? [outcome] : [])].flatMap(report =>
      [report, { ...report, origin: originB }].map(candidate => ({
        reportKind: candidate.kind,
        submittedOrigin: candidate.origin,
        disposition: sinkB.receive(candidate),
      })));
    const retained = [...sink.records.values()];
    return {
      name: scenario.name,
      expected,
      attempts,
      counts: compareToFixture(expected, attempts, retained),
      retained,
      foreignAttempts,
      foreignRetained: sinkB.records.size,
    };
  };
}

export async function runInteractionLifecycle() {
  const require = createRequire(import.meta.url);
  const playwrightVersion = require('playwright-core/package.json').version;
  const chromeBin = process.env.CHROME_BIN || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : chromium.executablePath());
  const ignoredDefaultArgs = ['--disable-back-forward-cache'];
  const hostZero = performance.now();
  const hostNow = () => performance.now() - hostZero;
  let originA;
  let originB;
  let browser;
  try {
    originA = await serve();
    originB = await serve();
    browser = await chromium.launch({ executablePath: chromeBin, headless: true, ignoreDefaultArgs: ignoredDefaultArgs });
    const context = await browser.newContext();
    const page = await context.newPage();
    const trace = await capture(page, originA.origin, originB.origin);
    const clockComparison = compareClocks(trace.browserA.journal, trace.sequence);
    const completeOutcomes = cases.map(scenario => replay(scenario, trace, hostNow));
    const closed = once(page, 'close').then(hostNow);
    await page.close();
    const closedAtMs = await closed;
    assert.ok(page.isClosed());
    trace.close = { source: 'Playwright page close event', hostAtMs: closedAtMs };
    await context.close();

    await setTimeout(25);
    return {
      runtime: { node: process.version, playwright: playwrightVersion, browser: browser.version(), ignoredDefaultArgs },
      sources: {
        browser: 'Actual browser lifecycle and DOM events, document time origins, and page-relative monotonic clocks',
        fixtureIds: 'Random per-origin sessionStorage identifiers, generated by fixture JavaScript',
        transport: 'Simulated in-process collector; partial and final envelopes replay captured browser checkpoints',
        hostClock: 'Node monotonic time relative to run start; never subtracted from browser clocks',
        outcome: 'Simulated task assessment after actual page close; no user feedback collected',
      },
      trace, clockComparison,
      scenarios: completeOutcomes.map(finish => finish()),
    };
  } finally {
    try {
      await browser?.close();
    } finally {
      await Promise.all([originA?.close(), originB?.close()]);
    }
  }
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(await runInteractionLifecycle(), null, 2));
}
