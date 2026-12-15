import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const html = await readFile(new URL('page.html', import.meta.url));
const compilation = await build({ entryPoints: ['page.js'], bundle: true, write: false });
const javascript = compilation.outputFiles[0].contents;
let exported;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (request.method === 'POST' && (path === '/v1/traces' || path === '/v1/logs')) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks));
    exported.push({ path, contentType: request.headers['content-type'], payload });
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  } else if (path === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  } else if (path === '/bundle.js') {
    response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(javascript);
  } else {
    response.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined });
  for (const bridge of [true, false]) {
    const filename = bridge ? 'bridged' : 'stock-only';
    exported = [];
    const diagnostics = [];
    const context = await browser.newContext({ viewport: { width: 1060, height: 780 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on('pageerror', error => diagnostics.push(String(error)));
    try {
      await page.goto(`${origin}/?bridge=${bridge ? 1 : 0}`);
      await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.prepare();
      });
      await page.getByRole('button', { name: 'Run test' }).click();
      await page.waitForFunction(() => Boolean(window.result));
      const raw = await page.evaluate(() => window.result);
      await writeFile(`${filename}-browser.json`, JSON.stringify({ browser: browser.version(), ...raw, diagnostics }, null, 2) + '\n');
      await writeFile(`${filename}-otlp.json`, JSON.stringify(exported, null, 2) + '\n');
      assert.equal(raw.error, undefined, JSON.stringify(raw));
      assert.deepEqual(diagnostics, []);
      if (bridge) await page.screenshot({ path: 'timeline.png', fullPage: true });
      console.log(`${filename}: ${raw.measures.length} measures; ${raw.observedFrames.length} observed frames; ${exported.length} OTLP requests; selected duration ${raw.selectedFrame.entry.duration} ms`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
