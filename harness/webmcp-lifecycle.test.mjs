import assert from 'node:assert/strict';
import test from 'node:test';
import { runDiscovery } from './run-tool-discovery.mjs';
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
    assert.ok(row.pageEvents.some(event => event.event === 'callback' && event.name === 'page_quote'));
    assert.deepEqual(row.probeResponse.data.output, { ok: true, tool: 'page_quote' });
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
