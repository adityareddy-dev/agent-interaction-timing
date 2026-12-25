import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installToolCallTiming } from '../src/tool-call.mjs';
import { AgentInteractionTiming } from '../src/index.mjs';
import { buildToolCallScript } from '../scripts/build-tool-call.mjs';

test('dist/tool-call.js is up to date', () => {
  const built = readFileSync(new URL('../dist/tool-call.js', import.meta.url), 'utf8');
  assert.ok(built === buildToolCallScript(), 'run "npm run build:tool-call"');
});

test('the build refuses code that a classic or inline script can not hold', () => {
  for (const code of [
    "import x from 'y';", 'export { x };', "const x = '</script>';", "const x = '<!--';", "const x = '\u00e9';",
  ]) assert.throws(() => buildToolCallScript(code), /can't become a classic script/, code);
});

/** A window with the parts that installToolCallTiming() looks at before it changes anything. */
function fakeWindow(types, surfaces) {
  class PerformanceObserver { static get supportedEntryTypes() { return types; } }
  return { PerformanceObserver, ...surfaces };
}

/** Stands in for the browser's interface. It reads the whole tool and puts it in `tools`. */
function toolManager(tools = []) {
  class ToolManager {
    registerTool(tool) { tools.push({ ...tool }); }
    get [Symbol.toStringTag]() { return 'ToolManager'; }
  }
  return ToolManager;
}

/** A window that is made of Node's own classes, so that calls can add entries. */
function nodeWindow(changes) {
  const tools = [];
  const win = { PerformanceObserver, PerformanceEntry, PerformanceMark, PerformanceObserverEntryList, performance,
    JSON, Array, setTimeout, structuredClone, reportError: error => { throw error; },
    document: { defaultView: {} }, ToolManager: toolManager(tools), ...changes };
  const register = (name, execute) => {
    new win.ToolManager().registerTool({ name, execute, naturalLanguageProperties: {} });
    return tools.at(-1).execute;
  };
  return { win, register };
}

function installIn(t, win) {
  const installed = installToolCallTiming(win);
  t.after(() => installed.uninstall());
  return installed;
}

test('a native "tool-call" entry is left alone', () => {
  const ToolManager = toolManager();
  const win = fakeWindow(['mark', 'tool-call'], { ToolManager, PerformanceToolCallTiming: class {} });
  const before = { ...win, registerTool: ToolManager.prototype.registerTool };
  assert.deepEqual(installToolCallTiming(win), { native: true });
  assert.deepEqual({ ...win, registerTool: ToolManager.prototype.registerTool }, before);
});

test('nothing is announced without WebMCP or without PerformanceObserver', () => {
  const win = fakeWindow(['mark'], {});
  const before = { ...win };
  for (const target of [win, {}, { ToolManager: toolManager() }]) {
    const result = installToolCallTiming(target);
    assert.equal(result.native, false);
    assert.equal(result.installed, false);
    result.uninstall();
  }
  assert.deepEqual({ ...win }, before);
  assert.deepEqual(win.PerformanceObserver.supportedEntryTypes, ['mark']);
});

test('a global of the page with the same name is left alone', () => {
  const own = class ToolManager { registerTool() {} };
  for (const ToolManager of [{}, () => {}, { prototype: {} }, own]) {
    const win = fakeWindow(['mark'], { ToolManager });
    const before = { ...win, registerTool: own.prototype.registerTool };
    assert.equal(installToolCallTiming(win).installed, false);
    assert.deepEqual({ ...win, registerTool: own.prototype.registerTool }, before);
  }
});

test('a tool whose document is not fully active any more adds no entry', async t => {
  // A removed frame can't run script to check this.
  const { win, register } = nodeWindow();
  assert.equal(installIn(t, win).installed, true);
  const observer = new win.PerformanceObserver(() => {});
  observer.observe({ type: 'tool-call' });
  const execute = register('leaves', async leave => {
    if (leave) win.document.defaultView = null;
    return 'done';
  });

  assert.equal(await execute(false), 'done');
  assert.deepEqual(observer.takeRecords().map(entry => entry.name), ['leaves']);
  await execute(true);
  assert.deepEqual(observer.takeRecords(), []);
});

// How the browser turns the result of a tool into text for the agent.
const CONVERSIONS = {
  'Chrome 162': value => {
    const text = value === undefined ? 'null' : JSON.stringify(value);
    if (text === undefined) throw new TypeError('no JSON');
    return text;
  },
  'Chrome 158 to 161': value =>
    (typeof value === 'object' && value !== null) || typeof value === 'function'
      ? `${JSON.stringify(value)}` : `${value}`,
};

for (const [browser, convert] of Object.entries(CONVERSIONS)) {
  test(`the agent gets the same text with and without the script, in ${browser}`, async t => {
    const { win, register } = nodeWindow();
    installIn(t, win);
    const cyclic = {};
    cyclic.self = cyclic;
    const results = { undefined, null: null, true: true, string: 'a "b"', number: 1.5, NaN, Infinity, bigint: 5n,
      symbol: Symbol('s'), object: { b: 1, a: [undefined, () => {}] }, array: [1, 'x'], date: new Date(0),
      url: new URL('https://example.com/'), map: new Map([[1, 2]]), function: () => {}, cyclic, bigints: { n: 1n },
      boxed: Object('x'), nullPrototype: Object.assign(Object.create(null), { a: 1 }),
      toString: { toJSON: () => 'text' }, toNumber: { toJSON: () => 5 }, toNothing: { toJSON() {} },
      throws: { toJSON() { throw new RangeError('no'); } },
      raw: { id: JSON.rawJSON('9007199254740993'), price: JSON.rawJSON('1.10'), list: [JSON.rawJSON('1e400')] },
    };
    const outcome = value => {
      try { return convert(value); } catch (error) { return error.name; }
    };
    for (const [name, value] of Object.entries(results)) {
      const execute = register(name, () => value);
      assert.equal(outcome(await execute()), outcome(value), name);
    }
  });
}

test('getters and toJSON() of a result run once', async t => {
  const { win, register } = nodeWindow();
  installIn(t, win);
  let reads = 0;
  const execute = register('counts', () => ({ get x() { return ++reads; }, y: { toJSON: () => ++reads } }));
  assert.equal(JSON.stringify(await execute()), '{"x":1,"y":2}');
  assert.equal(reads, 2);
});

test('a constructor that was saved before the install says that it has no "tool-call"', t => {
  const { win } = nodeWindow();
  const Saved = win.PerformanceObserver;
  class Earlier extends Saved {}
  installIn(t, win);
  class Later extends win.PerformanceObserver {}
  const supports = ({ supportedEntryTypes }) => supportedEntryTypes.includes('tool-call');
  assert.deepEqual([win.PerformanceObserver, Later, Saved, Earlier].map(supports), [true, true, false, false]);
  assert.equal(win.PerformanceObserver.supportedEntryTypes, win.PerformanceObserver.supportedEntryTypes);
});

test('an entry type that arrives after the install is in the list', t => {
  const types = ['mark'];
  let list; // Like the browser, keep the first list that anybody reads.
  class LatePerformanceObserver extends PerformanceObserver {
    static get supportedEntryTypes() { return (list ??= Object.freeze([...types])); }
  }
  const { win } = nodeWindow({ PerformanceObserver: LatePerformanceObserver });
  installIn(t, win);
  // Another script's observer doesn't make the browser keep the short list.
  const other = new win.PerformanceObserver(() => {});
  other.observe({ entryTypes: ['mark'] });
  t.after(() => other.disconnect());
  types.push('container');
  assert.deepEqual(win.PerformanceObserver.supportedEntryTypes, ['container', 'mark', 'tool-call']);
});

test('an observer works again after an uninstall and a new install', async t => {
  const { win, register } = nodeWindow();
  const first = installToolCallTiming(win);
  const observer = new win.PerformanceObserver(() => {});
  observer.observe({ type: 'tool-call' });
  first.uninstall();
  installIn(t, win);
  observer.observe({ type: 'tool-call' });
  await register('again', () => {})();
  assert.deepEqual(observer.takeRecords().map(entry => entry.name), ['again']);
});

test('a fake clock does not stop the entries', { timeout: 5000 }, async t => {
  const { win, register } = nodeWindow();
  installIn(t, win);
  const delivered = new Promise(resolve => {
    new win.PerformanceObserver(list => resolve(list.getEntries().map(entry => entry.name))).observe({ type: 'tool-call' });
  });
  win.setTimeout = () => {};
  await register('timed', () => {})();
  assert.deepEqual(await delivered, ['timed']);
});

test('a problem while adding the entry does not change what the caller gets', async t => {
  const errors = [];
  const { win, register } = nodeWindow({ reportError: error => errors.push(error.name) });
  installIn(t, win);
  delete win.PerformanceMark;
  assert.equal(await register('works', () => 'done')(), 'done');
  assert.deepEqual(errors, ['TypeError']);
});

const call = (name, startTime, duration, status = 'success', caller = 'unknown') =>
  ({ name, startTime, duration, status, caller });
const frame = (startTime, duration) => ({
  startTime, duration, blockingDuration: duration - 50,
  scripts: [{ invoker: 'ToolExecuteCallback', invokerType: 'user-callback', startTime, duration }],
});
const toolName = record => record.attributes['browser.agent.tool.name'];

test('tool-call entries become one record each, and a cancelled call keeps its event name', () => {
  const inst = new AgentInteractionTiming();
  const entry = call('add_to_cart', 100, 42.5, 'success', 'browser-agent');
  const record = inst.processToolCallEntry(entry);
  assert.equal(record.name, 'browser.agent.tool_call');
  assert.equal(record.attributes['browser.web_vital.value'], 42.5);
  assert.equal(record.attributes['browser.agent.tool.status'], 'success');
  assert.equal(record.attributes['browser.agent.tool.caller'], 'browser-agent');
  assert.equal(toolName(record), 'add_to_cart');
  assert.equal(inst.processToolCallEntry(entry), null);

  const cancelled = inst.processToolCallEntry(call('add_to_cart', 200, 30, 'cancelled'));
  assert.equal(cancelled.name, 'browser.agent.tool_cancel');
  assert.equal(cancelled.attributes['browser.web_vital.value'], 30);
  assert.equal(inst.processToolCallEntry(call('add_to_cart', 300, 0, 'invalid-input')).name, 'browser.agent.tool_call');
  assert.equal(inst.records.length, 3);
});

test('a frame gets the tool that started in its script, not one that only overlaps it', () => {
  const inst = new AgentInteractionTiming();
  inst.processToolCallEntry(call('background', 100, 5000));
  inst.processToolCallEntry(call('first', 1000, 80));
  inst.processToolCallEntry(call('second', 1080.1, 90));
  assert.equal(toolName(inst.processLoafEntry(frame(1000, 80))), 'first');
  assert.equal(toolName(inst.processLoafEntry(frame(1080, 90))), 'second');
});

test('a frame is not named after a call just before or just after its script', () => {
  const inst = new AgentInteractionTiming();
  inst._toolCallObserver = { takeRecords: () => [] };
  inst.processToolCallEntry(call('before', 999.5, 0.2));
  inst.processToolCallEntry(call('after', 1100.3, 1));
  assert.equal(inst.processLoafEntry(frame(1000, 100)), null);
  inst.processToolCallEntry(call('mine', 999.9, 3000));
  assert.equal(toolName(inst.records.at(-1)), 'mine');
  assert.equal(inst.records.at(-1).name, 'browser.agent.tool_frame');
});

test('a frame that comes first waits for the entry of its own call', () => {
  const inst = new AgentInteractionTiming();
  inst._toolCallObserver = { takeRecords: () => [] };
  assert.equal(inst.processLoafEntry(frame(1000, 200)), null);
  inst.processToolCallEntry(call('other', 900, 20));
  assert.deepEqual(inst.records.map(toolName), ['other']);
  inst.processToolCallEntry(call('mine', 1000, 4000));
  assert.deepEqual(inst.records.map(r => [r.name, toolName(r)]), [
    ['browser.agent.tool_call', 'other'], ['browser.agent.tool_call', 'mine'], ['browser.agent.tool_frame', 'mine'],
  ]);
});
