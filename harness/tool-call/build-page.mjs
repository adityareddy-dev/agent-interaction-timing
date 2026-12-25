/**
 * Writes docs/tool-call/index.html from the files in results/, and copies the script that
 * docs/tool-call/try/ needs.
 *
 *   node harness/tool-call/build-page.mjs
 */

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const file = path => new URL(path, import.meta.url);
const list = name => JSON.parse(readFileSync(file(`${name}.json`), 'utf8'));
const read = name => list(`results/${name}`);
const browser = read('pages-browser');
const script = read('pages-script');
const tests = read('tests');
const broken = { browser: read('broken-steps-browser'), script: read('broken-steps-script') };

const REPOSITORY = 'https://github.com/adityareddy-dev/agent-interaction-timing';
const DRAFT = 'https://github.com/adityareddy-dev/agent-interaction-measurement/tree/tool-call-draft';
// In the order of the page.
const SITES = {
  'Open for Agents shop': 'a WordPress shop',
  'Craft Quantities': 'a site with a concrete calculator',
  'WebPerf Snippets': 'a documentation site',
  'flight search': 'a demo by Google',
  'pizza maker': 'a demo by Google',
};
const order = Object.keys(SITES);
for (const report of [browser, script]) report.pages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const number = value => value.toLocaleString('en-US', { maximumFractionDigits: value < 10 ? 1 : 0 });
const ms = value => (value < 0.1 ? 'under 0.1 ms' : `${number(value)} ms`);
const median = list => {
  const sorted = [...list].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const title = id => id[0].toUpperCase() + id.slice(1);
const runs = report => report.pages.flatMap(page => page.runs);
const endOf = ({ startTime, duration }) => startTime + duration;
const each = (list, write) => list.map(write).join('\n');

// One round on one page: a row for every call, then what the other entry types recorded.
function waterfall({ id, url, runs: [run] }) {
  const calls = run.calls.map(call => ({ ...call, ...call.entries[0], name: call.tool }));
  const others = Object.values(run.others).flat();
  const start = Math.min(...calls.map(call => call.startTime));
  const end = Math.max(...[...calls, ...others].map(entry => entry.startTime + entry.duration));
  const step = [10, 20, 50, 100, 200, 500, 1000, 2000].find(step => (end - start) / step <= 6);
  const span = Math.ceil((end - start) / step) * step;
  const left = time => `${((time - start) / span * 100).toFixed(2)}%`;
  const bar = ({ startTime, duration, tip }, kind, label) => `<span class="bar ${kind}" style="left:${left(startTime)};width:${(duration / span * 100).toFixed(2)}%" data-tip="${escape(tip)}"></span>`
    + `<span class="value${(startTime + duration - start) / span > 0.8 ? ' before' : ''}" style="${(startTime + duration - start) / span > 0.8 ? `right:${(100 - (startTime - start) / span * 100).toFixed(2)}%` : `left:${left(startTime + duration)}`}">${label}</span>`;
  const merge = list => {
    const from = Math.min(...list.map(entry => entry.startTime));
    return { startTime: from, duration: Math.max(...list.map(entry => entry.startTime + entry.duration)) - from };
  };
  const click = merge([...run.others['first-input'], ...run.others.event]);
  const row = (name, content, tag = 'code') => `<tr><th scope="row"><${tag}>${name}</${tag}></th><td><div class="lane">${content}</div></td></tr>`;
  const other = (name, type) => row(name, run.others[type].map(entry => bar({ ...entry, tip: `${type}: ${ms(entry.duration)}` }, 'else', ms(entry.duration))).join('')
    || '<span class="none">nothing</span>', 'span');
  return `
<table class="waterfall">
<caption>One round on <a href="${url}">${title(id)}</a>, ${SITES[id]}. ${calls.length} calls, then one click.</caption>
<thead><tr><th scope="col">Entry</th><td><div class="lane axis">${each(Array.from({ length: Math.round(span / step) + 1 }, (_, i) => i * step), tick =>
    `<span style="left:${(tick / span * 100).toFixed(2)}%">${number(tick)}${tick === span ? ' ms' : ''}</span>`)}</div></td></tr></thead>
<tbody style="--ticks:${Math.round(span / step)}">
${each(calls, call => row(call.name, bar({ ...call, tip: `${call.name}: ${ms(call.duration)}, status "${call.status}". The caller waited ${ms(call.agent.ms)}.` }, 'call', ms(call.duration))))}
</tbody>
<tbody style="--ticks:${Math.round(span / step)}">
${row('Event Timing', bar({ ...click, tip: `The click: ${ms(click.duration)}` }, 'click', 'the click'), 'span')}
${other('Long animation frames', 'long-animation-frame')}
${other('Long tasks', 'longtask')}
</tbody>
</table>`;
}

// What every entry type recorded over all rounds of both versions.
function totals() {
  const all = [...runs(browser), ...runs(script)];
  const sum = read => all.reduce((total, run) => total + read(run), 0);
  const calls = sum(run => run.calls.length);
  const click = type => sum(run => (run.others[type].some(({ startTime }) => startTime > endOf(run.calls.at(-1).entries[0])) ? 1 : 0));
  const rows = [
    ['<code>tool-call</code>', sum(run => run.during['tool-call']), sum(run => run.click.toolCallEntries)],
    ['<code>event</code> and <code>first-input</code> (Event Timing)', sum(run => run.during.event + run.during['first-input']), click('first-input')],
    ['Interactions that count for INP', sum(run => run.interactionCount), sum(run => run.click.interactions)],
    ['<code>long-animation-frame</code>', sum(run => run.during['long-animation-frame']), click('long-animation-frame')],
    ['<code>longtask</code>', sum(run => run.during.longtask), click('longtask')],
  ];
  return { calls, clicks: all.length, table: `
<table class="numbers">
<thead><tr><th scope="col">Entry type</th><th scope="col">${number(calls)} tool calls</th><th scope="col">${number(all.length)} clicks</th></tr></thead>
<tbody>
${each(rows, ([name, during, after]) => `<tr><th scope="row">${name}</th><td>${during}</td><td>${after}</td></tr>`)}
</tbody>
</table>` };
}

// Every measured duration of every call that worked, on a log scale.
function durations() {
  const [low, high] = [0.1, 10000];
  const left = value => (Math.log10(Math.max(value, low) / low) / Math.log10(high / low) * 100).toFixed(2);
  const ticks = [0.1, 1, 10, 100, 1000, 10000];
  return `
<table class="strips">
<thead><tr><th scope="col">Tool</th><td><div class="lane axis">${each(ticks, tick => `<span style="left:${left(tick)}%">${number(tick)}${tick === high ? ' ms' : ''}</span>`)}</div></td>
<th scope="col">Median</th><th scope="col">Range</th></tr></thead>
${each(browser.pages, page => `<tbody style="--ticks:${ticks.length - 1}">
<tr class="group"><th scope="rowgroup" colspan="4">${title(page.id)}</th></tr>
${each(page.runs[0].calls.filter(call => call.kind === 'works'), first => {
    const at = page.runs[0].calls.indexOf(first);
    const values = page.runs.map(run => run.calls[at].entries[0].duration);
    const input = Object.values(first.input).find(value => typeof value === 'string');
    const twice = page.runs[0].calls.filter(call => call.kind === 'works' && call.tool === first.tool).length > 1;
    return `<tr><th scope="row"><code>${first.tool}</code>${twice ? ` “${escape(input)}”` : ''}</th><td><div class="lane">${values.map(value =>
      `<span class="dot" style="left:${left(value)}%" data-tip="${escape(`${first.tool}: ${ms(value)}`)}"></span>`).join('')}</div></td>`
      + `<td>${ms(median(values))}</td><td>${number(Math.min(...values))} to ${number(Math.max(...values))}</td></tr>`;
  })}
</tbody>`)}
</table>`;
}

// The first words of a reply, without its wrapping.
function words(reply) {
  let text = reply;
  try {
    text = JSON.parse(reply);
  } catch {
    text = reply.match(/"text":"((?:[^"\\]|\\.)*)/)?.[1].replace(/\\n/g, ' ').replace(/\\+"/g, '"') ?? reply;
  }
  if (typeof text === 'object') text = text?.content?.[0]?.text ?? text?.error ?? JSON.stringify(text);
  // "HTTP 404 {"code":…,"message":"No public post …"}"
  text = text.replace(/^(HTTP \d+)\s*\{.*"message":"([^"]*).*$/s, '$1: $2').replace(/^(HTTP \d+)\s*\{\}$/, '$1');
  text = text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 96 ? `${text.slice(0, 95).trimEnd()}…` : text;
}

function refusals() {
  return `
<table class="refusals">
<thead><tr><th scope="col">Call</th><th scope="col">What the tool answered</th><th scope="col">Entry</th></tr></thead>
${each(browser.pages, page => `<tbody>
<tr class="group"><th scope="rowgroup" colspan="3">${title(page.id)}</th></tr>
${each(page.runs[0].calls.filter(call => call.kind === 'fails'), call =>
    `<tr><th scope="row"><code>${call.tool}</code>${call.matchesSchema ? '' : '<small>doesn’t match its schema</small>'}</th><td>${call.agent.status === 'Error' ? '<i>the function threw</i>' : escape(words(call.agent.reply))}</td><td><code>${call.entries[0].status}</code></td></tr>`)}
</tbody>`)}
</table>`;
}

function brokenSteps(which) {
  return each(broken[which], ({ broken: step, noticedBy }) =>
    `<tr><td>${escape(step)}</td><td>${noticedBy.length}</td></tr>`);
}

// The text below says these things, so the page isn't written if they stop being true.
function check(claim, holds) {
  if (!holds) throw new Error(`The page says "${claim}", but the results don't`);
}
const [patched, scripted, stock] = ['browser', 'script', 'stock'].map(id => tests.find(test => test.id === id));
const sameSteps = (list, results) => JSON.stringify(list.map(({ id }) => id)) === JSON.stringify(results.map(({ id }) => id));
check('I measured the browser that has the entry', browser.entriesFrom === 'browser' && patched.version === browser.browser);
check('I measured the script', script.entriesFrom === 'dist/tool-call.js' && scripted.version === script.browser);
check('Chrome Canary alone is the same Canary', stock.version === scripted.version);
check('All versions ran the same tests', tests.every(test => test.results.length === patched.results.length));
check('I broke every step', sameSteps(list('chromium-broken-steps'), broken.browser) && sameSteps(list('broken-steps'), broken.script));
for (const { summary } of [browser, script]) {
  check('Every call got one entry, with the right name', summary.sameNameAndOneEntry === summary.calls);
  check('Event Timing recorded no call', summary.eventEntries + summary.firstInputEntries + summary.interactions === 0);
  check('A page that is left during a call gets no entry', summary.leftWithEntry === 0);
}
// Every long animation frame, with the last call that had ended before it.
const frames = [...browser.pages, ...script.pages].flatMap(({ id, runs }) => runs.flatMap(run => run.others['long-animation-frame'].map(frame => {
  const call = run.calls.findLast(call => endOf(call.entries[0]) <= frame.startTime);
  return { ...frame, site: id, tool: call?.tool, after: call && frame.startTime - endOf(call.entries[0]) };
})));
check('None of the calls did 50 ms of work', [...runs(browser), ...runs(script)].every(({ calls, others }) =>
  !Object.values(others).flat().some(entry => calls.some(({ entries: [call] }) => entry.startTime <= endOf(call) && endOf(entry) >= call.startTime))));
check('Two long animation frames came after searchFlights, and one of them before the caller read the clock again',
  frames.length === 2 && frames.every(({ site, tool }) => site === 'flight search' && tool === 'searchFlights')
  && browser.summary.longAnimationFrames + script.summary.longAnimationFrames === 1 && browser.summary.longTasks + script.summary.longTasks === 0);
check('The browser keeps the entries for a late observer', ['Before', 'After'].every(when => browser.summary.late[`entries${when}`] === browser.summary.late[`calls${when}`]));
check('The script misses everything if it loads late', script.summary.late.entriesBefore + script.summary.late.entriesAfter === 0);

const all = totals();
const s = browser.summary;
const both = key => browser.summary[key] + script.summary[key];
const failures = browser.pages.flatMap(page => page.runs[0].calls).filter(call => call.kind === 'fails');
const asSuccess = failures.filter(call => call.entries[0].status === 'success');
const cancelled = [...runs(browser), ...runs(script)].map(run => run.cancelled).filter(Boolean);
const waits = runs(browser).flatMap(run => run.calls).map(call => call.agent.ms - call.entries[0].duration);
const missed = [...broken.browser, ...broken.script].filter(step => !step.noticedBy.length);
const testRow = (name, { pass, unsupported, fail }) => `<tr><th scope="row">${name}</th><td>${pass}</td><td>${unsupported}</td><td>${fail}</td></tr>`;

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>What a tool-call entry records on five public sites</title>
<meta name="description" content="Measurements for the first draft of Agent Interaction Measurement.">
<link rel="icon" href="data:,">
<link rel="stylesheet" href="./style.css">
</head>
<body>
<header><a href="../">Agent Interaction Timing</a></header>
<main>
<h1>${number(all.calls)} tool calls on five public sites. Only <span>tool-call</span> entries saw them.</h1>
<p class="lead">With <a href="https://webmachinelearning.github.io/webmcp/">WebMCP</a>, a page offers functions to AI agents and calls them tools. <a href="${DRAFT}">My first draft</a> for <a href="https://github.com/WICG/agent-interaction-measurement">Agent Interaction Measurement</a> gives a finished call to a tool that a script registered an entry in the performance timeline. I added that entry to Chromium and called the tools of five public sites from outside the page, the way an agent does. This is what it shows, next to what a site can measure today.</p>

<section class="figure" aria-label="One round on each site">
<fieldset>
<legend>Site</legend>
${each(browser.pages, ({ id }, i) => `<label><input type="radio" name="site" value="${i}"${i ? '' : ' checked'}> ${title(id)}</label>`)}
</fieldset>
<div class="scroll">
${each(browser.pages, (page, i) => `<div class="site" data-site="${i}">${waterfall(page)}</div>`)}
</div>
</section>

<h2>What each entry type recorded</h2>
<p>I ran ${browser.runs} rounds with the entry built into Chromium and ${script.runs} with a script that adds it to an unchanged browser. Every call got one entry, with the right name.</p>
${all.table}
<p>Event Timing and INP start from an input event, and a tool call has none. Long animation frames and long tasks need 50 ms of work on the main thread, and none of these calls did that much. On the flight search, two long animation frames of ${frames.map(frame => number(frame.duration)).join(' and ')} ms began ${frames.map(frame => number(frame.after)).join(' and ')} ms after <code>searchFlights</code> had finished. The table has the one that began before the caller’s next step.</p>

<h2>How long each tool took</h2>
<p>One dot is one call, measured by Chromium. The caller’s own clock agrees: it waited a median of ${ms(median(waits))} longer than the entry says, which is the way there and back.</p>
<div class="scroll">${durations()}</div>

<h2>A refusal can end as a success</h2>
<p>I also sent each site input that its tools can’t use. The draft reports <code>success</code> when the tool’s function returns a value, and most tools return their error message. So ${asSuccess.length} of these ${failures.length} calls are successes. In ${failures.filter(call => call.agent.isError).length} of them the value says <code>isError: true</code>, the way MCP servers do, but a browser can’t rely on that. The draft asks the group whether a name such as <code>completed</code> would be clearer.</p>
<div class="scroll">${refusals()}</div>

<h2>Cancelled calls, closed pages and late scripts</h2>
<table class="numbers three">
<thead><tr><th scope="col">What happened</th><th scope="col">Entry in Chromium</th><th scope="col">Script</th></tr></thead>
<tbody>
<tr><th scope="row">The caller cancelled the call after 60 ms</th><td>${s.cancelledWithStatus} of ${s.cancelled}</td><td>${script.summary.cancelledWithStatus} of ${script.summary.cancelled}</td></tr>
<tr><th scope="row">The page was left during the call</th><td>${s.leftWithEntry} of ${s.leftDuringCall}</td><td>${script.summary.leftWithEntry} of ${script.summary.leftDuringCall}</td></tr>
<tr><th scope="row">The monitoring script loaded after the calls</th><td>${s.late.entriesBefore} of ${s.late.callsBefore}</td><td>${script.summary.late.entriesBefore} of ${script.summary.late.callsBefore}</td></tr>
<tr><th scope="row">The next calls on that page</th><td>${s.late.entriesAfter} of ${s.late.callsAfter}</td><td>${script.summary.late.entriesAfter} of ${script.summary.late.callsAfter}</td></tr>
</tbody>
</table>
<p>The entry of a cancelled call says how long the caller waited, not when the work stopped. In ${cancelled.filter(call => call.requestsAfterCancel.length).length} of ${cancelled.length} cancelled calls the page went on loading, for a median of ${ms(median(cancelled.filter(call => call.requestsAfterCancel.length).map(call => Math.max(...call.requestsAfterCancel.map(request => request.ms)))))}.</p>
<p>A page that is left during a call gets no entry in either version. That’s an open question in the draft.</p>
<p>A script has to wrap the tools before the page registers them, so it misses everything if it loads late. The browser keeps the first 150 entries for an observer that starts later.</p>

<h2>The tests</h2>
<p>The draft comes with ${patched.pass + patched.unsupported + patched.fail} subtests in ${tests[0].files} files, written as <a href="https://web-platform-tests.org/">web platform tests</a>.</p>
<table class="numbers">
<thead><tr><th scope="col">Version</th><th scope="col">Pass</th><th scope="col">Can’t say</th><th scope="col">Fail</th></tr></thead>
<tbody>
${testRow('Chromium with the entry', patched)}
${testRow('Chrome Canary with the script', scripted)}
${testRow('Chrome Canary alone', stock)}
</tbody>
</table>
<p>A script can’t know who made a call (${scripted.unsupported} subtests), and it never hears of input that the browser couldn’t read (${scripted.fail}).</p>
<p>To see whether the tests notice a mistake, I broke one step at a time: ${broken.browser.length} ways in Chromium and ${broken.script.length} in the script. The tests noticed ${missed.length ? `all but ${missed.length}` : 'every one'}.</p>
<details>
<summary>Every broken step</summary>
<table class="numbers steps">
<thead><tr><th scope="col">In Chromium</th><th scope="col">Subtests that noticed</th></tr></thead>
<tbody>${brokenSteps('browser')}</tbody>
<thead><tr><th scope="col">In the script</th><th scope="col">Subtests that noticed</th></tr></thead>
<tbody>${brokenSteps('script')}</tbody>
</table>
</details>

<h2>Run it</h2>
<p>This runs the tests in Chrome Canary with the script. It needs Git and Python 3, and downloads the browser.</p>
<pre><code>git clone https://github.com/adityareddy-dev/agent-interaction-timing
cd agent-interaction-timing
harness/tool-call/run-tests.sh script</code></pre>
<p>If you have your own build with the entry, pass it instead. It has to be 162.0.8220.0 or later, because the tests find tools with WebMCP’s <code>ToolSource</code>.</p>
<pre><code>harness/tool-call/run-tests.sh ~/chromium/src/out/Default/chrome ~/chromium/src/out/Default/chromedriver</code></pre>
<p>The tests call tools from a page. To check calls from a browser’s own agent or an extension, use <a href="./try/">a page with four tools to call by hand</a>.</p>
<ul class="links">
<li><a href="${REPOSITORY}/tree/main/harness/tool-call">The Chromium patch, the measurement and the broken steps</a></li>
<li><a href="${REPOSITORY}#tool-calls">The script</a></li>
<li><a href="${REPOSITORY}/tree/main/harness/tool-call/results">The data behind this page</a></li>
</ul>

<h2>How I measured</h2>
<ul>
<li>The caller is a small program that lists and calls tools through the DevTools protocol. There’s no AI model in it, so every round makes the same calls.</li>
<li>Both versions ran without a window on one Mac, on ${new Date(browser.measuredAt).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'America/Los_Angeles' })}. The script ran in Chrome ${script.browser} and the patch in Chromium ${browser.browser}.</li>
<li>Each round starts with a new profile. The click is a real input event on the page’s heading.</li>
<li>The calls only read, or change something that lives in the page until it closes.</li>
</ul>
</main>
<footer>Aditya Reddy</footer>
<div id="tip" role="presentation" hidden></div>
<script>
const tip = document.getElementById('tip');
addEventListener('pointerover', ({ target }) => {
  const text = target.dataset?.tip;
  tip.hidden = !text;
  if (!text) return;
  tip.textContent = text;
  const box = target.getBoundingClientRect();
  const left = Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, document.documentElement.clientWidth - tip.offsetWidth - 8);
  tip.style.left = Math.max(8, left) + scrollX + 'px';
  tip.style.top = box.top + scrollY - tip.offsetHeight - 8 + 'px';
});
</script>
</body>
</html>
`;

mkdirSync(file('../../docs/tool-call/'), { recursive: true });
writeFileSync(file('../../docs/tool-call/index.html'), page);
copyFileSync(file('../../packages/agent-interaction-timing/dist/tool-call.js'), file('../../docs/tool-call/tool-call.js'));
console.log(`docs/tool-call/index.html: ${number(all.calls)} calls, ${all.clicks} clicks, ${both('cancelled')} cancelled`);
