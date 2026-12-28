import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { configFromArgs, isMain, round, withLab } from './lab-browser.mjs';

const first = ['global_help', 'global_nav'];
const second = ['page_calc', 'page_quote', 'page_export'];
const deadlineMs = 150;

// Serve the reader in a child on a second loopback port. It gets no publisher state.
const child = `<!doctype html><title>Catalog reader</title><script>
  const api = document.modelContext;
  const changes = [];
  api?.addEventListener('toolchange', () => changes.push(performance.now()));
  const describe = tools => tools.map(({name, description, inputSchema, outputSchema, origin}) =>
    ({name, description, inputSchema, outputSchema, origin})).sort((a, b) => a.name.localeCompare(b.name));
  let early, late;
  function observe(publisher) {
    const source = new ToolSource(parent, {fromOrigins: [publisher]});
    const updates = [];
    source.onchange = () => updates.push({
      atMs: performance.now(), names: source.tools.map(tool => tool.name).sort(),
    });
    const snapshot = () => ({
      atMs: performance.now(), changes: updates.length, tools: describe(source.tools),
    });
    return { snapshot, finish: () => ({
      matchesParent: source.source === parent, updates, final: snapshot(),
    }) };
  }
  window.readCatalog = async ({publisher, label}) => {
    let source;
    if (typeof window.ToolSource === 'function') {
      early ??= observe(publisher);
      if (label === 'deadline') late = observe(publisher);
      // Sample before awaiting the older read. A newly attached reader may start empty.
      source = { early: early.snapshot(), late: late?.snapshot() ?? null };
    }
    const tools = await api.getTools({fromOrigins: [publisher]});
    return { atMs: performance.now(), changes: changes.length, tools: describe(tools), source };
  };
  window.readerResults = () => ({early: early.finish(), late: late.finish()});
</script>`;

// Shared by Node unit tests and the inline publisher fixture so both use the same payload shape.
export function buildRegisterToolArgs({ name, reader, useToolManager = false }) {
  if (typeof name !== 'string' || !name) throw new TypeError('Expected a non-empty tool name');
  if (typeof reader !== 'string' || !reader) throw new TypeError('Expected a non-empty reader origin');
  const fields = { description: 'Fixture tool ' + name, inputSchema: { type: 'object' } };
  // Pass exposedToOrigins on ToolManagerRegisterToolOptions (WebMCP #439), on the tool object
  // (Chrome 162.0.8243.0 drift tracked in webmcp#441), and keep legacy exposedTo for older builds.
  const tool = useToolManager
    ? {
      name,
      naturalLanguageProperties: { ...fields, outputSchema: { type: 'object' } },
      exposedToOrigins: [reader],
    }
    : { name, ...fields };
  const options = { exposedToOrigins: [reader], exposedTo: [reader] };
  return { tool, options };
}

const parent = reader => `<title>Tool publisher</title><script>
  const api = window.toolManager ?? document.modelContext;
  const buildRegisterToolArgs = ${buildRegisterToolArgs.toString()};
  const events = [];
  let resolve;
  const done = new Promise(r => { resolve = r; });
  let settled = false;
  done.then(() => { settled = true; });
  const available = typeof api?.registerTool === 'function' && typeof api?.waitForToolsUntil === 'function';
  if (available) {
    api.waitForToolsUntil(done);
    events.push({stage: 'hold', atMs: performance.now()});
  }
  addEventListener('DOMContentLoaded', () => events.push({stage: 'dom', atMs: performance.now()}));
  window.publisher = {
    available,
    route: window.toolManager ? 'toolManager' : 'document',
    events,
    isSettled: () => settled,
    async add(names) {
      for (const name of names) {
        const { tool, options } = buildRegisterToolArgs({
          name,
          reader: ${JSON.stringify(reader)},
          useToolManager: Boolean(window.toolManager),
        });
        await api.registerTool({ ...tool, execute: () => ({ tool: name }) }, options);
        events.push({stage: 'register', name, atMs: performance.now()});
      }
    },
    finish() {
      resolve();
      events.push({stage: 'release', atMs: performance.now()});
    },
  };
</script><iframe src="${reader}/reader" allow="tools"></iframe>`;

async function trial(browser, origin, reader, mode) {
  const partial = mode === 'partial';
  const releaseOnly = mode === 'releaseOnly';
  const page = await browser.newPage();
  try {
    const failures = [];
    page.on('pageerror', e => failures.push(e.message));
    await page.goto(origin + '/page');
    const frame = page.frame({ url: reader + '/reader' });
    if (!frame || failures.length) throw new Error('Fixture failed: ' + failures.join(', '));
    const { available, route } = await page.evaluate(() => ({available: publisher.available, route: publisher.route}));
    const support = await frame.evaluate(() => ({
      getTools: typeof document.modelContext?.getTools === 'function',
      toolSource: typeof window.toolSource,
      toolSourceConstructor: typeof window.ToolSource,
      toolExecute: typeof window.Tool?.prototype?.execute,
      toolObserver: typeof window.ToolObserver,
    }));
    if (!available || !support.getTools) return { route, support, result: 'unavailable' };
    const snapshots = [];
    const sample = async label => {
      const data = await frame.evaluate(args => window.readCatalog(args), {publisher: origin, label});
      const publisherSettled = await page.evaluate(() => publisher.isSettled());
      snapshots.push({label, publisherSettled, ...data});
    };
    const add = names => page.evaluate(ns => publisher.add(ns), names);
    const release = () => page.evaluate(() => publisher.finish());
    await sample('before');
    await add(first);
    if (mode === 'complete') await release();
    await sample('initial');
    const start = performance.now();
    await delay(deadlineMs);
    await sample('deadline');
    const elapsedMs = round(performance.now() - start);
    if (partial) {
      await add(second);
      await release();
    }
    if (releaseOnly) {
      // Observe both sides of a release with no intervening registration.
      await delay(deadlineMs);
      await sample('holding');
      await release();
      await delay(deadlineMs);
    }
    await sample('after');
    await add(['page_update']);
    await sample('update');
    const events = await page.evaluate(() => publisher.events);
    const changes = await frame.evaluate(() => [...changes]);
    let readers;
    if (support.toolSourceConstructor === 'function') {
      const settleMs = 1500;
      await delay(settleMs);
      readers = {settleMs, ...await frame.evaluate(() => window.readerResults())};
    }
    if (failures.length) throw new Error(failures.join(', '));
    return {route, support, partial, elapsedMs, snapshots, events, changes, readers};
  } finally {
    await page.close();
  }
}

export async function runFrameDiscovery(config = {}, count = 5) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Expected at least one pair');
  const server = createServer((req, res) => {
    if (req.url !== '/reader') return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(child);
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  try {
    const reader = 'http://127.0.0.1:' + server.address().port;
    return await withLab(parent(reader), config, async (browser, origin) => {
      const pairs = [];
      for (let i = 0; i < count; i++) {
        const pair = {};
        for (const mode of i % 2 ? ['partial', 'complete'] : ['complete', 'partial']) {
          const row = await trial(browser, origin, reader, mode);
          if (row.result === 'unavailable') return { ...row, pairs: [] };
          pair[mode] = row;
        }
        if (pair.partial.readers) pair.releaseOnly = await trial(browser, origin, reader, 'releaseOnly');
        pairs.push(pair);
      }
      return {reader, origin, deadlineMs, pairs};
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(await runFrameDiscovery(configFromArgs()), null, 2));
}
