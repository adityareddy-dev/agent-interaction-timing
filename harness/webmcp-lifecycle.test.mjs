import assert from 'node:assert/strict';
import test from 'node:test';
import { probePageTool, runDiscovery } from './run-tool-discovery.mjs';
import { runConfirmation } from './run-form-confirmation.mjs';

const config = { v2: process.env.WEBMCP_V2 === '1' };

test('each supported registration path exposes the same discovery stages to CDP', async () => {
  const report = await runDiscovery(config);
  const verified = report.routes.filter(row => row.result === 'verified');
  assert.ok(verified.length > 0);
  for (const row of verified) {
    assert.deepEqual(row.snapshots.map(snapshot => snapshot.external.length), [0, 2, 2, 5, 6]);
    assert.equal(row.deadline.fullBeforeRelease, null);
    assert.ok(row.deadline.elapsedMs >= 149);
    assert.deepEqual(row.probeResponse.data.output, { ok: true, tool: 'page_quote' });
    const calls = row.pageEvents.filter(e => e.event === 'callback' && e.name === 'page_quote');
    assert.equal(calls.length, row.pageProbe.method ? 2 : 1);
    if (row.pageProbe.method) {
      const update = row.pageEvents.find(e => e.event === 'registered' && e.layer === 'Update');
      assert.ok(calls[0].pageAtMs <= update.pageAtMs && update.pageAtMs <= calls[1].pageAtMs);
    }
  }
  const legacy = report.routes.find(row => row.route === 'document');
  const modern = report.routes.find(row => row.route === 'toolManager');
  if (legacy.support.documentRegister) assert.equal(legacy.result, 'verified');
  if (modern.support.toolManagerRegister) assert.equal(modern.result, 'verified');
  if (legacy.result === 'verified' && modern.result === 'verified') {
    assert.deepEqual(legacy.snapshots.map(row => row.external), modern.snapshots.map(row => row.external));
  }
});

test('confirmation delay differs from callback time, while two pending callers look alike', async () => {
  const report = await runConfirmation(config);
  const cases = Object.fromEntries(report.cases.map(row => [row.mode, row]));
  assert.deepEqual(report.cases.map(row => row.terminal?.data.status), ['Completed', 'Completed', 'Canceled', 'Canceled']);
  assert.ok(cases.manual.durations.pageFillToSubmitMs >= report.observationMs - 20);
  assert.ok(cases.autosubmit.durations.pageFillToSubmitMs >= 0);
  assert.ok(cases.autosubmit.durations.pageFillToSubmitMs <= 5);
  assert.ok(cases.autosubmit.durations.pageSubmitToCallbackFulfilledMs >= report.callbackWorkMs - 10);
  for (const candidate of [cases.manual, cases.cancel, cases.unfinished]) {
    assert.equal(candidate.checkpoint.invokedAtCheckpoint, true);
    assert.equal(candidate.checkpoint.terminalAtCheckpoint, null);
    assert.equal(candidate.checkpoint.page.value, 'fixture-item');
  }
  assert.ok(!cases.manual.checkpoint.page.events.some(row => row.event === 'submit'));
  assert.ok(cases.unfinished.checkpoint.page.events.some(row => row.event === 'callback-started'));
  assert.ok(!cases.cancel.finalPage.events.some(row => row.event === 'submit'));
  assert.equal(cases.unfinished.durations.pageSubmitToCallbackFulfilledMs, null);
});

test('page probe prefers Tool.execute and preserves the receiver and returned value', async () => {
  const output = { ok: true, tool: 'page_quote' };
  const tool = { name: 'page_quote', execute(input) {
    assert.equal(this, tool);
    assert.deepEqual(input, {});
    return output;
  } };
  const context = { getTools: async () => [{ name: 'other' }, tool], executeTool: () => assert.fail() };
  assert.deepEqual(await probePageTool(context), { method: 'Tool.execute', output });
  tool.execute = async () => { throw new Error('rejected'); };
  await assert.rejects(probePageTool(context), /rejected/);
});

test('page probe supports legacy execution and reports unavailable methods', async () => {
  const tool = { name: 'page_quote' };
  const context = { getTools: async () => [tool], executeTool(row, input) {
    assert.equal(this, context);
    assert.equal(row, tool);
    assert.deepEqual(input, {});
    return 'legacy';
  } };
  assert.deepEqual(await probePageTool(context), { method: 'ModelContext.executeTool', output: 'legacy' });
  assert.deepEqual(await probePageTool({}), { method: null });
  assert.deepEqual(await probePageTool({ getTools: context.getTools }), { method: null });
  await assert.rejects(probePageTool({ getTools: () => [] }), /missing/);
});
