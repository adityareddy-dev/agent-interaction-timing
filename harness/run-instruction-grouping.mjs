import { setTimeout } from 'node:timers/promises';
import { isMain, withWebMcpPage } from './timing-browser.mjs';

const call = (id, instructionId, name, atMs, doneAtMs) =>
  ({ id, instructionId, name, atMs, doneAtMs });

const scenarios = [
  {
    name: 'spaced-sequential',
    calls: [
      call('edit-1', 'A', 'create', 0, 10),
      call('edit-2', 'A', 'update', 30, 45),
      call('edit-3', 'B', 'create', 240, 250),
      call('edit-4', 'B', 'update', 270, 285),
    ],
  },
  {
    name: 'tight-sequential',
    calls: [
      call('edit-1', 'A', 'create', 0, 10),
      call('edit-2', 'A', 'create', 20, 30),
      call('edit-3', 'B', 'update', 40, 50),
      call('edit-4', 'B', 'update', 60, 70),
    ],
  },
  {
    name: 'overlap',
    calls: [
      call('edit-1', 'A', 'create', 0, 110),
      call('edit-2', 'B', 'create', 20, 65),
      call('edit-3', 'A', 'update', 40, 85),
      call('edit-4', 'B', 'update', 60, 75),
    ],
  },
  {
    name: 'reused-name',
    calls: [
      call('edit-1', 'A', 'update', 0, 5),
      call('edit-2', 'A', 'update', 250, 255),
      call('edit-3', 'B', 'update', 270, 275),
      call('edit-4', 'B', 'update', 290, 295),
    ],
  },
  {
    name: 'user-interruption',
    manualAtMs: 110,
    calls: [
      call('edit-1', 'A', 'create', 0, 20),
      call('edit-2', 'A', 'update', 40, 160),
      call('edit-3', 'B', 'create', 180, 190),
      call('edit-4', 'B', 'update', 205, 220),
    ],
  },
];

const editorPage = `
<title>WebMCP editor instruction grouping</title>
<button type="button">Add manual edit</button>
<ul aria-label="Editor items"></ul>
<script>
  const modelContext = document.modelContext || navigator.modelContext;
  if (!modelContext) throw new Error('The WebMCP API is unavailable');
  const editor = document.querySelector('ul');
  const snapshot = () => Array.from(editor.children, item => item.textContent);
  const append = id => {
    const item = document.createElement('li');
    item.textContent = id;
    editor.append(item);
  };
  const pending = new Map();
  const timeline = [];
  document.querySelector('button').onclick = event => {
    append('manual-edit');
    timeline.push({ event: 'manual-edit', isTrusted: event.isTrusted, pageAtMs: performance.now() });
  };
  for (const name of ['create', 'update']) {
    modelContext.registerTool({
      name,
      description: 'Apply one editor edit',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      async execute({ id }) {
        timeline.push({ event: 'callback-started', id, name, pageAtMs: performance.now() });
        await new Promise(resolve => pending.set(id, resolve));
        pending.delete(id);
        append(id);
        timeline.push({ event: 'callback-fulfilled', id, name, pageAtMs: performance.now() });
        return { id };
      },
    });
  }
  window.editorFixture = {
    pending,
    timeline,
    reset() {
      editor.replaceChildren();
      timeline.length = 0;
    },
    undo(groups) {
      const original = Array.from(editor.children);
      return Object.fromEntries(Object.entries(groups).map(([strategy, ids]) => {
        editor.replaceChildren(...original);
        for (const item of original) {
          if (ids.includes(item.textContent)) item.remove();
        }
        const remaining = snapshot();
        editor.replaceChildren(...original);
        return [strategy, remaining];
      }));
    },
    snapshot,
  };
</script>
`;

function selectGroup(calls, key) {
  return calls.filter(row => row[key] === calls[0][key]).map(row => row.id);
}

function comparePairs(calls, key) {
  const comparison = { matches: 0, separate: 0, falseMatches: [], missedMatches: [] };
  for (const [index, a] of calls.entries()) {
    for (const b of calls.slice(index + 1)) {
      if (a.instructionId === b.instructionId) {
        if (a[key] === b[key]) comparison.matches++;
        else comparison.missedMatches.push([a.id, b.id]);
      } else if (a[key] === b[key]) {
        comparison.falseMatches.push([a.id, b.id]);
      } else {
        comparison.separate++;
      }
    }
  }
  return comparison;
}

export function evaluateGrouping(calls, windowMs) {
  if (!Number.isFinite(windowMs) || windowMs < 0) {
    throw new RangeError('A finite, nonnegative time window is required');
  }

  let window = 0;
  let lastAtMs = -Infinity;
  const rows = [...calls].sort((a, b) => a.atMs - b.atMs).map(call => {
    if (call.atMs - lastAtMs > windowMs) window++;
    lastAtMs = call.atMs;
    return { ...call, time: window, timeAndName: `${window}:${call.name}` };
  });

  return Object.fromEntries(['time', 'name', 'timeAndName', 'instructionId'].map(key => [
    key,
    { ...comparePairs(rows, key), undo: selectGroup(rows, key) },
  ]));
}

export async function runInstructionGrouping(windowsMs = [25, 100, 300]) {
  return withWebMcpPage(editorPage, async ({ page, start, finish, chrome }) => {
    const results = [];
    for (const scenario of scenarios) {
      await page.evaluate(() => window.editorFixture.reset());
      const events = scenario.calls.flatMap(call => [
        { event: 'dispatch', logicalAtMs: call.atMs, call },
        { event: 'finish', logicalAtMs: call.doneAtMs, call },
      ]);
      if (scenario.manualAtMs !== undefined) {
        events.push({ event: 'manual-edit', logicalAtMs: scenario.manualAtMs });
      }
      events.sort((a, b) => a.logicalAtMs - b.logicalAtMs);
      const invocations = new Map();
      const hostTimeline = [];
      const scenarioStartMs = performance.now();
      for (const { event, logicalAtMs, call } of events) {
        const remainingMs = scenarioStartMs + logicalAtMs - performance.now();
        if (remainingMs > 0) await setTimeout(remainingMs);
        if (event === 'dispatch') {
          invocations.set(call.id, await start(call.name, { id: call.id }));
          await page.waitForFunction(id => window.editorFixture.pending.has(id), call.id, { timeout: 5000 });
        } else if (event === 'finish') {
          await page.evaluate(id => window.editorFixture.pending.get(id)(), call.id);
          const trace = await finish(invocations.get(call.id));
          hostTimeline.push({ logicalAtMs, id: call.id, instructionId: call.instructionId, ...trace });
        } else {
          await page.getByRole('button', { name: 'Add manual edit' }).click({ timeout: 5000 });
        }
      }

      const { beforeUndo, pageTimeline } = await page.evaluate(() => ({
        beforeUndo: window.editorFixture.snapshot(),
        pageTimeline: window.editorFixture.timeline,
      }));
      const observedStartTimes = new Map(pageTimeline
        .filter(row => row.event === 'callback-started')
        .map(row => [row.id, row.pageAtMs]));
      const observedCalls = scenario.calls.map(call => ({ ...call, atMs: observedStartTimes.get(call.id) }));
      const windows = [];
      for (const windowMs of windowsMs) {
        const grouping = evaluateGrouping(scenario.calls, windowMs);
        const undo = Object.fromEntries(Object.entries(grouping).map(([key, value]) => [key, value.undo]));
        const afterUndo = await page.evaluate(groups => window.editorFixture.undo(groups), undo);
        windows.push({ windowMs, grouping, afterUndo, observedGrouping: evaluateGrouping(observedCalls, windowMs) });
      }
      results.push({ ...scenario, hostTimeline, pageTimeline, beforeUndo, windows });
    }
    return { chrome, results };
  });
}

if (isMain(import.meta.url)) {
  const windows = process.argv.slice(2).map(Number);
  console.log(JSON.stringify(await runInstructionGrouping(windows.length ? windows : undefined), null, 2));
}
