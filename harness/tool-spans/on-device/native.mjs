import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { cdpConsumer, waitUntil } from './harness/lab-browser.mjs';

const folder = await realpath('profile');
assert.equal(path.dirname(folder), await realpath('.'));
const chrome = { executablePath: process.env.CHROME_BIN ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true };
const manifest = '1.20261108.2';
const component = '2025.8.8.1141';
const componentKey = '5ab6799b9cd59e4f9cbe1f4a80f5529074ea873af991002643860336a6388663';
const override = {
  manifest_path: path.join(folder, 'OptimizationGuideModelsManifest', manifest),
  components: { [componentKey]: { [component]: path.join(folder, 'OptGuideOnDeviceModel', component) } },
};
await writeFile('override.json', JSON.stringify(override));
const offline = [
  '--enable-automation', '--no-first-run', '--disable-background-networking',
  '--disable-sync', '--disable-component-update', '--disable-default-apps',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
];
async function argumentsFor(ctx) {
  const session = await ctx.browser().newBrowserCDPSession();
  const { arguments: args } = await session.send('Browser.getBrowserCommandLine');
  await session.detach();
  assert(args.includes('--user-data-dir=' + folder));
  return args;
}
const initial = await chromium.launchPersistentContext(folder, { ...chrome, args: offline });
let excluded;
try {
  excluded = (await argumentsFor(initial)).filter(f => f.startsWith('--disable-features=') && f.includes('OptimizationHints'));
} finally {
  await initial.close();
}
const features = [
  'OptimizationHints', 'OnDeviceAiDefaultEnabled', 'WebMCP', 'WebMCPTesting',
  'WebMCPWaitForToolsUntil', 'DevToolsWebMCPSupport',
  'AIPromptAPIToolUse', 'OnDeviceModelConversationBackend',
];
const flags = [...offline, ...excluded.map(f => '--disable-features=' + f.split('=')[1].split(',').filter(x => x !== 'OptimizationHints').join(',')),
  '--enable-features=' + features.join(','),
  '--enable-blink-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil,DeclarativeWebMCP',
  '--optimization-guide-performance-class=5',
  '--optimization-guide-manifest-override=' + path.resolve('override.json')];

async function choose(page, options) {
  return page.evaluate(async ({ kind, question, names }) => {
    const config = kind === 'native' ? {
      tools: names.map(name => ({ name, description: name === 'lookup_flight' ? 'Find a flight itinerary' : 'Find a hotel reservation',
        inputSchema: { type: 'object', properties: {} } })),
      expectedOutputs: [{ type: 'text', languages: ['en'] }, { type: 'tool-call' }],
    } : { expectedOutputs: [{ type: 'text', languages: ['en'] }] };
    const startMs = performance.now();
    let session;
    try {
      const availability = await Promise.race([LanguageModel.availability(config), new Promise(resolve => setTimeout(() => resolve('timeout'), 9000))]);
      if (availability !== 'available') return { availability };
      session = await LanguageModel.create({ ...config, signal: AbortSignal.timeout(40000) });
      const promptAtMs = performance.now();
      const result = kind === 'native'
        ? await session.prompt('Call the appropriate tool to answer this request. ' + question, { signal: AbortSignal.timeout(30000) })
        : await session.prompt('Choose the best matching tool from the catalog: ' + names.join(', ') + '. ' + question, {
          responseConstraint: { type: 'object', properties: { tool: { type: 'string', enum: names } },
            additionalProperties: false, required: ['tool'] },
          signal: AbortSignal.timeout(30000),
        });
      const endMs = performance.now();
      if (kind === 'native') {
        const calls = Array.isArray(result) ? result.filter(x => x.type === 'tool-call') : [];
        const call = calls.length === 1 ? calls[0].value : null;
        const argCount = call ? Object.keys(call.arguments ?? {}).length : null;
        const id = typeof call?.callId === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(call.callId) ? call.callId : null;
        return { availability, startMs, promptAtMs, endMs, typedCalls: calls.length, argCount, id,
          outputKinds: Array.isArray(result) ? result.map(x => x.type) : [typeof result],
          hasId: !!call?.callId, selected: names.includes(call?.name) && id && argCount === 0 ? call.name : null };
      }
      const value = JSON.parse(result);
      return { availability, startMs, promptAtMs, endMs, selected: names.includes(value.tool) ? value.tool : null };
    } catch (error) {
      return { error: error.name };
    } finally {
      session?.destroy();
    }
  }, options);
}

const server = createServer((req, res) => res.writeHead(200, {
  'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'",
}).end('<!doctype html><title>Local tool clocks</title>'));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let context;
try {
  context = await chromium.launchPersistentContext(folder, { ...chrome, ignoreDefaultArgs: excluded, args: flags });
  const args = await argumentsFor(context);
  assert(!args.some(f => f.startsWith('--disable-features=') && f.includes('OptimizationHints')));
  console.error('Isolated context verified');
  const page = context.pages()[0] ?? await context.newPage();
  const host = await cdpConsumer(page);
  assert.equal(host.unavailable, null);
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.addScriptTag({ content: await readFile('harness/tool-spans/.build/browser.js', 'utf8') });
  const names = ['lookup_flight','lookup_hotel'];
  await waitUntil(() => host.names().length === 2, 5000);
  assert.deepEqual(host.names(), names);
  console.error('Catalog verified');
  const warmup = await page.evaluate(() => Promise.race([LanguageModel.availability(),new Promise(resolve=>setTimeout(()=>resolve('timeout'), 6000))]));
  console.error('First availability', warmup);
  const rows = [];
  const cases = [
    ['lookup_flight','Please check the itinerary for my flight.'],
    ['lookup_hotel','Where is my hotel reservation?'],
    ['lookup_hotel','Find the room I booked for my stay.'],
    ['lookup_flight','What time does my plane depart?'],
  ];
  const bodyMs = 40;
  for (let round = 0; round < 4; round++) for (const [index, [expected, question]] of cases.entries()) {
    const catalog = (index % 2 === round % 2) ? names : [...names].reverse();
    for (const kind of ['native','constrained','direct','unknown']) {
      const turn = rows.length + 1;
      const selection = ['native','constrained'].includes(kind) ? await choose(page,{kind,question,names:catalog}) : null;
      console.error(kind,index,selection?.error ?? selection?.availability,selection?.selected);
      const actual = selection ? selection.selected : expected;
      const row = { turn, round, index, expected, kind, catalog, selection };
      rows.push(row);
      if (!actual) continue;
      const start = host.events.length;
      await page.evaluate(({kind,actual}) => adi112.initialize(kind !== 'direct',actual), {kind,actual});
      if (kind === 'direct') {
        assert(await page.evaluate(() => adi112.direct()));
      } else {
        const id = kind === 'native' ? selection.id : 'host-' + turn;
        if (kind !== 'unknown') {
          row.runnableMs = await page.evaluate(call => adi112.register(call), {id,turnIndex:turn});
        }
        await sleep(20);
        const input = {}; // Only empty tool input is in scope.
        const { invocationId } = await host.invoke(actual,input);
        const reply = await waitUntil(() => host.responded(invocationId),5000);
        assert.equal(reply?.data.status,'Completed');
        row.idSource = kind === 'native' ? 'LanguageModelToolCall.callId' : 'host';
        row.invocationId = invocationId;
        row.responseId = reply.data.invocationId;
        const output = reply.data.output;
        const result = output?.content?.[0]?.type === 'text' ? JSON.parse(output.content[0].text) : output;
        assert(await page.evaluate(r => adi112.hasExpectedResponse(r),result));
        await sleep(20);
        await page.evaluate(r => adi112.consume([r]),{id,result});
      }
      const events = host.events.slice(start);
      row.completed = events.filter(e=>e.event==='toolResponded' && e.data.status==='Completed').length;
      Object.assign(row,await page.evaluate(()=>adi112.collect()));
      assert(row.privacyPass && row.callbackRows.length === 1);
      assert.equal(row.callbackRows[0].actual,actual);
      assert.equal(row.completed,kind==='direct'?0:1);
      assert.equal(row.spans.length,kind==='direct'?0:1);
    }
    console.error('Finished',round,index);
  }
  console.log(JSON.stringify({
    protocol: 'chrome-call-id',
    chrome:context.browser().version(),node:process.version,manifest,component,features,
    warmup, versions:await page.evaluate(()=>adi112.versions),bodyMs,rows,
  },null,2));
} finally {
  await context?.close();
  server.closeAllConnections();
  server.close();
}
