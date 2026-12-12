import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright-core';

export const round = value => Math.round(value * 1000) / 1000;
export const isMain = url => Boolean(process.argv[1]) && existsSync(process.argv[1])
  && pathToFileURL(realpathSync(process.argv[1])).href === url;

export function configFromArgs(args = process.argv.slice(2)) {
  if (args.some(arg => arg !== '--v2')) throw new Error('Use --v2 or omit it; set CHROME_BIN to the executable');
  return { v2: args.includes('--v2') };
}

export async function withLab(html, config, task) {
  const flags = [
    '--enable-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil,DevToolsWebMCPSupport',
    '--enable-blink-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil,DeclarativeWebMCP' +
      (config.v2 ? ',WebMCPv2' : ''),
  ];
  const server = createServer((request, response) => {
    if ((request.url || '').split('?')[0] === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><meta charset="utf-8">${html}`);
    } else {
      response.writeHead(404).end();
    }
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
      headless: true,
      args: flags,
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    return { browser: browser.version(), flags, ...(await task(browser, origin)) };
  } finally {
    try {
      await browser?.close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
}

export async function cdpConsumer(page) {
  const cdp = await page.context().newCDPSession(page);
  const start = performance.now();
  const events = [];
  const visible = new Map();
  const at = () => round(performance.now() - start);
  for (const event of ['toolsAdded', 'toolsRemoved', 'toolInvoked', 'toolResponded']) {
    cdp.on(`WebMCP.${event}`, data => {
      events.push({ event, atMs: at(), data });
      if (event === 'toolsAdded') {
        for (const tool of data.tools) visible.set(tool.toolId ?? `${tool.frameId}:${tool.name}`, tool);
      }
      if (event === 'toolsRemoved') {
        for (const tool of data.tools ?? []) visible.delete(tool.toolId ?? `${tool.frameId}:${tool.name}`);
      }
    });
  }
  let unavailable = null;
  try {
    await cdp.send('WebMCP.enable');
  } catch (error) {
    unavailable = error.message;
  }
  const names = () => [...new Set([...visible.values()].map(tool => tool.name))].sort();
  const responded = id => events.find(event => event.event === 'toolResponded' && event.data.invocationId === id);
  const invoke = async (name, input) => {
    const tool = [...visible.values()].find(tool => tool.name === name);
    if (!tool) throw new Error(`Tool not visible to CDP: ${name}`);
    const sentAtMs = at();
    const { invocationId } = await cdp.send('WebMCP.invokeTool', {
      frameId: tool.frameId,
      ...(tool.toolId ? { toolId: tool.toolId } : { toolName: name }),
      input,
    });
    return { invocationId, sentAtMs, acknowledgedAtMs: at() };
  };
  return { cdp, at, events, names, invoke, responded, unavailable };
}

export async function waitUntil(read, timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('A positive timeout is required');
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await setTimeout(Math.min(10, Math.max(0, deadline - performance.now())));
  }
  return null;
}
