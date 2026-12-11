import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { cdpConsumer, configFromArgs, isMain, round, waitUntil, withLab } from './lab-browser.mjs';

const item = 'fixture-item';
const observationMs = 200;
const callbackWorkMs = 60;
const tool = 'local_confirmation';

const formPage = `
<title>Declarative WebMCP confirmation timing</title>
<main></main>
<script>
  const mode = new URLSearchParams(location.search).get('mode');
  const form = document.createElement('form');
  form.setAttribute('toolname', '${tool}');
  form.setAttribute('tooldescription', 'Confirm a local test item');
  if (mode === 'autosubmit' || mode === 'unfinished') form.setAttribute('toolautosubmit', '');
  form.innerHTML = '<label>Item <input name="item" required></label><button type="submit">Confirm item</button>';
  const input = form.elements.namedItem('item');
  const events = [];
  let filled = false;
  const mark = (event, details = {}) => events.push({ event, pageAtMs: performance.now(), ...details });
  function checkFill() {
    if (filled || !input.value) return;
    filled = true;
    mark('filled-observed', { value: input.value });
  }
  const monitor = setInterval(checkFill, 5);
  window.addEventListener('pagehide', () => clearInterval(monitor));

  for (const type of ['toolactivated', 'toolcancel']) {
    window.addEventListener(type, event => mark(type, { toolName: event.toolName ?? null }));
    document.modelContext?.addEventListener(type, event => mark('modelContext-' + type, { toolName: event.toolName ?? null }));
  }
  form.addEventListener('submit', event => {
    checkFill();
    event.preventDefault();
    mark('submit', {
      agentInvoked: event.agentInvoked ?? null, trusted: event.isTrusted,
      respondWith: typeof event.respondWith === 'function',
    });
    if (typeof event.respondWith !== 'function') return;
    mark('callback-started');
    const output = mode === 'unfinished'
      ? new Promise(() => {})
      : new Promise(resolve => setTimeout(() => {
          mark('callback-fulfilled');
          resolve({ confirmed: input.value });
        }, ${callbackWorkMs}));
    event.respondWith(output);
  });
  document.querySelector('main').append(form);
  window.fixture = {
    events,
    read: () => ({ value: input.value, events }),
  };
</script>
`;

function delta(start, end) {
  return start === undefined || end === undefined ? null : round(end - start);
}

async function runCase(browser, origin, mode) {
  const page = await browser.newPage();
  try {
    const consumer = await cdpConsumer(page);
    if (consumer.unavailable) return { mode, result: 'CDP unavailable', error: consumer.unavailable };
    await page.goto(origin + '/page?mode=' + mode);
    if (!await waitUntil(() => consumer.names().includes(tool), 2000)) {
      return { mode, result: 'declarative tool unavailable', visible: consumer.names() };
    }
    const call = await consumer.invoke(tool, { item });
    try {
      await page.waitForFunction(() => window.fixture.events.some(row => row.event === 'filled-observed'), null, { timeout: 3000 });
    } catch (error) {
      const details = { mode, call, page: await page.evaluate(() => window.fixture.read()), cdp: consumer.events };
      throw new Error('The form did not fill: ' + JSON.stringify(details), { cause: error });
    }

    let checkpoint = null;
    let action = null;
    if (mode !== 'autosubmit') {
      const sampleStart = consumer.at();
      await setTimeout(observationMs);
      checkpoint = {
        hostAtMs: consumer.at(),
        observedAfterFillMs: round(consumer.at() - sampleStart),
        invokedAtCheckpoint: consumer.events.some(row => row.event === 'toolInvoked' &&
          row.data.invocationId === call.invocationId),
        terminalAtCheckpoint: consumer.responded(call.invocationId) ?? null,
        page: await page.evaluate(() => window.fixture.read()),
      };
      assert.equal(checkpoint.invokedAtCheckpoint, true);
      assert.equal(checkpoint.terminalAtCheckpoint, null);
      if (mode === 'manual') {
        action = { type: 'driver-confirmation-click', hostAtMs: consumer.at() };
        await page.getByRole('button', { name: 'Confirm item' }).click();
      } else {
        action = { type: mode === 'unfinished' ? 'CDP cancellation after observation' : 'CDP cancellation', hostAtMs: consumer.at() };
        await consumer.cdp.send('WebMCP.cancelInvocation', { invocationId: call.invocationId });
      }
    }

    const terminal = await waitUntil(() => consumer.responded(call.invocationId), 3000);
    const finalPage = await page.evaluate(() => window.fixture.read());
    const pageAt = event => finalPage.events.find(row => row.event === event)?.pageAtMs;
    const durations = {
      pageFillToSubmitMs: delta(pageAt('filled-observed'), pageAt('submit')),
      pageSubmitToCallbackFulfilledMs: delta(pageAt('submit'), pageAt('callback-fulfilled')),
      hostDispatchToTerminalMs: delta(call.sentAtMs, terminal?.atMs),
    };
    const shouldComplete = mode === 'manual' || mode === 'autosubmit';
    if (shouldComplete) {
      assert.equal(terminal?.data.status, 'Completed');
      assert.deepEqual(terminal?.data.output, { confirmed: item });
      assert.ok(durations.pageSubmitToCallbackFulfilledMs >= callbackWorkMs - 10);
    } else {
      assert.equal(terminal?.data.status, 'Canceled');
    }

    if (mode === 'manual' || mode === 'cancel') {
      assert.ok(!checkpoint.page.events.some(row => row.event === 'submit'));
    }
    if (mode === 'unfinished') {
      assert.ok(checkpoint.page.events.some(row => row.event === 'callback-started'));
      assert.ok(!finalPage.events.some(row => row.event === 'callback-fulfilled'));
    }
    return { mode, result: 'verified', call, checkpoint, action, terminal, durations, finalPage, cdpEvents: consumer.events };
  } finally {
    await page.close();
  }
}

export async function runConfirmation(config = {}) {
  return withLab(formPage, config, async (browser, origin) => {
    const cases = [];
    for (const mode of ['manual', 'autosubmit', 'cancel', 'unfinished']) {
      cases.push(await runCase(browser, origin, mode));
    }
    return { observationMs, callbackWorkMs, cases };
  });
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(await runConfirmation(configFromArgs()), null, 2));
}
