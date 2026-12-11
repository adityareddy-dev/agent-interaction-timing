import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bundle, expected, search } from './run-flight-discovery.mjs';
import { round, waitUntil } from './lab-browser.mjs';

const [root, modulePath, runs = '5'] = process.argv.slice(2);
assert.ok(root && modulePath && Number.isSafeInteger(+runs) && +runs > 0,
  'node harness/run-flight-consumer.mjs BUILD_DIRECTORY PATH_TO_webmcpx/agent/mcp.js [runs]');
const { serve } = await import(pathToFileURL(resolve(modulePath)));
const browser = process.env.CHROME_BIN ||
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const version = execFileSync(browser, ['--version'], { encoding: 'utf8' }).trim();

async function run(build) {
  const server = createServer((req, res) => {
    const resource = build.files.get(req.url);
    if (!resource) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript'
      : req.url.endsWith('.css') ? 'text/css' : 'text/html' }).end(resource);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map();
  const notices = [];
  const lines = createInterface({ input: output });
  lines.on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'notifications/tools/list_changed') notices.push(performance.now());
    if (msg.id) pending.get(msg.id)?.(msg);
  });
  const done = serve({ browser }, { input, output });
  let serial = 0;
  const send = (method, params, id) => input.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
  async function request(method, params, allowToolError = false) {
    const id = ++serial;
    const message = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(Error(method + ' timed out')), 15000);
      pending.set(id, reply => {
        clearTimeout(deadline);
        pending.delete(id);
        resolve(reply);
      });
      send(method, params, id);
    });
    if (message.error || (!allowToolError && message.result.isError)) throw Error(JSON.stringify(message));
    return message.result;
  }
  const call = (name, args) => request('tools/call', { name, arguments: args });
  const list = async () => (await request('tools/list')).tools.map(t => t.name).filter(n => expected.includes(n)).sort();
  try {
    const { serverInfo } = await request('initialize', { protocolVersion: '2025-06-18',
      capabilities: {}, clientInfo: { name: 'flight-discovery', version: '1' } });
    assert.equal(serverInfo.version, '0.2.8');
    send('notifications/initialized', {});
    await call('open_page', { url: 'http://127.0.0.1:' + server.address().port });
    const initial = await list();
    assert.deepEqual(initial, ['searchFlights']);
    notices.length = 0;
    const start = performance.now();
    await call('searchFlights', search);
    const replyMs = round(performance.now() - start);
    const firstList = await list();
    const firstListMs = round(performance.now() - start);
    const immediate = await request('tools/call', { name: 'listFlights', arguments: {} }, true);
    const firstRead = immediate.isError
      ? { error: immediate.content[0].text }
      : { flights: JSON.parse(immediate.content[0].text).length };
    const firstReadMs = round(performance.now() - start);
    const notified = await waitUntil(() => notices.length, 2000);
    const nextList = await list();
    const flights = nextList.includes('listFlights')
      ? JSON.parse((await call('listFlights', {})).content[0].text).length : null;
    return { initial, replyMs, firstListMs, firstList, firstReadMs, firstRead, notified: Boolean(notified),
      noticeMs: notices.map(at => round(at - start)), nextList, flights };
  } finally {
    input.end();
    lines.close();
    server.closeAllConnections();
    server.close();
    await done;
  }
}

const report = { version, node: process.version, consumer: 'webmcpx@0.2.8', mode: 'bundled polyfill' };
for (const key of ['before', 'after']) {
  const build = await bundle(resolve(root, key, 'dist'));
  const rows = [];
  for (let i = 0; i < Number(runs); i++) rows.push(await run(build));
  report[key] = { revision: build.revision, sha256: build.sha256, rows };
}
console.log(JSON.stringify(report, null, 2));
