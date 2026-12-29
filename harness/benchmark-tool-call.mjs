// Compare the same sequence of page calls with and without the observer.
// Chrome 162+ with WebMCP v2, no network or site credentials.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLab, SURFACES } from '../packages/agent-interaction-timing/test/browser-lab.mjs';
import { isMain } from './lab-browser.mjs';

const plan = { pairs: 12, warmup: 32, calls: 256, sequence: ['lookup', 'empty', 'lookup', 'reject'] };

// Runs in a fresh document on each side of a pair.
async function measure({ enabled, warmup, calls, sequence }) {
  const { AgentInteractionTiming } = await import('/src/index.mjs');
  if (!window.toolManager || !window.ToolSource) throw new Error('This benchmark needs WebMCP v2');
  if (PerformanceObserver.supportedEntryTypes.includes('tool-call')) {
    throw new Error('The control needs a browser without native tool-call entries');
  }
  const timing = enabled ? new AgentInteractionTiming().start() : null;
  const callbacks = [];
  for (const name of new Set(sequence)) {
    await lab.register('toolManager', {
      name,
      execute({ id }) {
        callbacks.push(name);
        if (name === 'reject') throw new Error('fixture rejection');
        return { id, found: name === 'lookup' };
      },
    });
  }
  const source = new ToolSource(window);
  await lab.until(() => sequence.every(name => source.tools.some(t => t.name === name)));
  const tools = new Map(source.tools.map(t => [t.name, t]));
  const batch = async count => {
    for (let id = 0; id < count; ++id) {
      const name = sequence[id % sequence.length];
      const result = await lab.outcome(tools.get(name).execute({ id }));
      if (name === 'reject' ? !result.error : result.value?.id !== id || result.value.found !== (name === 'lookup')) {
        throw new Error('Unexpected result for ' + name + ' at ' + id);
      }
    }
  };
  await batch(warmup);
  if (timing) await lab.until(() => timing.toolCalls.size === warmup);
  callbacks.length = 0;
  const start = performance.now();
  await batch(calls);
  const elapsedMs = performance.now() - start;
  timing?.stop(); // Drain queued records outside the caller's measured interval.
  const records = timing?.records.filter(r => r.name === 'browser.agent.tool_call' ||
    r.name === 'browser.agent.tool_cancel').slice(warmup).map(({ attributes: a }) => ({
    name: a['browser.agent.tool.name'],
    status: a['browser.agent.tool.status'],
    actor: a['browser.interaction.actor'],
    caller: a['browser.agent.tool.caller'],
  }));
  return { elapsedMs, callbacks, records };
}

export function verifyBatch({ elapsedMs, callbacks, records }, enabled, { sequence, calls }) {
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs > 0, 'missing batch time');
  assert.equal(callbacks.length, calls);
  if (enabled) assert.equal(records.length, calls);
  for (const [id, name] of callbacks.entries()) {
    assert.equal(name, sequence[id % sequence.length], 'callback ' + id);
    if (enabled) {
      assert.deepEqual(records[id], {
        name, status: name === 'reject' ? 'error' : 'success', actor: 'unknown', caller: 'unknown',
      }, 'record ' + id);
    }
  }
  return elapsedMs;
}

export function median(values) {
  assert.ok(values.length);
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function benchmark() {
  const browser = await openLab(SURFACES.current);
  const pairs = [];
  try {
    for (let i = 0; i < plan.pairs; i++) {
      const order = i % 2 ? ['observed', 'control'] : ['control', 'observed'];
      const pair = { first: order[0] };
      for (const arm of order) {
        const enabled = arm === 'observed';
        const batch = await browser.run('/plain', measure, { ...plan, enabled });
        pair[arm + 'Ms'] = verifyBatch(batch, enabled, plan);
      }
      pair.deltaUsPerCall = 1000 * (pair.observedMs - pair.controlMs) / plan.calls;
      pairs.push(pair);
    }
  } finally {
    await browser.close();
  }
  return {
    browser: browser.version, flags: SURFACES.current, node: process.version,
    platform: process.platform, arch: process.arch, plan, pairs,
    verifiedRecords: pairs.length * plan.calls,
    medianDeltaUsPerCall: median(pairs.map(pair => pair.deltaUsPerCall)),
  };
}

const format = value => value.toFixed(2);
function markdown(report) {
  return [
    '# WebMCP callback timing', '',
    `Chrome ${report.browser} · Node ${report.node} · ${report.platform} ${report.arch}`, '',
    `${report.verifiedRecords} measured records matched callback names and statuses in order. Actor and caller stayed unknown.`,
    `Median paired change in caller time per call was ${format(report.medianDeltaUsPerCall)} µs.`, '',
    `Each fresh page ran ${plan.warmup} warmup calls and ${plan.calls} measured calls. Setup and final draining are excluded.`,
    'A negative difference means the observed batch finished sooner in that pair.', '',
    '| First arm | Control (ms) | Observed (ms) | Difference (µs/call) |',
    '| --- | ---: | ---: | ---: |',
    ...report.pairs.map(p =>
      `| ${p.first} | ${format(p.controlMs)} | ${format(p.observedMs)} | ${format(p.deltaUsPerCall)} |`),
    '',
  ].join('\n');
}

if (isMain(import.meta.url)) {
  if (!process.env.CHROME_BIN || process.argv.length > 3) {
    throw new Error('Usage: CHROME_BIN=/path/to/chrome npm run benchmark:tool-call -- [output-directory]');
  }
  const report = await benchmark();
  const output = process.argv[2];
  if (output) {
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'tool-call-benchmark.json'), JSON.stringify(report, null, 2) + '\n');
    writeFileSync(join(output, 'tool-call-benchmark.md'), markdown(report));
  }
  process.stdout.write(markdown(report));
}
