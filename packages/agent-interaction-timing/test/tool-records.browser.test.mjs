import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { openLab, skip, SURFACES } from './browser-lab.mjs';

// `specified` is the current browser without document.modelContext, which the specification removed.
const BROWSERS = {
  specified: { args: SURFACES.current, surfaces: ['toolManager'] },
  current: { args: SURFACES.current, surfaces: ['toolManager', 'modelContext'] },
  older: { args: SURFACES.older, surfaces: ['modelContext'] },
};

for (const [name, { args, surfaces }] of Object.entries(BROWSERS)) {
  describe(`AgentInteractionTiming tool records, ${name} surface`, { skip }, () => {
    let lab;
    before(async () => { lab = await openLab(args); });
    after(() => lab?.close());

    /** Runs `task(surface)` in a page with `start()`, `records()` and `named()` added to `lab`. */
    const run = (surface, task) => lab.run('/plain', async ([name, surface, task]) => {
      if (name === 'specified') Object.defineProperty(document, 'modelContext', { value: undefined });
      const { AgentInteractionTiming } = await import('/src/index.mjs');
      const timing = new AgentInteractionTiming();
      const flat = r => ({
        name: r.name, tool: r.attributes['browser.agent.tool.name'], status: r.attributes['browser.agent.tool.status'],
        caller: r.attributes['browser.agent.tool.caller'], ms: r.attributes['browser.web_vital.value'],
      });
      Object.assign(lab, { timing, start: () => timing.start(),
        calls: () => timing.records.map(flat).filter(r => r.status),
        frames: () => timing.records.map(flat).filter(r => r.name === 'browser.agent.tool_frame').map(r => r.tool),
        // A script only shows up in a long animation frame entry if the frame draws something.
        draw: () => { document.querySelector('#text').textContent += '.'; } });
      return (0, eval)(`(${task})`)(surface);
    }, [name, surface, String(task)]);

    for (const surface of surfaces) {
      test(`${surface}: one record per call, with the name, status, caller and real duration`, async () => {
        const calls = await run(surface, async surface => {
          const { register, call, outcome, until, wait } = lab;
          lab.start();
          await register(surface, { name: 'ok', execute: () => wait(40) });
          await register(surface, { name: 'fails', async execute() { throw new Error('no'); } });
          await register(surface, { name: 'slow', execute: () => wait(150) });
          await call(surface, 'ok');
          await outcome(call(surface, 'fails'));
          await outcome(call(surface, 'slow', { signal: AbortSignal.timeout(80) }));
          await until(() => lab.calls().length === 3);
          await wait(150);
          return lab.calls();
        });
        assert.deepEqual(calls.map(({ ms, ...call }) => call), [
          { name: 'browser.agent.tool_call', tool: 'ok', status: 'success', caller: 'unknown' },
          { name: 'browser.agent.tool_call', tool: 'fails', status: 'error', caller: 'unknown' },
          { name: 'browser.agent.tool_cancel', tool: 'slow', status: 'cancelled', caller: 'unknown' },
        ]);
        assert.ok(calls[0].ms >= 39 && calls[0].ms < 80, `${calls[0].ms}`);
        assert.ok(calls[2].ms > 40 && calls[2].ms < 120, `${calls[2].ms}`);
      });

      test(`${surface}: long frames name their own tool, whichever entry comes first`, async () => {
        const result = await run(surface, async surface => {
          const { register, call, until, observe, burn, draw } = lab;
          const rawFrames = observe({ type: 'long-animation-frame' });
          lab.start();
          let finish;
          const work = () => { burn(80); draw(); };
          // "pending" is still running when its frame is reported. "quick" ends before its frame does.
          await register(surface, { name: 'pending', async execute() { work(); await new Promise(resolve => (finish = resolve)); } });
          await register(surface, { name: 'quick', async execute() { work(); } });
          try {
            const pending = call(surface, 'pending');
            // Keep callbacks on separate paints. Timing can hold the first
            // frame until the pending call ends, so observe it directly.
            await until(() => finish && rawFrames.some(frame =>
              frame.scripts.some(script => script.invoker === 'ToolExecuteCallback')));
            await call(surface, 'quick');
            await until(() => lab.frames().includes('quick'));
            await call(surface, 'quick');
            await until(() => lab.frames().filter(tool => tool === 'quick').length === 2);
            const beforeEnd = lab.frames();
            finish();
            await pending;
            await until(() => lab.frames().length === 3 && lab.calls().length === 3);
            return { beforeEnd, afterEnd: lab.frames(), calls: lab.calls().map(c => c.tool) };
          } catch (error) {
            const details = { rawFrames, frames: lab.frames(), calls: lab.calls() };
            throw new Error(`${error.message}\n${JSON.stringify(details)}`, { cause: error });
          } finally {
            rawFrames.observer.disconnect();
          }
        });
        assert.deepEqual(result.afterEnd.toSorted(), ['pending', 'quick', 'quick']);
        assert.ok(!result.beforeEnd.includes('unknown'));
        assert.deepEqual(result.calls, ['quick', 'quick', 'pending']);
      });
    }

    test('stop() undoes start(), and records what was still queued', async () => {
      const result = await run(surfaces[0], async surface => {
        const { register, call, until, wait, burn, draw } = lab;
        const surfaceTypes = () => [PerformanceObserver, PerformanceObserver.prototype.observe,
          window.ToolManager?.prototype.registerTool, ModelContext.prototype.registerTool, window.PerformanceToolCallTiming];
        const before = surfaceTypes();
        lab.start();
        const changed = surfaceTypes().some((value, i) => value !== before[i]);
        await register(surface, { name: 'ok', execute() {} });
        await register(surface, { name: 'never', execute() { burn(80); draw(); return new Promise(() => {}); } });
        await call(surface, 'ok');
        call(surface, 'never');
        await wait(250);
        lab.timing.stop();
        const count = lab.timing.records.length;
        const restored = surfaceTypes().every((value, i) => value === before[i]);
        await call(surface, 'ok');
        await wait(50);
        const quiet = lab.timing.records.length === count;
        lab.start();
        await call(surface, 'ok');
        await until(() => lab.calls().length === 2);
        lab.timing.stop();
        return { changed, restored, quiet, calls: lab.calls().map(c => c.tool), frames: lab.frames().length };
      });
      assert.deepEqual(result, { changed: true, restored: true, quiet: true, calls: ['ok', 'ok'], frames: 1 });
    });

    test('start() after stop() does not record buffered calls again', async () => {
      const calls = await run(surfaces[0], async surface => {
        const { installToolCallTiming } = await import('/src/tool-call.mjs');
        installToolCallTiming();
        lab.start();
        await lab.register(surface, { name: 'ok', execute() {} });
        await lab.call(surface, 'ok');
        lab.timing.stop();
        lab.start();
        await lab.wait(50);
        return lab.calls().length;
      });
      assert.equal(calls, 1);
    });

    test('a frame whose call never ends is recorded as unknown when the page is hidden', async () => {
      const frames = await run(surfaces[0], async surface => {
        const { register, call, wait, burn, draw } = lab;
        lab.start();
        // No events either, so nothing says which tool this was.
        lab.timing._activations.push = () => {};
        await register(surface, { name: 'never', execute() { burn(80); draw(); return new Promise(() => {}); } });
        call(surface, 'never');
        await wait(250);
        const visible = lab.frames();
        Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        return [visible, lab.frames()];
      });
      assert.deepEqual(frames, [[], ['unknown']]);
    });

    if (name === 'specified') return;

    test('tools registered before start() still get cancel records and frame names from the older events', async () => {
      const result = await run('modelContext', async surface => {
        const { register, call, outcome, until, wait, burn, draw } = lab;
        await register(surface, { name: 'early', execute() { burn(80); draw(); return new Promise(() => {}); } });
        lab.start();
        await outcome(call(surface, 'early', { signal: AbortSignal.timeout(200) }));
        await until(() => lab.calls().length && lab.frames().length);
        await wait(50);
        return { calls: lab.calls(), frames: lab.frames() };
      });
      assert.deepEqual(result.frames, ['early']);
      assert.equal(result.calls.length, 1);
      const { ms, ...call } = result.calls[0];
      assert.deepEqual(call, { name: 'browser.agent.tool_cancel', tool: 'early', status: 'cancelled', caller: 'unknown' });
      assert.ok(ms > 50 && ms < 200, `${ms}`);
    });

    test('a cancelled declarative tool gets a cancel record', async () => {
      const calls = await run('modelContext', async surface => {
        lab.start();
        document.body.insertAdjacentHTML('beforeend',
          '<form toolname="form_tool" tooldescription="d"><input name="code" toolparamdescription="c"><button>Go</button></form>');
        await lab.wait(50);
        const pending = lab.outcome(lab.call(surface, 'form_tool', { signal: AbortSignal.timeout(80) }));
        const outcome = await pending;
        await lab.until(() => lab.calls().length);
        await lab.wait(50);
        return { outcome, calls: lab.calls() };
      });
      assert.equal(calls.outcome.error, 'TimeoutError');
      assert.equal(calls.calls.length, 1);
      assert.equal(calls.calls[0].name, 'browser.agent.tool_cancel');
      assert.equal(calls.calls[0].tool, 'form_tool');
      assert.ok(calls.calls[0].ms > 30, `${calls.calls[0].ms}`);
    });
  });
}
