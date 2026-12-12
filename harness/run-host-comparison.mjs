import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { reconcileHandoff } from './host-handoff.mjs';

const schemaVersion = 1;
const timeoutMs = 10_000;
const processingMs = 40;
const chromeBinary = process.env.CHROME_BIN ?? (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : undefined);
const chromeDriver = process.env.CHROMEDRIVER_BIN ?? 'chromedriver';
const chromeArgs = [
  '--headless=new', '--window-size=900,700', '--no-first-run', '--disable-background-networking',
  '--disable-breakpad', '--disable-crash-reporter',
];
const entryTypes = ['event', 'long-animation-frame', 'tool-call', 'agent-interaction', 'agent-outcome'];
const fixture = `<!doctype html>
<meta charset="utf-8">
<title>Read-only inventory lookup</title>
<link rel="icon" href="data:,">
<button type="button" id="open-stock">Show inventory</button>
<p id="stock" hidden>17 units available</p>
<script>
  const page = window.pageEvidence = {
    url: location.href,
    timeOrigin: performance.timeOrigin,
    supportedEntryTypes: PerformanceObserver.supportedEntryTypes,
    clicks: [],
    entries: {},
  };
  for (const type of ${JSON.stringify(entryTypes)}) {
    if (!page.supportedEntryTypes.includes(type)) continue;
    page.entries[type] = [];
    const options = { type, buffered: true };
    if (type === 'event') options.durationThreshold = 16;
    new PerformanceObserver(list => {
      page.entries[type].push(...list.getEntries().map(entry => entry.toJSON()));
    }).observe(options);
  }
  document.getElementById('open-stock').addEventListener('click', event => {
    const listenerStartMs = performance.now();
    document.getElementById('stock').hidden = false;
    // Keep the click above Event Timing's observation threshold on this fixture.
    while (performance.now() - listenerStartMs < 55) {}
    page.clicks.push({
      target: event.target.id,
      isTrusted: event.isTrusted,
      eventTimestampMs: event.timeStamp,
      listenerStartMs,
      listenerEndMs: performance.now(),
    });
  });
</script>`;

const ms = value => Math.round(value * 1000) / 1000;
const getJson = async (url, options) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.value?.message ?? `${response.status} ${url}`);
  return body;
};

async function waitFor(read, check) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    check?.();
    const result = await read();
    if (result) return result;
    await delay(30);
  }
  throw new Error('Browser startup or navigation timed out');
}

function startProcess(binary, args, directory) {
  const child = spawn(binary, args, {
    env: { ...process.env, TMPDIR: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let failure;
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  child.on('error', error => { failure = error; });
  const exited = new Promise(resolve => child.once('close', resolve));
  return {
    read: () => output,
    check: () => {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`${binary} exited during startup: ${output.slice(-1500)}`);
      }
    },
    close: async () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await Promise.race([exited, delay(1500, undefined, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await exited;
    },
  };
}

async function connect(url) {
  const socket = new WebSocket(url);
  const events = [];
  const calls = [];
  const pending = new Map();
  const timeOrigin = performance.timeOrigin;
  let nextId = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const receivedAtMs = ms(performance.now());
    if (message.id === undefined) {
      if (message.method) events.push({ receivedAtMs, method: message.method, data: message.params });
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    if (message.error) {
      const error = typeof message.error === 'string'
        ? { code: message.error, message: message.message }
        : { code: message.error.code, message: message.error.message };
      request.finish(receivedAtMs, error);
    } else {
      request.finish(receivedAtMs, null, message.result);
    }
  });

  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      request.finish(ms(performance.now()), { message: 'Protocol socket closed' });
    }
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Protocol socket open timed out')), timeoutMs);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Protocol socket could not open'));
      }, { once: true });
    });
  } catch (error) {
    socket.close();
    throw error;
  }

  function send(method, params = {}) {
    const id = ++nextId;
    const call = { id, method, params, sentAtMs: ms(performance.now()) };
    calls.push(call);
    return new Promise((resolve, reject) => {
      const finish = (receivedAtMs, error, result) => {
        clearTimeout(timer);
        pending.delete(id);
        call.receivedAtMs = receivedAtMs;
        if (error) {
          call.error = error;
          reject(new Error(`${method}: ${error.message}`));
        } else {
          resolve({ id, result });
        }
      };
      const timer = setTimeout(
        () => finish(ms(performance.now()), { message: 'Protocol reply timed out' }), timeoutMs,
      );
      pending.set(id, { finish });
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        finish(ms(performance.now()), { message: error.message });
      }
    });
  }
  return { send, calls, events, timeOrigin, close: () => socket.close() };
}

async function withDriver(protocol, task) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-host-comparison-'));
  const args = [...chromeArgs, `--user-data-dir=${join(directory, 'profile')}`];
  let server;
  let endpoint;
  let sessionId;
  let wire;
  try {
    if (protocol === 'cdp') {
      server = startProcess(chromeBinary ?? 'google-chrome', [
        ...args, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', 'about:blank',
      ], directory);
      const port = await waitFor(async () => {
        try {
          return (await readFile(join(directory, 'profile/DevToolsActivePort'), 'utf8')).split('\n')[0];
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          return null;
        }
      }, server.check);
      endpoint = `http://127.0.0.1:${port}`;
      const version = await getJson(`${endpoint}/json/version`);
      const targets = await getJson(`${endpoint}/json/list`);
      const page = targets.find(target => target.type === 'page' && target.url === 'about:blank');
      assert.ok(page, 'CDP initial page must exist');
      wire = await connect(page.webSocketDebuggerUrl);
      await wire.send('Page.enable');
      await wire.send('Network.enable');
      return await task(wire, page.id, {
        browser: version.Browser,
        protocolVersion: version['Protocol-Version'],
        transport: 'direct Chrome DevTools Protocol WebSocket',
      });
    }

    server = startProcess(chromeDriver, ['--port=0'], directory);
    const port = await waitFor(
      () => server.read().match(/started successfully on port (\d+)/i)?.[1], server.check,
    );
    endpoint = `http://127.0.0.1:${port}`;
    const { value } = await getJson(`${endpoint}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: {
        browserName: 'chrome', webSocketUrl: true,
        'goog:chromeOptions': { args, ...(chromeBinary ? { binary: chromeBinary } : {}) },
      } } }),
    });
    sessionId = value.sessionId;
    const caps = value.capabilities;
    assert.ok(caps.webSocketUrl, 'ChromeDriver must provide a BiDi WebSocket URL');
    wire = await connect(caps.webSocketUrl);
    const { result: status } = await wire.send('session.status');
    const { result: tree } = await wire.send('browsingContext.getTree', { maxDepth: 0 });
    const context = tree.contexts.find(item => item.url === 'about:blank');
    assert.ok(context, 'BiDi initial browsing context must exist');
    await wire.send('session.subscribe', {
      contexts: [context.context],
      events: [
        'browsingContext.navigationStarted', 'browsingContext.domContentLoaded', 'browsingContext.load',
        'network.beforeRequestSent', 'network.responseCompleted',
      ],
    });
    return await task(wire, context.context, {
      browser: `Chrome/${caps.browserVersion}`,
      chromeDriver: caps.chrome.chromedriverVersion,
      transport: 'ChromeDriver WebDriver BiDi WebSocket',
      webSocketUrlNegotiated: Boolean(caps.webSocketUrl),
      sessionStatus: status,
    });
  } finally {
    try {
      if (sessionId) {
        await getJson(`${endpoint}/session/${sessionId}`, { method: 'DELETE' });
      } else if (wire) {
        // Chrome can close the socket before replying to Browser.close.
        await wire.send('Browser.close').catch(() => {});
      }
    } finally {
      wire?.close();
      await server?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
}

async function replay(protocol, wire, context, origin, trial) {
  const url = `${origin}/inventory?trial=${trial}`;
  const eventStart = wire.events.length;
  const callStart = wire.calls.length;
  const isCdp = protocol === 'cdp';
  const navigationMethod = isCdp ? 'Page.navigate' : 'browsingContext.navigate';
  const navigation = await wire.send(navigationMethod, isCdp ? { url } : { url, context, wait: 'complete' });
  const navigationId = isCdp ? navigation.result.loaderId : navigation.result.navigation;
  assert.ok(navigationId, 'The full document navigation must have a driver identifier');
  const loadMethod = isCdp ? 'Page.loadEventFired' : 'browsingContext.load';
  await waitFor(() => wire.events.slice(eventStart).find(event =>
    event.method === loadMethod && (isCdp || event.data.navigation === navigationId),
  ));

  const evaluationMethod = isCdp ? 'Runtime.evaluate' : 'script.evaluate';
  async function evaluate(expression) {
    const response = await wire.send(evaluationMethod, isCdp
      ? { expression, awaitPromise: true, returnByValue: true }
      : { expression, target: { context }, awaitPromise: true });
    const reply = response.result;
    if (reply.exceptionDetails || reply.type === 'exception') {
      throw new Error(`${evaluationMethod} failed during script execution`);
    }
    return { id: response.id, value: reply.result.value };
  }

  const { value: button } = await evaluate(`JSON.stringify((() => {
    const bounds = document.getElementById('open-stock').getBoundingClientRect();
    return {
      x: Math.floor(bounds.left + bounds.width / 2),
      y: Math.floor(bounds.top + bounds.height / 2),
      stockHidden: document.getElementById('stock').hidden,
    };
  })())`);
  const { x, y, stockHidden } = JSON.parse(button);
  assert.equal(stockHidden, true);

  const interactionId = randomUUID();
  const records = [];
  const commandLinks = [];
  const start = performance.now();
  function record(type, action) {
    records.push({
      interactionId, context, seq: records.length, type,
      elapsedMs: type === 'start' ? 0 : ms(performance.now() - start),
      ...(action ? { action } : {}),
    });
  }

  record('start');
  record('browser-action', 'open-stock');
  const input = [];
  if (isCdp) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      input.push(await wire.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }));
    }
  } else {
    input.push(await wire.send('input.performActions', {
      context,
      actions: [{
        type: 'pointer', id: 'inventory-pointer', parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', origin: 'viewport', x, y },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    }));
  }
  commandLinks.push({ seq: 1, commandIds: input.map(reply => reply.id) });

  record('processing');
  await delay(processingMs);
  record('browser-action', 'read-stock');
  const read = await evaluate("document.getElementById('stock').checkVisibility() ? document.getElementById('stock').innerText : null");
  record('end');
  commandLinks.push({ seq: 3, commandIds: [read.id] });
  assert.equal(read.value, '17 units available');

  const { value: pageJson } = await evaluate(`new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      resolve(JSON.stringify(window.pageEvidence));
    }));
  })`);
  const page = JSON.parse(pageJson);
  assert.equal(page.url, url);
  assert.equal(page.clicks.length, 1);
  assert.equal(page.clicks[0].target, 'open-stock');
  assert.equal(page.clicks[0].isTrusted, true);

  const protocolEvents = wire.events.slice(eventStart);
  const lifecycle = protocolEvents.filter(event =>
    event.method.startsWith(isCdp ? 'Page.' : 'browsingContext.'),
  );
  const responseMethod = isCdp ? 'Network.responseReceived' : 'network.responseCompleted';
  const network = protocolEvents.filter(event => event.method === responseMethod &&
    event.data.response.url === url && (isCdp
      ? event.data.loaderId === navigationId && event.data.frameId === navigation.result.frameId
      : event.data.navigation === navigationId && event.data.context === context));
  assert.ok(network.some(event => event.data.response.status === 200));

  const replayCases = {
    normal: records,
    missingStart: records.slice(1),
    missingPhase: records.filter(event => event.type !== 'processing'),
    missingEnd: records.slice(0, -1),
    duplicatePhaseAndEnd: [...records, { ...records[2] }, { ...records.at(-1) }],
  };
  const deliveries = Object.fromEntries(Object.entries(replayCases).map(([name, events]) => [
    name, { receivedSequences: events.map(event => event.seq), ...reconcileHandoff(events) },
  ]));
  assert.equal(deliveries.normal.status, 'complete');
  for (const name of ['missingStart', 'missingPhase', 'missingEnd']) {
    assert.equal(deliveries[name].status, 'incomplete');
    assert.equal(deliveries[name].durationMs, null);
  }
  assert.equal(deliveries.duplicatePhaseAndEnd.duplicates, 2);
  assert.equal(deliveries.duplicatePhaseAndEnd.durationMs, deliveries.normal.durationMs);

  return {
    trial,
    page: {
      clock: 'document performance.now() relative to timeOrigin',
      ...page,
    },
    driver: {
      clock: 'Node client send/receive performance.now() relative to timeOrigin',
      timeOrigin: wire.timeOrigin,
      context,
      navigation: { id: navigation.id, result: navigation.result },
      lifecycle,
      network,
      commands: wire.calls.slice(callStart),
      input,
      read: { id: read.id, value: read.value },
    },
    host: {
      clock: 'elapsed milliseconds since the Node host declared the start',
      simulatedProcessingDelayMs: processingMs,
      records, commandLinks, deliveries,
    },
    capabilities: {
      contextIdentity: Boolean(context),
      navigationLifecycle: lifecycle.some(event => event.method === loadMethod),
      documentNetworkResponse: true,
      navigationNetworkJoin: isCdp ? 'frameId + loaderId' : 'context + navigation',
      trustedInput: page.clicks[0].isTrusted,
      scriptReadResult: true,
      performanceEntries: Object.fromEntries(entryTypes.map(type => [
        type, { supported: page.supportedEntryTypes.includes(type), count: page.entries[type]?.length ?? 0 },
      ])),
      turnBoundariesAndProcessing: 'host-only in this run',
    },
  };
}

const { values } = parseArgs({ options: {
  protocol: { type: 'string', default: 'both' },
  trials: { type: 'string', default: '1' },
  out: { type: 'string' },
} });
const { protocol, trials: rawTrials, out } = values;
const trials = Number(rawTrials);
if (!['cdp', 'bidi', 'both'].includes(protocol) || !Number.isSafeInteger(trials) || trials < 1) {
  throw new Error('Use --protocol=cdp|bidi|both and a positive integer --trials');
}

const report = {
  schemaVersion,
  capturedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  chromeArgs,
  task: ['Open the read-only inventory panel', 'Read the visible inventory quantity'],
  runs: {},
};
const server = createServer((request, response) => {
  if (request.url?.split('?')[0] !== '/inventory') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixture);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const mode of protocol === 'both' ? ['cdp', 'bidi'] : [protocol]) {
    const lane = report.runs[mode] = { trials: [] };
    try {
      await withDriver(mode, async (wire, context, versions) => {
        lane.versions = versions;
        lane.setupCommands = [...wire.calls];
        for (let trial = 1; trial <= trials; trial++) {
          lane.trials.push(await replay(mode, wire, context, origin, trial));
        }
      });
    } catch (error) {
      lane.error = error.message;
      process.exitCode = 1;
    }
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

const json = JSON.stringify(report, null, 2) + '\n';
if (out) {
  const path = resolve(out);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, json);
} else {
  process.stdout.write(json);
}
