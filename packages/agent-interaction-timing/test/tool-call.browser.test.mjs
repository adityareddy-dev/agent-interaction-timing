import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { openLab, skip, SURFACES } from './browser-lab.mjs';

const near = (value, expected, slack = 40) =>
  assert.ok(value >= expected - 1 && value < expected + slack, `${value} is not about ${expected}`);

/** The entry has to start just before the callback did, and end just after its promise settled. */
function assertInterval(entry, { start, end }) {
  const message = JSON.stringify({ entry, start, end });
  assert.ok(entry.startTime <= start && start - entry.startTime < 5, message);
  const endTime = entry.startTime + entry.duration;
  assert.ok(endTime >= end - 0.2 && endTime - end < 5, message);
}

for (const [browser, surfaces] of [['current', ['toolManager', 'modelContext']], ['older', ['modelContext']]]) {
  describe(`"tool-call" entries, ${browser} browser surface`, { skip }, () => {
    let lab;
    before(async () => { lab = await openLab(SURFACES[browser]); });
    after(() => lab?.close());

    test('this browser has the surfaces that the tests are about', async () => {
      const found = await lab.run('/plain', () => [typeof window.toolManager, typeof document.modelContext,
        PerformanceObserver.supportedEntryTypes.includes('tool-call')]);
      assert.deepEqual(found, [browser === 'current' ? 'object' : 'undefined', 'object', false]);
    });

    for (const surface of surfaces) {
      test(`${surface}: success`, async () => {
        const { entry, times } = await lab.run('/installed', async surface => {
          const { register, call, observe, until, track, wait } = lab;
          const entries = observe();
          const times = [];
          await register(surface, { name: 'ok', execute: track(times, async () => { await wait(60); return { a: 1 }; }) });
          await wait(100);
          await call(surface, 'ok');
          await until(() => entries.length);
          return { entry: entries[0].toJSON(), times };
        }, surface);
        assert.equal(entry.name, 'ok');
        assert.equal(entry.entryType, 'tool-call');
        assert.equal(entry.status, 'success');
        assert.equal(entry.caller, 'unknown');
        assert.equal(entry.callerOrigin, null);
        assertInterval(entry, times[0]);
      });

      test(`${surface}: error, for a rejection and for a synchronous throw`, async () => {
        const { entries, outcomes } = await lab.run('/installed', async surface => {
          const { register, call, observe, outcome, until } = lab;
          const entries = observe();
          await register(surface, { name: 'rejects', execute: async () => { throw new RangeError('no'); } });
          await register(surface, { name: 'throws', execute() { throw new RangeError('no'); } });
          const outcomes = [await outcome(call(surface, 'rejects')), await outcome(call(surface, 'throws'))];
          await until(() => entries.length === 2);
          return { entries: entries.map(e => [e.name, e.status]), outcomes };
        }, surface);
        assert.deepEqual(entries, [['rejects', 'error'], ['throws', 'error']]);
        assert.ok(outcomes.every(o => o.error));
      });

      test(`${surface}: cancelled, before the page's own abort listeners, and only once`, async () => {
        const result = await lab.run('/installed', async surface => {
          const { register, call, observe, outcome, until, wait } = lab;
          const entries = observe({ type: 'tool-call' });
          const atAbort = [];
          const signals = [];
          await register(surface, {
            name: 'slow',
            async execute(_, { signal }) {
              signals.push(signal);
              signal.addEventListener('abort', () => atAbort.push(...entries.observer.takeRecords()), true);
              await wait(120);
              return 1;
            },
          });
          const controller = new AbortController();
          const pending = outcome(call(surface, 'slow', { signal: controller.signal }));
          await until(() => signals.length);
          // An event that page script dispatches doesn't cancel anything.
          signals[0].dispatchEvent(new Event('abort'));
          await wait(50);
          controller.abort();
          const result = await pending;
          await wait(150);
          return { result, atAbort: atAbort.map(e => e.toJSON()), later: entries.length };
        }, surface);
        assert.deepEqual(result.result, { error: 'AbortError' });
        assert.equal(result.atAbort.length, 1);
        assert.equal(result.atAbort[0].status, 'cancelled');
        near(result.atAbort[0].duration, 50);
        assert.equal(result.later, 0);
      });

      test(`${surface}: a call that settles before the abort arrives is a success`, async () => {
        const result = await lab.run('/installed', async surface => {
          const { register, call, observe, outcome, until, wait } = lab;
          const entries = observe();
          const controller = new AbortController();
          await register(surface, { name: 'close', async execute() { await wait(20); controller.abort(); return 1; } });
          const { error } = await outcome(call(surface, 'close', { signal: controller.signal }));
          await until(() => entries.length);
          await wait(50);
          return [error, ...entries.map(e => e.status)];
        }, surface);
        assert.deepEqual(result, ['AbortError', 'success']);
      });

      test(`${surface}: a result that can't be sent back is an error`, async () => {
        const { entries, outcomes, reads } = await lab.run('/installed', async surface => {
          const { register, call, observe, outcome, until } = lab;
          const entries = observe();
          let reads = 0;
          const cyclic = {};
          cyclic.self = cyclic;
          const results = {
            cyclic, bigint: { n: 1n }, function: () => {}, symbol: Symbol('s'),
            throwingGetter: { get x() { reads++; throw new Error('getter'); } },
            throwingToJSON: { toJSON() { reads++; throw new Error('toJSON'); } },
            undefinedToJSON: { toJSON() { reads++; } },
          };
          const outcomes = {};
          for (const [name, result] of Object.entries(results)) {
            await register(surface, { name, execute: () => result });
            outcomes[name] = (await outcome(call(surface, name))).error;
          }
          await until(() => entries.length === Object.keys(results).length);
          return { entries: Object.fromEntries(entries.map(e => [e.name, e.status])), outcomes, reads };
        }, surface);
        const names = ['cyclic', 'bigint', 'function', 'symbol', 'throwingGetter', 'throwingToJSON', 'undefinedToJSON'];
        assert.deepEqual(entries, Object.fromEntries(names.map(name => [name, 'error'])));
        assert.ok(names.every(name => outcomes[name]), JSON.stringify(outcomes));
        assert.equal(reads, 3);
      });

      test(`${surface}: overlapping calls keep their own times`, async () => {
        const { entries, times } = await lab.run('/installed', async surface => {
          const { register, call, observe, until, track, wait } = lab;
          const entries = observe();
          const times = { long: [], short: [] };
          await register(surface, { name: 'long', execute: track(times.long, () => wait(150)) });
          await register(surface, { name: 'short', execute: track(times.short, () => wait(20)) });
          const first = call(surface, 'long');
          await wait(60);
          await Promise.all([first, call(surface, 'long'), call(surface, 'short')]);
          await until(() => entries.length === 3);
          return { entries: entries.map(e => e.toJSON()), times };
        }, surface);
        assert.deepEqual(entries.map(e => e.name), ['short', 'long', 'long']);
        assertInterval(entries[0], times.short[0]);
        assertInterval(entries[1], times.long[0]);
        assertInterval(entries[2], times.long[1]);
      });

      test(`${surface}: a tool that is unregistered during its call still gets its entry`, async () => {
        const { entries, listed } = await lab.run('/installed', async surface => {
          const { register, call, observe, until, wait } = lab;
          const entries = observe();
          const registration = new AbortController();
          await register(surface, {
            name: 'gone',
            async execute() { registration.abort(); await wait(40); return 'done'; },
          }, registration.signal).catch(() => {});
          await call(surface, 'gone');
          await until(() => entries.length);
          const listed = (await document.modelContext.getTools()).length;
          return { entries: entries.map(e => e.toJSON()), listed };
        }, surface);
        assert.equal(listed, 0);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].status, 'success');
        near(entries[0].duration, 40);
      });

      test(`${surface}: callers and tools see the same with and without the script`, async () => {
        const probe = async surface => {
          const { register, call, outcome } = lab;
          const seen = [];
          const results = {
            nothing: undefined, null: null, number: -0, nan: NaN, text: 'a "b" \ud800', list: [1, , undefined, () => 1],
            nested: { b: 1, 2: 'x', a: { c: [true, null] }, skipped: undefined, date: new Date(0) }, map: new Map([[1, 2]]),
            cyclic: (o => (o.o = o))({}), symbol: Symbol('s'), bigint: 5n, function: () => 1,
            bare: Object.assign(Object.create(null), { a: 1 }), url: new URL('https://a.example/'), boxed: Object('x'),
            toText: { toJSON: () => 'text' }, toNumber: { toJSON: () => 5 }, toNothing: { toJSON() {} },
            raw: { id: JSON.rawJSON('9007199254740993'), list: [JSON.rawJSON('1.10')] },
            getter: { get x() { seen.push('get x'); return 1; } },
            json: { toJSON(key) { seen.push(`toJSON ${key}`); return { y: 1 }; } },
          };
          const outcomes = {};
          for (const [name, result] of Object.entries(results)) {
            await register(surface, { name, execute: async () => result });
            const { value, error } = await outcome(call(surface, name));
            outcomes[name] = error ?? JSON.stringify(value) ?? 'undefined';
          }

          class Tool {
            #execute = function (input, options) {
              seen.push(this === undefined, Object.keys(options), options.signal instanceof AbortSignal, arguments.length);
            };
            get name() { seen.push('name'); return { toString: () => { seen.push('toString'); return 'class'; } }; }
            get description() { seen.push('description'); return 'd'; }
            get execute() { seen.push('execute'); return this.#execute; }
            get naturalLanguageProperties() {
              seen.push('naturalLanguageProperties');
              return { description: 'd', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
            }
          }
          const manager = surface === 'toolManager' ? toolManager : document.modelContext;
          await manager.registerTool(new Tool());
          await call(surface, 'class');
          await manager.registerTool(Object.freeze({
            name: 'frozen', description: 'd', execute() {},
            naturalLanguageProperties: { description: 'd', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } },
          }));

          const failures = [];
          const fail = async (...args) => {
            const promise = (() => { try { return manager.registerTool(...args); } catch (e) { return e; } })();
            failures.push(promise instanceof Promise, await Promise.resolve(promise).catch(e => `${e.name}: ${e.message}`));
          };
          const good = { name: 'good', description: 'd', execute() {} };
          await fail();
          await fail(null);
          await fail({});
          await fail({ ...good, execute: 1 });
          await fail({ ...good, name: undefined });
          await fail({ ...good, name: Symbol('s') });
          await fail({ ...good, name: 'not valid' });
          await fail({ ...good, name: 'class' });
          await fail({ ...good, get name() { throw new RangeError('mine'); } });
          await fail({ ...good, naturalLanguageProperties: null });
          await fail({ ...good, exposedToOrigins: ['http://insecure.example'] }, { exposedTo: ['http://insecure.example'] });
          await fail({ ...good, signal: AbortSignal.abort('stop') }, { signal: AbortSignal.abort('stop') });
          await fail({ ...good, signal: 1 }, { signal: 1 });
          failures.push(await manager.registerTool.call({}, good).catch(e => `${e.name}: ${e.message}`));
          const { registerTool } = Object.getPrototypeOf(manager);
          const { value, ...flags } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(manager), 'registerTool');
          return { outcomes, seen, failures, flags, shape: [registerTool.name, registerTool.length] };
        };
        const without = await lab.run('/plain', probe, surface);
        assert.deepEqual(await lab.run('/installed', probe, surface), without);
        assert.equal(without.seen.filter(s => s === 'get x').length, 1);
      });

      test(`${surface}: no entry if the document is gone when the result or the error is read`, async () => {
        const counts = await lab.run('/installed', async surface => {
          const counts = {};
          // Chrome 158 to 161 don't read the message of an object that a tool throws.
          for (const kind of window.ToolSource ? ['result', 'error'] : ['result']) {
            for (const removes of [false, true]) {
              const frame = document.createElement('iframe');
              frame.src = '/installed';
              document.body.append(frame);
              await new Promise(resolve => (frame.onload = resolve));
              const inner = frame.contentWindow;
              const entries = inner.lab.observe({ type: 'tool-call' });
              let read = false;
              const value = {
                get message() {
                  if (removes) frame.remove();
                  read = true;
                  return 'reason';
                },
              };
              await inner.lab.register(surface, {
                name: 'leaves',
                execute() {
                  if (kind === 'error') throw value;
                  return value;
                },
              });
              inner.lab.outcome(inner.lab.call(surface, 'leaves'));
              await lab.until(() => read);
              await lab.wait(20);
              // A removed document's observer isn't called any more, but it still has its entries.
              counts[`${kind}, ${removes ? 'removed' : 'kept'}`] =
                entries.length + entries.observer.takeRecords().length;
              frame.remove();
            }
          }
          return counts;
        }, surface);
        assert.deepEqual(counts, { 'result, kept': 1, 'result, removed': 0,
          ...(browser === 'current' && { 'error, kept': 1, 'error, removed': 0 }) });
      });
    }

    if (browser === 'older') return;

    test('tools without natural language properties are cloned, not turned into JSON', async () => {
      const probe = async () => {
        const { call, observe, outcome, until } = lab;
        const entries = PerformanceObserver.supportedEntryTypes.includes('tool-call') ? observe() : null;
        const seen = [];
        const cyclic = { date: new Date(5) };
        cyclic.self = cyclic;
        const results = {
          nothing: undefined, cyclic, map: new Map([[1, 2n]]), blob: new Blob(['abc']),
          getter: { get x() { seen.push('get x'); return 1; }, toJSON: undefined },
          function: { f() {} }, element: document.body, symbol: Symbol('s'),
          throwing: { get x() { seen.push('throw'); throw new Error('getter'); } },
        };
        const outcomes = {};
        for (const [name, result] of Object.entries(results)) {
          await toolManager.registerTool({ name, execute: () => result });
          const { value, error } = await outcome(call('toolManager', name));
          outcomes[name] = error ?? `${Object.prototype.toString.call(value)} ${Object.keys(value ?? {})}`;
          if (name === 'cyclic') outcomes[name] += value.self === value && value.date.getTime();
          if (name === 'blob') outcomes[name] += await value.text();
          if (name === 'map') outcomes[name] += String(value.get(1));
        }
        await until(() => !entries || entries.length === Object.keys(results).length);
        return { outcomes, seen, statuses: entries && Object.fromEntries(entries.map(e => [e.name, e.status])) };
      };
      const without = await lab.run('/plain', probe);
      const { statuses, ...rest } = await lab.run('/installed', probe);
      assert.deepEqual(rest, { outcomes: without.outcomes, seen: without.seen });
      assert.deepEqual(rest.seen, ['get x', 'throw']);
      assert.deepEqual(statuses, {
        nothing: 'success', cyclic: 'success', map: 'success', blob: 'success', getter: 'success',
        function: 'error', element: 'error', symbol: 'error', throwing: 'error',
      });
    });

    test('a long animation frame does not name this script as the callback of a tool', async () => {
      const probe = async () => {
        const frames = lab.observe({ type: 'long-animation-frame' });
        await new Promise(resolve => {
          document.head.append(Object.assign(document.createElement('script'), { src: '/page-tool.js', onload: resolve }));
        });
        await lab.register('toolManager', { name: 'slow', execute: pageTool });
        await lab.call('toolManager', 'slow');
        const scripts = () => frames.flatMap(frame => frame.scripts).filter(s => s.invokerType === 'user-callback' && s.duration >= 79);
        await lab.until(() => scripts().length);
        return scripts().map(s => [s.invoker, s.sourceFunctionName, new URL(s.sourceURL || 'about:blank').pathname]);
      };
      assert.deepEqual(await lab.run('/plain', probe), [['ToolExecuteCallback', 'pageTool', '/page-tool.js']]);
      assert.deepEqual(await lab.run('/installed', probe), [['ToolExecuteCallback', '', 'blank']]);
    });

    test('the end time is taken before the result is serialized', async () => {
      const duration = await lab.run('/installed', async () => {
        const entries = lab.observe();
        await lab.register('toolManager', { name: 'heavy', execute: () => ({ get x() { lab.burn(80); return 1; } }) });
        await lab.call('toolManager', 'heavy');
        await lab.until(() => entries.length);
        return entries[0].duration;
      });
      assert.ok(duration < 40, `${duration}`);
    });

    test('toJSON() that a page added to every object still runs once', async () => {
      const probe = async () => {
        let calls = 0;
        await lab.register('toolManager', { name: 'polluted', execute() {
          Object.prototype.toJSON = function () { calls++; return Array.isArray(this) ? this : [Object.keys(this).length]; };
          return { a: 1, b: 2 };
        } });
        const value = await lab.call('toolManager', 'polluted');
        delete Object.prototype.toJSON;
        return [calls, JSON.stringify(value)];
      };
      assert.deepEqual(await lab.run('/installed', probe), await lab.run('/plain', probe));
    });

    test('the entry has the interface from the draft', async () => {
      const result = await lab.run('/installed', async () => {
        const { observe, register, call, until } = lab;
        const entries = observe();
        await register('toolManager', { name: 'ok', execute() {} });
        await call('toolManager', 'ok');
        await until(() => entries.length);
        const [entry] = entries;
        const before = JSON.stringify(entry);
        for (const key of Object.keys(entry.toJSON())) entry[key] = 'changed';
        const attempt = f => { try { return f(); } catch (e) { return e.name; } };
        const getter = Object.getOwnPropertyDescriptor(PerformanceToolCallTiming.prototype, 'status');
        return {
          supported: PerformanceObserver.supportedEntryTypes,
          sameArray: PerformanceObserver.supportedEntryTypes === PerformanceObserver.supportedEntryTypes,
          frozen: Object.isFrozen(PerformanceObserver.supportedEntryTypes),
          instance: [entry instanceof PerformanceToolCallTiming, entry instanceof PerformanceEntry,
            Object.getPrototypeOf(PerformanceToolCallTiming) === PerformanceEntry, String(entry)],
          readOnly: JSON.stringify(entry) === before && getter.set === undefined && getter.enumerable,
          keys: Object.keys(entry.toJSON()),
          sameJSON: before === JSON.stringify(entry.toJSON()),
          sameNavigation: entry.navigationId === performance.mark('m').navigationId && entry.navigationId > 0,
          construct: [attempt(() => new PerformanceToolCallTiming()), attempt(() => PerformanceToolCallTiming.prototype.status)],
          enumerable: Object.keys(window).includes('PerformanceToolCallTiming'),
          timeline: performance.getEntries().filter(e => e.entryType === 'tool-call' || e.name === 'tool-call').length +
            performance.getEntriesByType('tool-call').length + performance.getEntriesByName('ok').length,
        };
      });
      assert.ok(result.supported.includes('tool-call'));
      assert.deepEqual(result.supported, [...result.supported].sort());
      delete result.supported;
      assert.deepEqual(result, {
        sameArray: true, frozen: true,
        instance: [true, true, true, '[object PerformanceToolCallTiming]'],
        readOnly: true,
        keys: ['name', 'entryType', 'startTime', 'duration', 'navigationId', 'status', 'caller', 'callerOrigin'],
        sameJSON: true, sameNavigation: true, construct: ['TypeError', 'TypeError'], enumerable: false, timeline: 0,
      });
    });

    test('observers: task delivery, buffered, takeRecords, disconnect, mixed types and callback arguments', async () => {
      const result = await lab.run('/installed', async () => {
        const { observe, register, call, until, wait } = lab;
        await register('toolManager', { name: 'ok', execute() {} });
        const live = observe({ type: 'tool-call' });
        await call('toolManager', 'ok');
        await until(() => live.length);

        const out = {};
        const buffered = observe();
        out.synchronous = buffered.length;
        await Promise.resolve();
        out.microtask = buffered.length;
        await until(() => buffered.length);
        out.buffered = buffered.length;
        const unbuffered = observe({ type: 'tool-call' });
        const taking = observe();
        out.taken = taking.observer.takeRecords().map(e => e.name);
        const gone = observe();
        gone.observer.disconnect();
        out.afterDisconnect = gone.observer.takeRecords().length;
        await wait(30);
        out.notDelivered = [unbuffered.length, taking.length, gone.length];

        const mixed = observe({ entryTypes: ['mark', 'tool-call', 'no-such-type'] });
        const single = observe({ type: 'tool-call' });
        single.observer.observe({ type: 'mark' });
        performance.mark('marked');
        await call('toolManager', 'ok');
        await until(() => mixed.length === 2 && single.length === 2);
        out.mixed = [mixed, single].map(entries => entries.map(e => e.name).sort());

        // entryTypes replaces what the observer had, in both directions.
        mixed.length = 0;
        mixed.observer.observe({ entryTypes: ['tool-call'] });
        performance.mark('ignored');
        await call('toolManager', 'ok');
        await until(() => mixed.length);
        mixed.observer.observe({ entryTypes: ['mark'] });
        await call('toolManager', 'ok');
        performance.mark('seen');
        await wait(50);
        out.replaced = mixed.map(e => e.name);

        class Sub extends PerformanceObserver {}
        out.callback = await new Promise(resolve => {
          const observer = new Sub(function (list, second, options) {
            resolve([this === observer, second === observer, observer instanceof Sub, observer instanceof PerformanceObserver,
              observer.constructor === Sub, list instanceof PerformanceObserverEntryList, options.droppedEntriesCount,
              list.getEntriesByType('tool-call').length > 0, list.getEntriesByType('mark').length,
              list.getEntriesByName('ok', 'tool-call').length > 0, list.getEntriesByName('no').length]);
          });
          observer.observe({ type: 'tool-call', buffered: true });
        });

        const attempt = f => { try { f(); return 'ok'; } catch (e) { return e.name; } };
        const errors = make => {
          const one = make(); const two = make();
          return [
            attempt(() => one.observe()), attempt(() => one.observe({})), attempt(() => one.observe({ entryTypes: 'mark' })),
            attempt(() => one.observe({ type: 'mark', entryTypes: ['mark'] })), attempt(() => one.observe({ entryTypes: [] })),
            attempt(() => one.observe({ type: 'mark' })), attempt(() => two.observe({ type: 'mark' })),
            attempt(() => two.observe({ entryTypes: ['mark'] })), attempt(() => PerformanceObserver()),
            attempt(() => new PerformanceObserver()), attempt(() => PerformanceObserver.prototype.observe.call({}, { type: 'mark' })),
          ];
        };
        out.errors = errors(() => new PerformanceObserver(() => {}));
        const typed = observe({ type: 'tool-call' }).observer;
        out.typeLock = attempt(() => typed.observe({ entryTypes: ['mark'] }));
        out.listLock = attempt(() => observe({ entryTypes: ['tool-call'] }).observer.observe({ type: 'mark' }));
        return out;
      });
      assert.deepEqual(result, {
        synchronous: 0, microtask: 0, buffered: 1, taken: ['ok'], afterDisconnect: 0, notDelivered: [0, 0, 0],
        mixed: [['marked', 'ok'], ['marked', 'ok']], replaced: ['ok', 'seen'],
        callback: [true, true, true, true, true, true, 0, true, 0, true, 0],
        errors: ['TypeError', 'TypeError', 'TypeError', 'TypeError', 'ok', 'InvalidModificationError', 'ok',
          'InvalidModificationError', 'TypeError', 'TypeError', 'TypeError'],
        typeLock: 'InvalidModificationError', listLock: 'InvalidModificationError',
      });
    });

    test('150 entries are buffered, and the first callback says how many were dropped', async () => {
      const result = await lab.run('/installed', async () => {
        const { register, call, until } = lab;
        await register('toolManager', { name: 'ok', execute() {} });
        const live = lab.observe({ type: 'tool-call' });
        for (let i = 0; i < 153; i++) await call('toolManager', 'ok');
        await until(() => live.length === 153);
        const calls = [];
        new PerformanceObserver((list, _, options) => calls.push([list.getEntries().length, options.droppedEntriesCount]))
          .observe({ type: 'tool-call', buffered: true });
        await until(() => calls.length === 1);
        await call('toolManager', 'ok');
        await until(() => calls.length === 2);
        return calls;
      });
      assert.deepEqual(result, [[150, 3], [1, undefined]]);
    });

    test('an exception in a callback is reported and the other observers still get their entries', async () => {
      const result = await lab.run('/installed', async () => {
        const reported = [];
        addEventListener('error', event => { reported.push(event.message); event.preventDefault(); });
        await lab.register('toolManager', { name: 'ok', execute() {} });
        new PerformanceObserver(() => { throw new Error('mine'); }).observe({ type: 'tool-call' });
        const entries = lab.observe();
        await lab.call('toolManager', 'ok');
        await lab.until(() => entries.length);
        return reported;
      });
      assert.deepEqual(result, ['Uncaught Error: mine']);
    });

    test('uninstall puts the browser back, and a tool keeps working', async () => {
      const result = await lab.run('/plain', async () => {
        const { installToolCallTiming } = await import('/src/tool-call.mjs');
        const snapshot = () => [PerformanceObserver, PerformanceObserver.prototype.constructor,
          PerformanceObserver.prototype.observe, PerformanceObserver.prototype.disconnect,
          PerformanceObserver.prototype.takeRecords, PerformanceObserver.supportedEntryTypes,
          ToolManager.prototype.registerTool, ModelContext.prototype.registerTool, window.PerformanceToolCallTiming];
        const same = (a, b) => a.map((value, i) => value === b[i]);
        const before = snapshot();
        const first = installToolCallTiming();
        const second = installToolCallTiming();
        await lab.register('toolManager', { name: 'ok', execute: () => 'result' });
        const changed = same(snapshot(), before);
        first.uninstall();
        first.uninstall();
        const stillInstalled = PerformanceObserver.supportedEntryTypes.includes('tool-call');
        second.uninstall();
        const restored = same(snapshot(), before);
        const value = await lab.call('toolManager', 'ok');
        const third = installToolCallTiming();
        const entries = lab.observe();
        await lab.call('toolManager', 'ok');
        await lab.until(() => entries.length);
        // Another script wrapped registerTool after this one. It stays.
        const other = ToolManager.prototype.registerTool = function () {};
        third.uninstall();
        return { native: [first.native, second.native], changed: changed.includes(true), stillInstalled,
          restored: !restored.includes(false), property: 'PerformanceToolCallTiming' in window, value,
          afterReinstall: entries.length, keptOther: ToolManager.prototype.registerTool === other };
      });
      assert.deepEqual(result, { native: [false, false], changed: false, stillInstalled: true, restored: true,
        property: false, value: 'result', afterReinstall: 1, keptOther: true });
    });

    test('dist/tool-call.js works when wpt run --inject-script pastes it into a page', async () => {
      const result = await lab.run('/inlined', async () => {
        const entries = lab.observe();
        await lab.register('toolManager', { name: 'ok', execute() {} });
        await lab.call('toolManager', 'ok');
        await lab.until(() => entries.length);
        return [entries[0].status, document.querySelectorAll('script').length, typeof installToolCallTiming];
      });
      assert.deepEqual(result, ['success', 1, 'undefined']);
    });

    test('nested wrappers and surfaces built on each other still give one entry', async () => {
      const names = await lab.run('/plain', async () => {
        const { installToolCallTiming } = await import('/src/tool-call.mjs');
        // An older surface written in page script that hands a copy of the tool to the current one.
        ModelContext.prototype.registerTool = tool => toolManager.registerTool({ ...tool,
          naturalLanguageProperties: { description: tool.description, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } } });
        installToolCallTiming();
        const entries = lab.observe();
        await lab.register('modelContext', { name: 'copied', execute() {} });
        await lab.call('toolManager', 'copied');
        await lab.wait(50);
        return entries.map(e => e.name);
      });
      assert.deepEqual(names, ['copied']);
    });
  });
}
