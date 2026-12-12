import assert from 'node:assert/strict';
import { once } from 'node:events';
import { realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

export async function withBrowser(scripts, measure) {
  const folder = await realpath('profile');
  assert.equal(path.dirname(folder), await realpath('.'));
  const component = '2025.8.8.1141';
  const manifest = '1.20261108.2';
  const key = '5ab6799b9cd59e4f9cbe1f4a80f5529074ea873af991002643860336a6388663';
  const componentDir = path.join(folder, 'OptGuideOnDeviceModel', component);
  const manifestDir = path.join(folder, 'OptimizationGuideModelsManifest', manifest);
  for (const dir of [componentDir, manifestDir]) assert.equal(await realpath(dir), dir);
  await writeFile('override.json', JSON.stringify({
    manifest_path: manifestDir, components: { [key]: { [component]: componentDir } },
  }));

  const chrome = {
    executablePath: process.env.CHROME_BIN ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  };
  const offline = [
    '--enable-automation', '--no-first-run', '--disable-background-networking',
    '--disable-sync', '--disable-component-update', '--disable-default-apps',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ];
  async function argumentsFor(context) {
    const session = await context.browser().newBrowserCDPSession();
    const { arguments: args } = await session.send('Browser.getBrowserCommandLine');
    await session.detach();
    assert(args.includes('--user-data-dir=' + folder));
    return args;
  }
  const initial = await chromium.launchPersistentContext(folder, { ...chrome, args: offline });
  let excluded;
  try {
    excluded = (await argumentsFor(initial)).filter(f =>
      f.startsWith('--disable-features=') && f.includes('OptimizationHints'));
  } finally {
    await initial.close();
  }
  const features = ['OptimizationHints', 'OnDeviceAiDefaultEnabled', 'OnDeviceModelConversationBackend'];
  const flags = [...offline, ...excluded.map(f => '--disable-features=' +
    f.split('=')[1].split(',').filter(x => x !== 'OptimizationHints').join(',')),
    '--enable-features=' + features.join(','),
    '--optimization-guide-performance-class=5',
    '--optimization-guide-manifest-override=' + path.resolve('override.json')];

  const server = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'",
    }).end('<!doctype html><title>Local Prompt API</title>');
    if (scripts.has(req.url)) return res.writeHead(200,
      { 'Content-Type': 'text/javascript' }).end(scripts.get(req.url));
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let context;
  try {
    context = await chromium.launchPersistentContext(folder,
      { ...chrome, ignoreDefaultArgs: excluded, args: flags });
    const args = await argumentsFor(context);
    assert(!args.some(f => f.startsWith('--disable-features=') && f.includes('OptimizationHints')));
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    const readiness = await page.evaluate(async () => {
      const options = { expectedOutputs: [{ type: 'text', languages: ['en'] }] };
      const initial = await LanguageModel.availability(options);
      if (initial !== 'available') {
        const session = await LanguageModel.create({ ...options, signal: AbortSignal.timeout(45000) });
        session.destroy();
      }
      return { initial, ready: await LanguageModel.availability(options) };
    });
    assert.equal(readiness.ready, 'available');
    return await measure(page, { chrome: context.browser().version(), node: process.version,
      component, manifest, features, readiness });
  } finally {
    await context?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
