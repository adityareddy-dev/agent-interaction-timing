import { once } from 'node:events';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

export function isMain(url) {
  return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === url;
}

export async function withWebMcpPage(body, run) {
  const server = createServer((request, response) => {
    if (request.url !== '/') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><meta charset="utf-8">${body}`);
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN ||
        (process.platform === 'darwin'
          ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
          : chromium.executablePath()),
      args: [
        '--enable-features=WebMCPTesting',
        '--enable-blink-features=WebMCP,WebMCPTesting',
      ],
    });
    const page = await browser.newPage();
    const session = await page.context().newCDPSession(page);
    const invocations = new Map();
    const responses = new Map();
    session.on('WebMCP.toolInvoked', message => {
      invocations.set(message.invocationId, { atMs: performance.now(), ...message });
    });
    session.on('WebMCP.toolResponded', message => {
      responses.set(message.invocationId, { atMs: performance.now(), ...message });
    });
    await session.send('WebMCP.enable');
    const error = new Promise((_, reject) => page.once('pageerror', reject));
    await Promise.race([
      page.goto(`http://127.0.0.1:${server.address().port}/`),
      error,
    ]);
    const { frameTree } = await session.send('Page.getFrameTree');

    async function start(toolName, input) {
      const dispatchedAtMs = performance.now();
      const { invocationId } = await session.send('WebMCP.invokeTool', {
        frameId: frameTree.frame.id, toolName, input,
      });
      return { invocationId, dispatchedAtMs };
    }

    async function finish({ invocationId, dispatchedAtMs }) {
      const done = AbortSignal.timeout(5000);
      while (!responses.has(invocationId)) {
        await once(session, 'WebMCP.toolResponded', { signal: done });
      }
      return {
        dispatchedAtMs,
        invocation: invocations.get(invocationId),
        response: responses.get(invocationId),
      };
    }

    return await run({ page, start, finish, chrome: browser.version() });
  } finally {
    try {
      await browser?.close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
}
