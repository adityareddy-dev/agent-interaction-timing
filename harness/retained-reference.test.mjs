import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cdpConsumer, waitUntil, withLab } from './lab-browser.mjs';

test('a retained CDP reference cannot silently invoke the removed callback', async () => {
  await withLab('<title>Callback identity</title>', {}, async (browser, origin) => {
    const page = await browser.newPage();
    try {
      const host = await cdpConsumer(page);
      assert.equal(host.unavailable, null);
      await page.goto(origin + '/page');

      async function add(version) {
        const cursor = host.events.length;
        await page.evaluate(version => {
          const controller = new AbortController();
          window.seen ??= [];
          window.dispose = () => controller.abort();
          return document.modelContext.registerTool({
            name: 'readSample', description: 'Read the current sample',
            execute() {
              window.seen.push(version);
              return { version };
            },
          }, { signal: controller.signal });
        }, version);
        const event = await waitUntil(() => host.events.slice(cursor).find(e => e.event === 'toolsAdded'), 2000);
        const [tool] = event.data.tools;
        const key = tool.toolId ? { toolId: tool.toolId } : { toolName: tool.name };
        return { frameId: tool.frameId, ...key, input: {} };
      }

      const history = () => page.evaluate(() => window.seen);
      const invoke = ref => host.cdp.send('WebMCP.invokeTool', ref);
      const read = async (ref, version) => {
        const { invocationId } = await invoke(ref);
        const event = await waitUntil(() => host.responded(invocationId), 2000);
        assert.equal(event?.data.status, 'Completed');
        assert.deepEqual(event.data.output, { version });
      };

      const retained = await add('A');
      const byName = { frameId: retained.frameId, toolName: 'readSample', input: {} };
      await read(retained, 'A');
      await page.evaluate(() => window.dispose());
      assert.ok(await waitUntil(() => host.names().length === 0, 2000));
      await assert.rejects(invoke(retained), /Tool not found/);
      if (retained.toolId) await assert.rejects(invoke(byName), /Tool not found/);
      assert.deepEqual(await history(), ['A']);

      const current = await add('B');
      assert.equal(current.frameId, retained.frameId);
      if (retained.toolId) {
        assert.ok(current.toolId);
        assert.notEqual(current.toolId, retained.toolId);
        await assert.rejects(invoke(retained), /Tool not found/);
      } else {
        assert.deepEqual(current, retained);
      }
      await read(byName, 'B');
      await read(current, 'B');
      assert.deepEqual(await history(), ['A', 'B', 'B']);
    } finally {
      await page.close();
    }
  });
});
