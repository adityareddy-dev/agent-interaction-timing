import assert from 'node:assert/strict';
import { isMain, withLab } from './lab-browser.mjs';

const schedules = {
  sync: { changes: 4, perTask: 1, queuedMicrotask: 1 },
  microtasks: { changes: 4, perTask: 1, queuedMicrotask: 4 },
  tasks: { changes: 4, perTask: 4, queuedMicrotask: 4 },
  attached: { changes: 4, perTask: 1, queuedMicrotask: 1 },
  detached: { changes: 4, perTask: 0, queuedMicrotask: 0 },
  afterFulfillment: { changes: 4, perTask: null, queuedMicrotask: null },
};

async function measure(schedule) {
  const framed = ['attached', 'detached', 'afterFulfillment'].includes(schedule);
  const frame = document.createElement('iframe');
  if (framed) {
    frame.srcdoc = '<title>Owner</title>';
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    document.body.append(frame);
    await loaded;
  }
  const owner = framed ? frame.contentDocument : document;
  const events = [];
  const registrations = [];
  const work = [];
  const host = document.modelContext;
  const surface = owner.modelContext;
  const names = async context => (await context.getTools()).map(tool => tool.name).sort();
  const observe = (target, context) => context.addEventListener('toolchange', () => {
    const event = { target, ms: performance.now(), names: null };
    events.push(event);
    names(context).then(list => { event.names = list; }, error => { event.error = error.name; });
  });
  observe('owner', surface);
  if (framed) observe('parent', host);
  for (let i = 0; i < 4; i++) {
    if (i && schedule === 'microtasks') await Promise.resolve();
    if (i && schedule === 'tasks') await new Promise(resolve => setTimeout(resolve, 0));
    const name = 'lookup_' + i;
    const row = { name, ms: performance.now(), state: 'pending' };
    registrations.push(row);
    work.push(Promise.resolve(surface.registerTool({
      name, description: 'Read item ' + i, inputSchema: { type: 'object', properties: {} },
      execute: () => ({ index: i }),
    })).then(() => { row.state = 'fulfilled'; }, error => { row.state = error.name; }));
  }
  if (schedule === 'afterFulfillment') await Promise.all(work);
  if (framed && schedule !== 'attached') frame.remove();
  const checkpoint = { ms: performance.now(), connected: !framed || frame.isConnected, eventsSeen: events.length };
  await new Promise(resolve => setTimeout(resolve, 150));
  const finalOwner = checkpoint.connected ? await names(surface) : null;
  const finalParent = framed ? await names(host) : null;
  return { schedule, registrations, checkpoint, events, finalOwner, finalParent };
}

export function runBursts(repetitions = 5) {
  return withLab('<body><h1>Changes</h1></body>', {}, async (browser, origin) => {
    const trials = [];
    for (const [schedule, model] of Object.entries(schedules)) {
      for (let iteration = 1; iteration <= repetitions; iteration++) {
        const page = await browser.newPage();
        try {
          await page.goto(origin + '/page');
          const row = await page.evaluate(measure, schedule);
          const ownerEvents = row.events.filter(e => e.target === 'owner');
          if (row.checkpoint.connected) {
            assert.deepEqual(row.finalOwner, row.registrations.map(r => r.name));
            assert.ok(row.registrations.every(r => r.state === 'fulfilled'));
          } else assert.deepEqual(row.finalParent, []);
          trials.push({ iteration, ...row, ownerNotifications: ownerEvents.length, model });
        } finally {
          await page.close();
        }
      }
    }
    return { observationMs: 150, trials };
  });
}

if (isMain(import.meta.url)) console.log(JSON.stringify(await runBursts(), null, 2));
