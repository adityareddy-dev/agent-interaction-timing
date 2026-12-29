/**
 * Opens loopback pages in the Chrome that CHROME_BIN names, always headless. Used by the
 * *.browser.test.mjs files, which are skipped when CHROME_BIN is not set.
 */
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';

export const skip = process.env.CHROME_BIN
  ? false
  : 'set CHROME_BIN to a Chrome 162+ or headless shell binary to run the browser tests';

const FEATURES = 'WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil';
export const SURFACES = {
  // window.toolManager and, until it is removed, document.modelContext.
  current: ['--enable-features=' + FEATURES + ',WebMCPv2,DevToolsWebMCPSupport',
    '--enable-blink-features=' + FEATURES + ',WebMCPv2,DeclarativeWebMCP'],
  // Only document.modelContext, the one that Chrome 158 to 161 have. The rest is this browser's.
  older: ['--enable-features=' + FEATURES + ',DevToolsWebMCPSupport',
    '--enable-blink-features=' + FEATURES + ',DeclarativeWebMCP'],
};

const file = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const html = scripts => `<!doctype html><meta charset="utf-8"><title>lab</title><p id="text">text</p>
<script>(${pageHelpers})();</script>${scripts}`;

const ROUTES = {
  '/plain': html(''),
  '/installed': html('<script src="/dist/tool-call.js"></script>'),
  // What `wpt run --inject-script` produces.
  '/inlined': `<!doctype html><script>\n${file('../dist/tool-call.js')}\ndocument.currentScript.remove();\n</script>
<meta charset="utf-8"><title>lab</title><script>(${pageHelpers})();</script>`,
};
// A tool in a file of its own. The browser gives no file for functions that a test hands to a page.
ROUTES['/page-tool.js'] = `function pageTool() { lab.burn(80); document.querySelector('#text').textContent += '.'; }`;
for (const path of ['/dist/tool-call.js', '/src/tool-call.mjs', '/src/index.mjs']) ROUTES[path] = file('..' + path);
// The page for checking entries by hand, with the current script.
ROUTES['/tool-call/try/'] = file('../../../docs/tool-call/try/index.html');
ROUTES['/tool-call/tool-call.js'] = ROUTES['/dist/tool-call.js'];

export async function openLab(args) {
  const server = createServer((request, response) => {
    const path = request.url.split('?')[0];
    const body = ROUTES[path];
    if (body === undefined) return response.writeHead(404).end();
    const type = /\.m?js$/.test(path) ? 'text/javascript' : 'text/html';
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
    response.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true, args });
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    version: browser.version(),
    /** Opens a page and runs `task` in it. */
    async run(path, task, argument) {
      const page = await browser.newPage();
      try {
        await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
        return await page.evaluate(task, argument);
      } finally {
        await page.close();
      }
    },
    async close() {
      await browser.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

// Runs in the page.
function pageHelpers() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const burn = ms => { const end = performance.now() + ms; while (performance.now() < end); };
  const schema = { type: 'object' };

  /** Registers a tool that takes and returns JSON on 'toolManager' or 'modelContext'. */
  function register(surface, tool, signal) {
    return surface === 'toolManager'
      // Chrome 162 reads the signal from the tool. The specification has it in the options.
      ? toolManager.registerTool({ signal, ...tool,
        naturalLanguageProperties: { description: 'd', inputSchema: schema, outputSchema: schema } }, { signal })
      : document.modelContext.registerTool({ description: 'd', ...tool }, { signal });
  }

  /** Calls a tool the way another document on the page would. */
  async function call(surface, name, options) {
    if (surface === 'modelContext') {
      const tool = (await document.modelContext.getTools()).find(t => t.name === name);
      return document.modelContext.executeTool(tool, {}, options);
    }
    const source = new ToolSource(window);
    while (!source.tools.some(t => t.name === name)) await new Promise(resolve => (source.onchange = resolve));
    return source.tools.find(t => t.name === name).execute({}, options);
  }

  /** Wraps a callback so that it notes when it started and ended. */
  const track = (times, execute) => async (...args) => {
    const time = { start: performance.now() };
    times.push(time);
    try { return await execute(...args); } finally { time.end = performance.now(); }
  };

  const outcome = promise => promise.then(value => ({ value }), error => ({ error: error.name }));

  function observe(options = { type: 'tool-call', buffered: true }) {
    const entries = [];
    entries.observer = new PerformanceObserver(list => entries.push(...list.getEntries()));
    entries.observer.observe(options);
    return entries;
  }

  async function until(condition) {
    for (const end = performance.now() + 3000; performance.now() < end; await wait(5)) if (condition()) return;
    throw new Error(`Timed out: ${condition}`);
  }

  window.lab = { wait, burn, register, call, outcome, observe, until, track };
}
