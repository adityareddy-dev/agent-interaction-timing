import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { arch, platform, release } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { catalog, html, modes, steps } from './catalog-fixture.mjs';
import { cdpConsumer, isMain, round, withLab } from './lab-browser.mjs';

const { version: playwright } = createRequire(import.meta.url)('playwright-core/package.json');
const timeoutMs = 3000;
const now = () => performance.now();
const definitions = catalog.map(tool => tool.definition);
const lookup = name => definitions.find(definition => definition.name === name);
const catalogEvents = ['toolsAdded', 'toolsRemoved'];

export const orderFor = roundIndex => {
  const first = roundIndex % modes.length;
  const direction = Math.floor(roundIndex / modes.length) % 2 ? -1 : 1;
  return modes.map((_, index) => modes[(first + direction * index + modes.length) % modes.length]);
};

// Wait for the helper's earlier listeners to record the event, without a polling interval.
function observe(host, events, read, label) {
  const current = read();
  if (current) return Promise.resolve(current);
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      clearTimeout(timer);
      for (const event of events) host.cdp.off(`WebMCP.${event}`, listener);
      if (error) reject(error);
      else resolve(value);
    };
    const listener = () => {
      const value = read();
      if (value) finish(null, value);
    };
    const timer = setTimeout(() => finish(new Error(`CDP timeout: ${label}`)), timeoutMs);
    for (const event of events) host.cdp.on(`WebMCP.${event}`, listener);
  });
}

async function openPage(page, origin) {
  const start = now();
  await page.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const host = await cdpConsumer(page);
  assert.equal(host.unavailable, null);
  await page.goto(origin + '/page', { waitUntil: 'load' });
  const api = await page.evaluate(() => typeof document.modelContext?.registerTool);
  assert.equal(api, 'function');
  return { host, setupMs: round(now() - start) };
}

const snapshot = page => page.evaluate(() => window.catalogFixture.snapshot());
const sorted = names => [...names].sort();

function catalogDelta(events, visible, atStart) {
  return events.filter(event => catalogEvents.includes(event.event)).map(({ event, atMs, data }) => {
    for (const { name, description, inputSchema } of data.tools) {
      if (event === 'toolsAdded') visible.set(name, { name, description, inputSchema });
      else visible.delete(name);
    }
    return { event, atMs: round(atMs - atStart), names: data.tools.map(tool => tool.name) };
  });
}

async function cleanPage(page, host, before, warm) {
  const start = now();
  const cursor = host.events.length;
  const reset = warm ? await page.evaluate(() => window.catalogFixture.reset()) : before;
  await observe(host, catalogEvents, () => host.names().length === 0, 'empty catalog');
  const resetMs = warm ? round(now() - start) : null;
  assert.deepEqual(reset.registered, []);
  assert.deepEqual(reset.callbacks, []);
  assert.equal(reset.epoch, warm ? 1 : 0);
  assert.equal(reset.timeOrigin, before.timeOrigin);
  const resetEvents = catalogDelta(host.events.slice(cursor), new Map(), 0);
  assert.deepEqual(sorted(resetEvents.flatMap(event => event.names)), sorted(before.registered));
  assert.ok(resetEvents.every(event => event.event === 'toolsRemoved'));
  return {
    epoch: reset.epoch, timeOrigin: reset.timeOrigin, resetMs,
    removedByReset: resetEvents.flatMap(event => event.names),
    hostNamesAtStart: host.names(), pageNamesAtStart: reset.registered,
    callbacksAtStart: reset.callbacks.length,
  };
}

async function runTrial(page, host, mode, initial, control = null) {
  const visible = new Map();
  let supplied = new Map();
  const turns = [];
  const firstEvent = host.events.length;
  assert.deepEqual(host.names(), []);
  const start = now();
  const hostStart = host.at();
  for (const [index, step] of steps.entries()) {
    const turnStart = now();
    const cursor = host.events.length;
    const expected = catalog.filter(tool => mode !== 'dynamic' || tool.group === step.group)
      .map(tool => tool.definition.name)
      .filter(name => control !== 'missing-registration' || name !== 'cart_total');
    const mutation = await page.evaluate(args => window.catalogFixture.transition(...args), [mode, step.group, control]);
    await observe(host, catalogEvents, () => isDeepStrictEqual(host.names(), sorted(expected)),
      `catalog for ${mode}/${step.group}`);
    const catalogReadyMs = round(now() - turnStart);

    const consumerStart = now();
    const changes = catalogDelta(host.events.slice(cursor), visible, hostStart);
    let publication = null;
    if (mode === 'host-deferred') {
      const query = control === 'lookup-miss' ? `${step.name}_absent` : step.name;
      const exact = visible.get(query);
      publication = { kind: 'exact-lookup', query, definitions: exact ? [exact] : [] };
      supplied = new Map(publication.definitions.map(definition => [definition.name, definition]));
    } else if (changes.length) {
      publication = { kind: 'replace', definitions: [...visible.values()] };
      supplied = new Map(visible);
    }
    const delivery = publication && {
      kind: publication.kind,
      ...(publication.query && { query: publication.query }),
      names: publication.definitions.map(definition => definition.name),
      definitionBytes: Buffer.byteLength(JSON.stringify(publication.definitions)),
    };
    const consumerMs = round(now() - consumerStart);

    let outcome = 'definition-unavailable';
    let call = null;
    if (supplied.has(step.name)) {
      const invocation = await host.invoke(step.name, step.input);
      const response = await observe(host, ['toolResponded'], () => host.responded(invocation.invocationId),
        `response for ${step.name}`);
      call = {
        id: invocation.invocationId,
        sentAtMs: round(invocation.sentAtMs - hostStart),
        acknowledgedAtMs: round(invocation.acknowledgedAtMs - hostStart),
        respondedAtMs: round(response.atMs - hostStart),
        status: response.data.status,
        output: response.data.output,
      };
      if (call.status !== 'Completed') outcome = 'call-failed';
      else outcome = isDeepStrictEqual(call.output, { id: step.input.id, value: step.value }) ? 'correct' : 'wrong-output';
    }
    const workMs = round(now() - turnStart);

    // Verify both the canonical schema and actual browser discovery on each turn.
    assert.deepEqual(sorted(visible.keys()), sorted(expected));
    for (const [name, definition] of visible) assert.deepEqual(definition, lookup(name));
    assert.deepEqual(sorted(changes.filter(change => change.event === 'toolsAdded').flatMap(change => change.names)),
      sorted(mutation.added));
    assert.deepEqual(sorted(changes.filter(change => change.event === 'toolsRemoved').flatMap(change => change.names)),
      sorted(mutation.removed));
    turns.push({
      index, group: step.group, name: step.name, input: step.input, expectedValue: step.value,
      workMs, catalogReadyMs, consumerMs, page: { ...mutation, pageMs: round(mutation.pageMs) },
      cdpCatalogEvents: changes, visible: sorted(visible.keys()), delivery, call, outcome,
    });
    if (outcome !== 'correct') break;
  }
  const elapsedMs = round(now() - start);
  const final = await snapshot(page);
  const expectedCalls = turns.filter(turn => turn.call).map(turn => ({ name: turn.name, id: turn.input.id }));
  assert.deepEqual(final.callbacks, expectedCalls);
  assert.equal(final.epoch, initial.epoch);
  const invocationEvents = host.events.slice(firstEvent).filter(event => event.event === 'toolInvoked');
  const responseEvents = host.events.slice(firstEvent).filter(event => event.event === 'toolResponded');
  const ids = turns.filter(turn => turn.call).map(turn => turn.call.id);
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(invocationEvents.map(({ data }) => data.invocationId), ids);
  assert.deepEqual(responseEvents.map(({ data }) => data.invocationId), ids);
  assert.deepEqual(invocationEvents.map(({ data }) => ({ name: data.toolName, ...JSON.parse(data.input) })), expectedCalls);
  const deliveries = turns.flatMap(turn => turn.delivery ? [turn.delivery] : []);
  return {
    mode, initial, complete: turns.length === steps.length && turns.every(turn => turn.outcome === 'correct'),
    elapsedMs, turns, callbacks: final.callbacks, counts: {
      pageUpdateBatches: turns.filter(turn => turn.page.added.length || turn.page.removed.length).length,
      pageRegistrations: turns.reduce((total, turn) => total + turn.page.added.length, 0),
      pageRemovals: turns.reduce((total, turn) => total + turn.page.removed.length, 0),
      hostCatalogUpdates: turns.filter(turn => turn.cdpCatalogEvents.length).length,
      definitionsDiscovered: turns.flatMap(turn => turn.cdpCatalogEvents)
        .filter(event => event.event === 'toolsAdded').reduce((total, event) => total + event.names.length, 0),
      cdpCatalogEvents: turns.reduce((total, turn) => total + turn.cdpCatalogEvents.length, 0),
      hostDeliveries: deliveries.length,
      definitionsSupplied: deliveries.reduce((total, delivery) => total + delivery.names.length, 0),
      definitionBytesSupplied: deliveries.reduce((total, delivery) => total + delivery.definitionBytes, 0),
    },
  };
}

const controls = [
  { mode: 'dynamic', fault: 'missing-registration', completedCalls: 1, stop: 'definition-unavailable' },
  { mode: 'host-deferred', fault: 'lookup-miss', completedCalls: 0, stop: 'definition-unavailable' },
  { mode: 'fixed', fault: 'wrong-output', completedCalls: 1, stop: 'wrong-output' },
];

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    min: sorted[0], median: round((sorted[middle] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2),
    max: sorted.at(-1),
  };
}

function summarize(trials) {
  return modes.flatMap(mode => ['cold', 'warm'].map(session => {
    const group = trials.filter(trial => trial.mode === mode && trial.session === session);
    return {
      mode, session, trials: group.length, completed: group.filter(trial => trial.complete).length,
      elapsedMs: stats(group.map(trial => trial.elapsedMs)),
      pageMutationMs: stats(group.map(trial => round(trial.turns.reduce((sum, turn) => sum + turn.page.pageMs, 0)))),
      hostProcessingMs: stats(group.map(trial => round(trial.turns.reduce((sum, turn) => sum + turn.consumerMs, 0)))),
      counts: Object.fromEntries(Object.keys(group[0].counts).map(key => [key, stats(group.map(trial => trial.counts[key]))])),
    };
  }));
}

export async function runCatalog({ rounds = 12, trials = [] } = {}) {
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0, 'rounds must be a positive integer');
  assert.deepEqual(trials, []);
  return withLab(html, {}, async (browser, origin) => {
    for (let roundIndex = 0; roundIndex < rounds; roundIndex++) {
      for (const [position, mode] of orderFor(roundIndex).entries()) {
        const page = await browser.newPage();
        try {
          const { host, setupMs } = await openPage(page, origin);
          for (const session of ['cold', 'warm']) {
            const initial = await cleanPage(page, host, await snapshot(page), session === 'warm');
            const result = await runTrial(page, host, mode, initial);
            trials.push({ round: roundIndex + 1, position: position + 1, session,
              pageSetupMs: session === 'cold' ? setupMs : null, ...result });
            assert.ok(result.complete, `Incomplete ${mode} / ${session}: ${result.turns.at(-1)?.outcome}`);
          }
        } finally {
          await page.close();
        }
      }
    }
    const failureControls = [];
    for (const control of controls) {
      const page = await browser.newPage();
      try {
        const { host } = await openPage(page, origin);
        const initial = await cleanPage(page, host, await snapshot(page), false);
        const result = await runTrial(page, host, control.mode, initial, control.fault);
        assert.equal(result.complete, false);
        assert.equal(result.turns.at(-1).outcome, control.stop);
        assert.equal(result.callbacks.length, control.completedCalls);
        failureControls.push({ fault: control.fault, ...result });
      } finally {
        await page.close();
      }
    }
    return {
      format: 1, capturedAt: new Date().toISOString(),
      environment: { node: process.version, playwright, platform: platform(), arch: arch(), osRelease: release() },
      rounds, definitions, steps, summary: summarize(trials), trials, failureControls,
    };
  });
}

if (isMain(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('Usage: node run-catalog.mjs [rounds]');
  const rounds = process.argv[2] === undefined ? 12 : Number(process.argv[2]);
  const trials = [];
  try {
    console.log(JSON.stringify(await runCatalog({ rounds, trials })));
  } catch (error) {
    console.log(JSON.stringify({ format: 1, incomplete: true, rounds, trials, failure: error.message }));
    process.exitCode = 1;
  }
}
