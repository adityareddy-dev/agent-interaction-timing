import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { cdpConsumer, configFromArgs, waitUntil, withLab } from './lab-browser.mjs';
import { catalog, html, steps } from './catalog-fixture.mjs';

const timeoutMs = 3000;
const name = 'product_price';

function priceReachedPage(attempt, step) {
  return attempt.response?.data.status === 'Completed'
    && isDeepStrictEqual(attempt.cdpEvents.map(event => event.event), ['toolInvoked', 'toolResponded'])
    && attempt.cdpEvents.every(event => event.data.invocationId === attempt.command.reply.invocationId)
    && isDeepStrictEqual(attempt.response.data.output, { id: step.input.id, value: step.value })
    && isDeepStrictEqual(attempt.pageCallbacks, [{ name, id: step.input.id }]);
}

function rejected(attempt) {
  return attempt.command.error?.message.endsWith('Tool not found') === true
    && attempt.cdpEvents.length === 0 && attempt.pageCallbacks.length === 0;
}

const report = await withLab(html, configFromArgs(), async (browser, origin) => {
  const page = await browser.newPage();
  const consumer = await cdpConsumer(page);
  if (consumer.unavailable) throw new Error(consumer.unavailable);
  const { cdp, events, names, at, responded } = consumer;
  const version = await cdp.send('Browser.getVersion');
  await page.goto(origin + '/page');
  const snapshot = () => page.evaluate(() => window.catalogFixture.snapshot());
  const transitions = [];
  const attempts = [];

  async function transition(group) {
    const eventStart = events.length;
    const changed = await page.evaluate(group => window.catalogFixture.transition('dynamic', group), group);
    const expected = catalog.filter(tool => tool.group === group).map(tool => tool.definition.name).sort();
    if (!await waitUntil(() => isDeepStrictEqual(names(), expected), timeoutMs)) {
      throw new Error(`Expected ${expected.join(', ')} in ${group}, saw ${names().join(', ')}`);
    }
    const state = { group, changed, cdpNames: names(), page: await snapshot() };
    transitions.push(state);
    return events.slice(eventStart)
      .filter(event => event.event === 'toolsAdded')
      .flatMap(event => event.data.tools)
      .find(tool => tool.name === name);
  }

  async function invoke(label, tool, input) {
    const before = await snapshot();
    const eventStart = events.length;
    const params = {
      frameId: tool.frameId,
      ...(tool.toolId === undefined ? { toolName: tool.name } : { toolId: tool.toolId }),
      input,
    };
    const sentAtMs = at();
    let command;
    try {
      const reply = await cdp.send('WebMCP.invokeTool', params);
      command = { reply, atMs: at() };
    } catch (error) {
      command = { error: { name: error.name, message: error.message }, atMs: at() };
    }
    const invocationId = command.reply?.invocationId;
    const response = invocationId === undefined ? null : await waitUntil(() => responded(invocationId), timeoutMs);
    const after = await snapshot();
    const attempt = {
      label, params, sentAtMs, command, response,
      cdpEvents: events.slice(eventStart),
      pageCallbacks: after.callbacks.slice(before.callbacks.length),
    };
    attempts.push(attempt);
    return attempt;
  }

  const retained = await transition('browse');
  if (!retained) throw new Error('No initial product_price in WebMCP.toolsAdded');
  const [initial, , , returned] = steps;
  const initialCall = await invoke('initial-browse', retained, initial.input);
  await transition('cart');
  const byName = { name: retained.name, frameId: retained.frameId };
  const hasId = retained.toolId !== undefined;
  const missingName = await invoke('retained-name-at-cart', byName, initial.input);
  const missingId = hasId && await invoke('retained-id-at-cart', retained, initial.input);
  await transition('account');
  const fresh = await transition('browse');
  if (!fresh) throw new Error('No returned product_price in WebMCP.toolsAdded');
  const reusedName = await invoke('retained-name-back-at-browse', byName, returned.input);
  const oldId = hasId && await invoke('retained-id-back-at-browse', retained, returned.input);
  const freshCall = await invoke('fresh-back-at-browse', fresh, returned.input);
  const finalPage = await snapshot();

  return {
    version,
    fixtureSha256: createHash('sha256').update(readFileSync(new URL('./catalog-fixture.mjs', import.meta.url))).digest('hex'),
    timeoutMs,
    retained,
    fresh,
    transitions,
    attempts,
    events,
    finalPage,
    checks: {
      initialPriceReachedPage: priceReachedPage(initialCall, initial),
      nameMissingAtCart: rejected(missingName),
      nameReusedAtBrowse: priceReachedPage(reusedName, returned),
      ...(hasId ? {
        idMissingAtCart: rejected(missingId),
        idRetiredAtBrowse: rejected(oldId),
        nameResolvedToNewId: Boolean(fresh.toolId) && fresh.toolId !== retained.toolId
          && reusedName.cdpEvents[0]?.data.toolId === fresh.toolId,
      } : {}),
      freshPriceReachedPage: priceReachedPage(freshCall, returned),
      pageCatalogsMatch: transitions.every(({ cdpNames, page }) =>
        isDeepStrictEqual(cdpNames, [...page.registered].sort())),
      sameDocument: transitions.every(({ page }) => page.timeOrigin === finalPage.timeOrigin)
        && retained.frameId === fresh.frameId,
      allPageCallbacksAccountedFor: isDeepStrictEqual(
        attempts.flatMap(attempt => attempt.pageCallbacks), finalPage.callbacks),
    },
  };
});
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (Object.values(report.checks).includes(false)) process.exitCode = 1;
