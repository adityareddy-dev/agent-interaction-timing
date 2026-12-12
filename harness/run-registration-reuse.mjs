import assert from 'node:assert/strict';
import { cdpConsumer, isMain, waitUntil, withLab } from './lab-browser.mjs';

const html = `
<title>Two pending lookups</title>
<script>
const context = document.modelContext;
const events = [];
const pending = new Map();
const mark = (type, fields) => events.push({ type, pageMs: performance.now(), ...fields });
for (const type of ['toolactivated', 'toolcancel']) {
  context.addEventListener(type, e => mark(type, {
    name: e.toolName, hasTool: 'tool' in e, hasInvocationId: 'invocationId' in e,
  }));
}
let registration;
window.fixture = {
  events,
  async register(label, name) {
    registration?.abort();
    registration = new AbortController();
    await context.registerTool({
      name, description: 'Read a fixture value', inputSchema: { type: 'object', properties: {} },
      execute(_, options) {
        mark('start', { label, name });
        options.signal.addEventListener('abort', () => mark('abort', { label }), { once: true });
        return new Promise(resolve => pending.set(label, () => {
          mark('resolve', { label });
          resolve({ label });
        }));
      },
    }, { signal: registration.signal });
  },
  finish(label) { pending.get(label)(); },
};
</script>`;

async function trial(browser, origin, control, order) {
  const page = await browser.newPage();
  try {
    const host = await cdpConsumer(page);
    assert.equal(host.unavailable, null);
    await page.goto(origin + '/page');
    const names = { old: 'lookup', replacement: control ? 'other' : 'lookup' };
    const calls = {};
    for (const [label, name] of Object.entries(names)) {
      const previous = host.events.length;
      await page.evaluate(([label, name]) => window.fixture.register(label, name), [label, name]);
      assert.ok(await waitUntil(() => host.events.slice(previous).some(e =>
        e.event === 'toolsAdded' && e.data.tools.some(t => t.name === name)), 2000));
      if (label === 'replacement') {
        assert.ok(host.events.slice(previous).some(e => e.event === 'toolsRemoved'));
        assert.equal(host.responded(calls.old.invocationId), undefined);
      }
      calls[label] = await host.invoke(name, {});
      await page.waitForFunction(key => window.fixture.events.some(e => e.type === 'start' && e.label === key),
        label, { timeout: 2000 });
    }
    assert.notEqual(calls.old.invocationId, calls.replacement.invocationId);
    for (const [label, action] of order) {
      const id = calls[label].invocationId;
      assert.equal(host.responded(id), undefined);
      if (action === 'cancel') await host.cdp.send('WebMCP.cancelInvocation', { invocationId: id });
      else await page.evaluate(key => window.fixture.finish(key), label);
      const response = await waitUntil(() => host.responded(id), 2000);
      assert.equal(response?.data.status, action === 'cancel' ? 'Canceled' : 'Completed');
      if (action === 'complete') assert.deepEqual(response.data.output, { label });
      else await page.evaluate(key => window.fixture.finish(key), label);
    }
    await page.waitForFunction(count => {
      const seen = window.fixture.events.filter(e => e.type === 'toolcancel');
      return seen.length >= count && window.fixture.events.filter(e => e.type === 'toolactivated').length >= 2;
    }, order.filter(([, action]) => action === 'cancel').length, { timeout: 2000 });
    const pageEvents = await page.evaluate(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
      return window.fixture.events;
    });
    const terminals = host.events.filter(e => e.event === 'toolResponded');
    assert.equal(terminals.length, 2);
    assert.deepEqual(terminals.map(e => e.data.invocationId), order.map(([label]) => calls[label].invocationId));
    assert.deepEqual(pageEvents.filter(e => e.type === 'abort').map(e => e.label),
      order.filter(([, action]) => action === 'cancel').map(([label]) => label));
    return { control, order, names, calls, pageEvents,
      registrationAndInvocation: host.events.filter(e => e.event !== 'toolResponded'), terminals };
  } finally {
    await page.close();
  }
}

export function runReuse() {
  return withLab(html, {}, async (browser, origin) => {
    const cases = [];
    for (const first of ['old', 'replacement']) {
      const second = first === 'old' ? 'replacement' : 'old';
      for (const [a, b] of [['complete', 'complete'], ['cancel', 'complete'], ['complete', 'cancel'], ['cancel', 'cancel']]) {
        cases.push(await trial(browser, origin, false, [[first, a], [second, b]]));
      }
      cases.push(await trial(browser, origin, true, [[first, 'cancel'], [second, 'complete']]));
    }
    return { observationAfterLastActionMs: 50, cases };
  });
}

if (isMain(import.meta.url)) console.log(JSON.stringify(await runReuse(), null, 2));
