import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { cdpConsumer, isMain, waitUntil, withLab } from './lab-browser.mjs';

export const search = {
  origin: 'LON', destination: 'NYC', tripType: 'round-trip',
  outboundDate: '2027-02-03', inboundDate: '2027-02-10', passengers: 1,
};
export const expected = ['listFlights', 'resetFilters', 'searchFlights', 'setFilters'];
const complete = names => expected.every(name => names.includes(name));

export async function bundle(dir) {
  const paths = ['index.html', ...(await readdir(join(dir, 'assets'))).sort()
    .filter(name => /\.(js|css)$/.test(name)).map(name => 'assets/' + name)];
  const files = new Map();
  const sha256 = createHash('sha256');
  for (const path of paths) {
    const bytes = await readFile(join(dir, path));
    sha256.update(path).update(bytes);
    files.set(path === 'index.html' ? '/' : '/' + path, bytes);
  }
  const revision = await readFile(join(dir, 'revision.txt'), 'utf8').then(text => text.trim(), error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  return { files, sha256: sha256.digest('hex'), revision };
}

export function nativeFlightCount(output) {
  if (Array.isArray(output)) return output.length;
  assert.ok(!output?.isError && Array.isArray(output?.content), 'Missing listFlights result');
  const [block] = output.content;
  assert.ok(block?.type === 'text' && typeof block.text === 'string', 'Expected listFlights text');
  const rows = JSON.parse(block.text);
  assert.ok(Array.isArray(rows), 'Expected a listFlights array');
  return rows.length;
}

async function navigation(browser, origin, build) {
  const page = await browser.newPage();
  try {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      const body = url.origin === origin && build.files.get(url.pathname);
      if (!body) return route.fulfill({ status: 404, body: '' });
      const contentType = url.pathname === '/' ? 'text/html' :
        url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.addInitScript(() => {
      window.changes = [];
      const context = document.modelContext;
      context.addEventListener('toolchange', () => {
        const event = { pageMs: performance.now(), names: null };
        window.changes.push(event);
        context.getTools().then(list => { event.names = list.map(tool => tool.name).sort(); });
      });
    });
    const host = await cdpConsumer(page);
    assert.equal(host.unavailable, null);
    const replies = new Map();
    host.cdp.on('WebMCP.toolResponded', data => replies.set(data.invocationId, host.names()));
    await page.goto(origin);
    await page.waitForFunction(() => window.changes[0]?.names?.includes('searchFlights'), null, { timeout: 3000 });
    assert.ok(await waitUntil(() => host.names().includes('searchFlights'), 3000));
    assert.deepEqual(host.names(), ['searchFlights']);
    const call = await host.invoke('searchFlights', search);
    const reply = await waitUntil(() => host.responded(call.invocationId), 6500);
    const atReply = replies.get(call.invocationId) ?? null;
    const missing = reply?.data.status === 'Completed'
      ? expected.filter(name => !atReply.includes(name)) : null;
    const reached = await waitUntil(() => complete(host.names()), 3000);
    let flights = null;
    if (reached) {
      const read = await host.invoke('listFlights', {});
      const response = await waitUntil(() => host.responded(read.invocationId), 3000);
      assert.equal(response?.data.status, 'Completed');
      flights = nativeFlightCount(response.data.output);
    }
    const final = await page.evaluate(async () => ({
      route: location.hash.split('?')[0],
      names: (await document.modelContext.getTools()).map(tool => tool.name).sort(),
      changes: window.changes,
    }));
    return {
      status: reply?.data.status ?? 'deadline', atReply, missing,
      sentMs: call.sentAtMs, replyMs: reply?.atMs ?? null,
      finalExternal: host.names(), final, flights,
      events: host.events.map(({ event, atMs, data }) => ({
        event, atMs, names: data.tools?.map(tool => tool.name),
        call: data.invocationId ? (data.invocationId === call.invocationId ? 'search' : 'read') : undefined,
        status: data.status,
      })),
    };
  } finally {
    await page.close();
  }
}

export function summarize(rows) {
  const completed = rows.filter(row => row.status === 'Completed');
  const partial = completed.filter(row => row.missing.length > 0).length;
  return {
    navigations: rows.length, completed: completed.length, failedOrMissing: rows.length - completed.length,
    partial, partialRate: completed.length ? partial / completed.length : null,
    verifiedResults: rows.filter(row => row.final.route === '#/results' &&
      complete(row.final.names) && complete(row.finalExternal) && row.flights === 68).length,
  };
}

export async function compare(before, after, pairs = 20) {
  assert.ok(before && after && Number.isSafeInteger(pairs) && pairs > 0,
    'node harness/run-flight-discovery.mjs BEFORE_DIST AFTER_DIST [pairs]');
  const builds = { before: await bundle(before), after: await bundle(after) };
  assert.notEqual(builds.before.sha256, builds.after.sha256, 'Use two distinct builds');
  return withLab('', {}, async (browser, origin) => {
    const rows = { before: [], after: [] };
    for (let i = 0; i < pairs; i++) {
      for (const key of i % 2 ? ['after', 'before'] : ['before', 'after']) {
        rows[key].push(await navigation(browser, origin, builds[key]));
      }
    }
    const describe = key => ({ revision: builds[key].revision, sha256: builds[key].sha256, ...summarize(rows[key]), rows: rows[key] });
    return { node: process.version, search, expected, before: describe('before'), after: describe('after') };
  });
}

if (isMain(import.meta.url)) {
  const [before, after, pairs = '20'] = process.argv.slice(2);
  const result = await compare(before, after, Number(pairs));
  console.log(JSON.stringify(result, null, 2));
  for (const build of [result.before, result.after]) {
    assert.equal(build.verifiedResults, build.navigations);
    assert.equal(build.failedOrMissing, 0);
  }
}
