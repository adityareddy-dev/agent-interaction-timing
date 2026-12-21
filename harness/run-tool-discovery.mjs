import assert from 'node:assert/strict';
import { cdpConsumer, configFromArgs, isMain, round, waitUntil, withLab } from './lab-browser.mjs';

const globals = ['global_help', 'global_nav'];
const localTools = ['page_calc', 'page_quote', 'page_export'];
const expected = (names) => [...names].sort();
const timeoutMs = 150;

const discovery = `
<title>Two-wave WebMCP tool registration</title>
<script>
  const route = new URLSearchParams(location.search).get('route') || 'document';
  const doc = document.modelContext;
  const nav = navigator.modelContext;
  const manager = window.toolManager;
  const surface = { document: doc, navigator: nav, toolManager: manager }[route];
  const support = {
    documentRegister: typeof doc?.registerTool === 'function',
    documentGetTools: typeof doc?.getTools === 'function',
    documentHold: typeof doc?.waitForToolsUntil === 'function',
    navigatorRegister: typeof nav?.registerTool === 'function',
    aliasOfDocument: Boolean(doc && doc === nav),
    toolManagerRegister: typeof manager?.registerTool === 'function',
    toolManagerHold: typeof manager?.waitForToolsUntil === 'function',
    windowGetTools: typeof window.getTools === 'function',
    toolSourceGlobal: typeof window.ToolSource,
    windowToolSource: typeof window.toolSource,
    toolObserverGlobal: typeof window.ToolObserver,
  };
  let resolveHold;
  const hold = new Promise(resolve => { resolveHold = resolve; });
  const events = [];
  const mark = (event, details = {}) => events.push({ event, pageAtMs: performance.now(), ...details });
  if (typeof surface?.waitForToolsUntil === 'function') {
    surface.waitForToolsUntil(hold);
    mark('native-hold-started');
  }
  addEventListener('DOMContentLoaded', () => mark('dom-content-loaded'));
  addEventListener('load', () => mark('load'));

  async function register(names, layer) {
    for (const name of names) {
      const description = layer + ' tool ' + name;
      const inputSchema = { type: 'object', properties: {} };
      const execute = () => {
        mark('callback', { name });
        return { ok: true, tool: name };
      };
      if (route === 'toolManager') {
        await surface.registerTool({
          name, execute, naturalLanguageProperties: {
            description, inputSchema,
            outputSchema: { type: 'object', properties: { ok: { type: 'boolean' }, tool: { type: 'string' } } },
          },
        });
      } else {
        await surface.registerTool({ name, execute, description, inputSchema });
      }
    }
    mark('registered', { layer, names });
  }

  async function reads() {
    const results = {};
    for (const [name, getTools] of [
      ['document', typeof doc?.getTools === 'function' && (() => doc.getTools())],
      ['window', typeof window.getTools === 'function' && (() => window.getTools())],
    ]) {
      if (!getTools) continue;
      try {
        results[name] = await Promise.race([
          Promise.resolve(getTools()).then(tools => tools.map(row => row.name).sort()),
          new Promise(resolve => setTimeout(() => resolve('read deadline'), 50)),
        ]);
      } catch (error) {
        results[name] = error.name;
      }
    }
    return results;
  }

  window.fixture = {
    support, events, register, reads,
    release() { resolveHold(); mark('fixture-complete'); },
  };
</script>
`;

// Keep page execution separate from the timed CDP discovery checkpoints.
export async function probePageTool(context = document.modelContext) {
  if (typeof context?.getTools !== 'function') return { method: null };
  const tool = (await context.getTools()).find(row => row.name === 'page_quote');
  if (!tool) throw new Error('page_quote missing after registration');
  if (typeof tool.execute === 'function') {
    return { method: 'Tool.execute', output: await tool.execute({}) };
  }
  if (typeof context.executeTool === 'function') {
    return { method: 'ModelContext.executeTool', output: await context.executeTool(tool, {}) };
  }
  return { method: null };
}

async function trial(browser, origin, route) {
  const page = await browser.newPage();
  try {
    const consumer = await cdpConsumer(page);
    await page.goto(origin + '/page?route=' + route);
    const support = await page.evaluate(() => window.fixture.support);
    if (!support[route + 'Register']) return { route, support, result: 'registration unavailable' };
    if (consumer.unavailable) return { route, support, result: 'CDP unavailable', error: consumer.unavailable };

    const snapshot = async (label) => ({
      label, hostAtMs: consumer.at(),
      external: consumer.names(),
      registeringPage: await page.evaluate(() => window.fixture.reads()),
    });
    const snapshots = [await snapshot('before-registration')];

    await page.evaluate(names => window.fixture.register(names, 'Global'), globals);
    await waitUntil(() => consumer.names().length === globals.length, 3000);
    snapshots.push(await snapshot('partial'));

    const started = consumer.at();
    const fullBeforeRelease = await waitUntil(() => consumer.names().length === globals.length + localTools.length, timeoutMs);
    const deadline = { requestedMs: timeoutMs, elapsedMs: round(consumer.at() - started), fullBeforeRelease };
    snapshots.push(await snapshot('consumer-timeout'));

    await page.evaluate(async names => {
      await window.fixture.register(names, 'Page');
      window.fixture.release();
    }, localTools);
    await waitUntil(() => consumer.names().length === globals.length + localTools.length, 3000);
    snapshots.push(await snapshot('complete'));
    const probe = await consumer.invoke('page_quote', {});
    const probeResponse = await waitUntil(() => consumer.responded(probe.invocationId), 3000);

    await page.evaluate(() => window.fixture.register(['page_update'], 'Update'));
    await waitUntil(() => consumer.names().length === globals.length + localTools.length + 1, 3000);
    snapshots.push(await snapshot('subsequent-update'));
    assert.deepEqual(snapshots.map(row => row.external), [
      [], expected(globals), expected(globals), expected([...globals, ...localTools]),
      expected([...globals, ...localTools, 'page_update']),
    ]);
    assert.equal(fullBeforeRelease, null);
    assert.equal(probeResponse?.data.status, 'Completed');
    assert.deepEqual(probeResponse?.data.output, { ok: true, tool: 'page_quote' });
    const pageProbe = await page.evaluate(probePageTool);
    if (pageProbe.method) {
      const value = typeof pageProbe.output === 'string' ? JSON.parse(pageProbe.output) : pageProbe.output;
      assert.deepEqual(value, probeResponse.data.output);
    }
    const pageEvents = await page.evaluate(() => window.fixture.events);
    return { route, support, result: 'verified', snapshots, deadline, probe, probeResponse, pageProbe, pageEvents, cdpEvents: consumer.events };
  } finally {
    await page.close();
  }
}

export async function runDiscovery(config = {}) {
  return withLab(discovery, config, async (browser, origin) => {
    const routes = [];
    for (const name of ['document', 'navigator', 'toolManager']) {
      routes.push(await trial(browser, origin, name));
    }
    return { routes };
  });
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(await runDiscovery(configFromArgs()), null, 2));
}
