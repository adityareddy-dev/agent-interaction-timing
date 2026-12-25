/**
 * Calls the WebMCP tools of five public pages from outside the page, and records what "tool-call"
 * entries, Event Timing, long animation frames and long tasks say about the same calls.
 *
 *   CHROME_BIN=/path/to/browser node harness/tool-call/measure-pages.mjs [--native] [--runs 5] [--out file.json]
 *
 * Without --native, dist/tool-call.js supplies the entries. With --native, the browser has to have
 * them, for example with chromium.patch. The calls only read, or change something that lives in this
 * page until it closes.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { Ajv } from 'ajv';
import { chromium } from 'playwright-core';

const { values: options } = parseArgs({
  options: {
    native: { type: 'boolean', default: false },
    runs: { type: 'string', default: '5' },
    page: { type: 'string', multiple: true },
    out: { type: 'string' },
  },
});

const flight = { destination: 'NYC', tripType: 'round-trip', outboundDate: '2026-08-10', inboundDate: '2026-08-17', passengers: 2 };

// `works` has input that the tool can use. `fails` has input that it can't. `slow` is one call that
// is cancelled and one that the page navigates away from.
const PAGES = [
  {
    id: 'flight search',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/react-flightsearch/',
    works: [
      ['searchFlights', { origin: 'LON', ...flight }],
      ['listFlights', {}],
      ['setFilters', { stops: [0] }],
    ],
    fails: [
      ['searchFlights', { origin: 'London', ...flight }],
      ['searchFlights', { origin: 'LON', ...flight, destination: undefined }],
    ],
  },
  {
    id: 'pizza maker',
    url: 'https://googlechromelabs.github.io/webmcp-tools/demos/pizza-maker/',
    works: [
      ['set_pizza_size', { size: 'Large' }],
      ['add_topping', { topping: '🍄', count: 5 }],
      ['share_pizza', {}],
    ],
    fails: [
      ['add_topping', { topping: 'gravel' }],
      ['set_pizza_style', {}],
    ],
  },
  {
    id: 'Craft Quantities',
    url: 'https://craftquantities.com/calculators/materials-quantities/concrete-calculator/',
    works: [
      ['search_site', { query: 'concrete slab' }],
      ['search_site', { query: 'mortar bags' }],
      ['get_page_summary', {}],
      ['run_calculator', { inputs: { slabLength: '4 m' } }],
      ['read_current_result', {}],
      ['get_calculator_method', {}],
    ],
    fails: [
      ['run_calculator', { inputs: { slabLength: 'very long' } }],
      ['run_calculator', { inputs: { slabDepth: '4 in' } }],
      ['search_site', {}],
    ],
    slow: ['search_site', { query: 'concrete slab' }],
  },
  {
    id: 'WebPerf Snippets',
    url: 'https://webperf-snippets.net/',
    works: [
      ['list_snippets', {}],
      ['search_snippets', { query: 'INP' }],
      ['get_snippet', { id: 'LCP' }],
    ],
    fails: [
      ['get_snippet', { id: 'NOPE' }],
      ['get_snippet', {}],
    ],
    slow: ['list_snippets', {}],
  },
  {
    id: 'Open for Agents shop',
    url: 'https://demo.openforagents.com/',
    works: [
      ['get_site_info_api', {}],
      ['search_posts_api', { query: 'agent' }],
      ['woo_search_products_api', { query: 'shirt' }],
    ],
    fails: [
      ['get_post_api', { id: 999999999 }],
      ['woo_get_product_api', { id: 999999999 }],
      ['get_post_api', {}],
    ],
    slow: ['get_site_info_api', {}],
  },
];

const TYPES = ['tool-call', 'event', 'first-input', 'long-animation-frame', 'longtask'];
const SCRIPT = readFileSync(new URL('../../packages/agent-interaction-timing/dist/tool-call.js', import.meta.url), 'utf8');
const FEATURES = 'WebMCP,WebMCPTesting,WebMCPv2,WebMCPWaitForToolsUntil';
const round = value => Math.round(value * 10) / 10;

// Whether the tool's own schema allows the input.
const ajv = new Ajv({ strict: false, logger: false });
const matchesSchema = ({ inputSchema }, input) => ajv.validate(inputSchema ?? {}, input);

// Runs in the page before its own scripts, the way a monitoring script in <head> would.
function observe(types) {
  const seen = Object.fromEntries(types.map(type => [type, []]));
  globalThis.__entries = seen;
  for (const type of types) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    const add = entries => seen[type].push(...entries.map(entry => entry.toJSON()));
    const observer = new PerformanceObserver(list => add(list.getEntries()));
    observer.observe({ type, buffered: true, durationThreshold: 16 });
    addEventListener('pagehide', () => add(observer.takeRecords()));
  }
  addEventListener('pagehide', () => globalThis.__leave?.(JSON.stringify(seen['tool-call'])));
}

// An agent outside the page. It lists and calls tools through the DevTools protocol.
class Agent {
  static async attach(page) {
    const agent = new Agent();
    agent.page = page;
    agent.tools = new Map();
    agent.replies = new Map();
    agent.waiting = new Map();
    agent.cdp = await page.context().newCDPSession(page);
    agent.cdp.on('WebMCP.toolsAdded', ({ tools }) => {
      agent.changedAt = performance.now();
      for (const tool of tools) agent.tools.set(tool.toolId, tool);
    });
    agent.cdp.on('WebMCP.toolsRemoved', ({ tools }) => {
      agent.changedAt = performance.now();
      for (const tool of tools) agent.tools.delete(tool.toolId);
    });
    agent.cdp.on('WebMCP.toolResponded', reply => {
      agent.replies.set(reply.invocationId, { ...reply, at: performance.now() });
      agent.waiting.get(reply.invocationId)?.();
    });
    await agent.cdp.send('WebMCP.enable');
    return agent;
  }

  // Resolves once the page has tools and hasn't added or removed one for a second.
  async settle() {
    const deadline = performance.now() + 15000;
    while (!this.tools.size || performance.now() - this.changedAt < 1000) {
      if (performance.now() > deadline) throw new Error(`No settled tools on ${this.page.url()}`);
      await sleep(50);
    }
  }

  // Resolves with the tool, which a page can register a moment after its last reply.
  async find(name) {
    const deadline = performance.now() + 5000;
    while (true) {
      const tool = [...this.tools.values()].find(tool => tool.name === name);
      if (tool) return tool;
      if (performance.now() > deadline) throw new Error(`${this.page.url()} has no tool called ${name}`);
      await sleep(20);
    }
  }

  async start(name, input) {
    const { frameId, toolId } = await this.find(name);
    const sentAt = performance.now();
    const { invocationId } = await this.cdp.send('WebMCP.invokeTool', { frameId, toolId, input });
    return { invocationId, sentAt };
  }

  async reply({ invocationId, sentAt }) {
    if (!this.replies.has(invocationId)) {
      await Promise.race([new Promise(resolve => this.waiting.set(invocationId, resolve)), sleep(20000)]);
    }
    const reply = this.replies.get(invocationId);
    if (!reply) return { status: 'none' };
    const text = reply.output === undefined ? reply.errorText : JSON.stringify(reply.output);
    // MCP servers set isError on a result that describes a failure. Some pages do the same.
    return { status: reply.status, ms: round(reply.at - sentAt), isError: reply.output?.isError === true, reply: text?.slice(0, 300) };
  }
}

async function open(browser, url, { late = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const left = Promise.withResolvers();
  await page.exposeFunction('__leave', left.resolve);
  if (!options.native && !late) await page.addInitScript({ content: SCRIPT });
  if (!late) await page.addInitScript(observe, TYPES);
  const agent = await Agent.attach(page);
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await agent.settle();
  return { page, agent, left: left.promise, close: () => context.close() };
}

const clock = page => page.evaluate(() => performance.now());
const entries = async page => {
  await page.waitForTimeout(400); // Event Timing entries come after the next frame.
  return page.evaluate(() => ({ ...globalThis.__entries, interactionCount: performance.interactionCount }));
};
const brief = ({ name, startTime, duration, status, caller, callerOrigin }) =>
  ({ name, startTime: round(startTime), duration: round(duration), status, caller, callerOrigin });

// Every call of `works` and `fails`, then one click on the heading.
async function measureCalls(browser, site) {
  const { page, agent, close } = await open(browser, site.url);
  const calls = [];
  for (const kind of ['works', 'fails']) {
    for (const [tool, input] of site[kind]) {
      const allowed = matchesSchema(await agent.find(tool), input);
      const from = await clock(page);
      const result = await agent.reply(await agent.start(tool, input));
      calls.push({ kind, tool, input, matchesSchema: allowed, agent: result, from, to: await clock(page) });
    }
  }
  const seen = await entries(page);
  for (const call of calls) {
    call.entries = seen['tool-call'].filter(({ startTime }) => startTime >= call.from && startTime <= call.to).map(brief);
  }
  const during = Object.fromEntries(TYPES.map(type => [type, seen[type].filter(entry =>
    calls.some(({ from, to }) => entry.startTime <= to && entry.startTime + entry.duration >= from)).length]));
  const byOthers = seen['tool-call'].length - calls.reduce((sum, call) => sum + call.entries.length, 0);

  const heading = page.locator('h1:visible, h2:visible').first();
  await heading.click({ timeout: 5000 });
  const after = await entries(page);
  const click = {
    toolCallEntries: after['tool-call'].length - seen['tool-call'].length,
    eventEntries: after.event.length - seen.event.length,
    interactions: after.interactionCount - seen.interactionCount,
  };
  await close();
  // What the other types recorded from the first call to the click, for a timeline.
  const others = Object.fromEntries(TYPES.slice(1).map(type => [type, after[type]
    .filter(({ startTime }) => startTime >= calls[0].from)
    .map(({ name, startTime, duration }) => ({ name, startTime: round(startTime), duration: round(duration) }))]));
  for (const call of calls) {
    delete call.from;
    delete call.to;
  }
  return { calls, during, byOthers, interactionCount: seen.interactionCount, click, others };
}

// A call can be over before the agent cancels it or the page is left. Then this tries again.
async function inTime(measure, browser, site) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await measure(browser, site);
    if (result) return result;
  }
  return null;
}

// The agent cancels the call after 60 ms.
async function measureCancel(browser, site) {
  const { page, agent, close } = await open(browser, site.url);
  const [tool, input] = site.slow;
  const from = await clock(page);
  const call = await agent.start(tool, input);
  await sleep(60);
  const cancelled = await agent.cdp.send('WebMCP.cancelInvocation', { invocationId: call.invocationId }).then(() => true, () => false);
  if (!cancelled) {
    await close();
    return null;
  }
  const reply = await agent.reply(call);
  await page.waitForTimeout(1500);
  const seen = await entries(page);
  // Requests that the page started for this call and that ran on after it was cancelled.
  const requests = await page.evaluate(from => performance.getEntriesByType('resource')
    .filter(({ startTime }) => startTime >= from)
    .map(({ name, startTime, responseEnd }) => ({ name: new URL(name).pathname, startTime, responseEnd })), from);
  await close();
  const [entry] = seen['tool-call'];
  const ended = entry && entry.startTime + entry.duration;
  return {
    tool, input, agent: reply, entries: seen['tool-call'].map(brief),
    requestsAfterCancel: requests.filter(({ responseEnd }) => entry && responseEnd > ended + 5)
      .map(({ name, responseEnd }) => ({ name, ms: round(responseEnd - ended) })),
  };
}

// The page navigates away 60 ms into the call. Its pagehide listener sends what it has observed.
async function measureLeave(browser, site) {
  const { page, agent, left, close } = await open(browser, site.url);
  const [tool, input] = site.slow;
  const { invocationId } = await agent.start(tool, input);
  await sleep(60);
  await page.goto('about:blank');
  const seen = JSON.parse(await Promise.race([left, sleep(5000, '[]')]));
  await close();
  if (agent.replies.get(invocationId)?.status === 'Completed') return null;
  return { tool, input, entries: seen.map(brief) };
}

// The monitoring script arrives after the page has registered its tools and answered three calls.
async function measureLate(browser, site) {
  const { page, agent, close } = await open(browser, site.url, { late: true });
  for (const [tool, input] of site.works) await agent.reply(await agent.start(tool, input));
  if (!options.native) await page.evaluate(SCRIPT);
  await page.evaluate(observe, TYPES);
  const before = (await entries(page))['tool-call'].length;
  for (const [tool, input] of site.works) await agent.reply(await agent.start(tool, input));
  const after = (await entries(page))['tool-call'].length - before;
  await close();
  return { callsBefore: site.works.length, entriesBefore: before, callsAfter: site.works.length, entriesAfter: after };
}

// The page's own script calls the same tools, as an agent that is built into the page does.
async function measurePageCaller(browser, site) {
  const { page, close } = await open(browser, site.url);
  const [tool, input] = site.works[0];
  await page.evaluate(async ([name, input]) => {
    const source = new ToolSource(window);
    while (!source.tools.some(tool => tool.name === name)) {
      await new Promise(resolve => source.addEventListener('change', resolve, { once: true }));
    }
    await source.tools.find(tool => tool.name === name).execute(input);
  }, [tool, input]);
  const seen = await entries(page);
  await close();
  return { tool, input, entries: seen['tool-call'].map(brief) };
}

const flags = [`--enable-features=${FEATURES},DevToolsWebMCPSupport`,
  `--enable-blink-features=${FEATURES},DeclarativeWebMCP${options.native ? ',ToolCallTiming' : ''}`];
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true, args: flags });
const sites = PAGES.filter(({ id }) => !options.page || options.page.includes(id));
const report = {
  measuredAt: new Date().toISOString(),
  browser: browser.version(),
  entriesFrom: options.native ? 'browser' : 'dist/tool-call.js',
  runs: Number(options.runs),
  pages: [],
};
try {
  report.pages = await Promise.all(sites.map(async site => {
    const page = { id: site.id, url: site.url, runs: [] };
    for (let run = 0; run < report.runs; run++) {
      const [calls, cancelled, left, late, pageCaller] = await Promise.all([
        measureCalls(browser, site),
        site.slow && inTime(measureCancel, browser, site),
        site.slow && inTime(measureLeave, browser, site),
        measureLate(browser, site),
        measurePageCaller(browser, site),
      ]);
      page.runs.push({ ...calls, cancelled, left, late, pageCaller });
    }
    return page;
  }));
} finally {
  await browser.close();
}

const all = report.pages.flatMap(page => page.runs);
const calls = all.flatMap(run => run.calls);
const sum = (list, read) => list.reduce((total, item) => total + read(item), 0);
report.summary = {
  calls: calls.length,
  repliesReceived: calls.filter(call => call.agent.status !== 'none').length,
  toolCallEntries: sum(calls, call => call.entries.length),
  sameNameAndOneEntry: calls.filter(call => call.entries.length === 1 && call.entries[0].name === call.tool).length,
  eventEntries: sum(all, run => run.during.event),
  firstInputEntries: sum(all, run => run.during['first-input']),
  interactions: sum(all, run => run.interactionCount),
  longAnimationFrames: sum(all, run => run.during['long-animation-frame']),
  longTasks: sum(all, run => run.during.longtask),
  otherToolCalls: sum(all, run => run.byOthers),
  clicks: all.length,
  clicksCountedAsInteractions: all.filter(run => run.click.interactions > 0).length,
  clicksWithToolCallEntries: all.filter(run => run.click.toolCallEntries > 0).length,
  failingCalls: calls.filter(call => call.kind === 'fails').length,
  failingCallsThatReturned: calls.filter(call => call.kind === 'fails' && call.agent.status === 'Completed').length,
  failingCallsWithStatusSuccess: calls.filter(call => call.kind === 'fails' && call.entries[0]?.status === 'success').length,
  failingCallsWithIsError: calls.filter(call => call.kind === 'fails' && call.agent.isError).length,
  failingCallsAgainstSchema: calls.filter(call => call.kind === 'fails' && !call.matchesSchema).length,
  workingCallsAgainstSchema: calls.filter(call => call.kind === 'works' && !call.matchesSchema).length,
  cancelled: all.filter(run => run.cancelled).length,
  cancelledWithStatus: all.filter(run => run.cancelled?.entries[0]?.status === 'cancelled').length,
  cancelledButStillLoading: all.filter(run => run.cancelled?.requestsAfterCancel.length).length,
  leftDuringCall: all.filter(run => run.left).length,
  leftWithEntry: all.filter(run => run.left?.entries.length).length,
  late: {
    callsBefore: sum(all, run => run.late.callsBefore), entriesBefore: sum(all, run => run.late.entriesBefore),
    callsAfter: sum(all, run => run.late.callsAfter), entriesAfter: sum(all, run => run.late.entriesAfter),
  },
  callers: Object.fromEntries(['agent outside the page', 'page script'].map((who, i) => [who,
    [...new Set((i ? all.map(run => run.pageCaller) : calls).flatMap(call => call.entries.map(entry => entry.caller)))]])),
};
if (options.out) writeFileSync(options.out, `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify(report.summary, null, 2));
