import assert from 'node:assert/strict';
import { isMain, round, withLab } from './lab-browser.mjs';

const html = `
<title>Read availability</title>
<button>Show stock</button>
<output></output>
<script>
  const seen = window.seen = [];
  const timings = window.timings = [];
  new PerformanceObserver(list => {
    for (const entry of list.getEntriesByName('click')) {
      timings.push({ interactionId: entry.interactionId, startTime: entry.startTime, duration: entry.duration });
    }
  }).observe({ type: 'event', durationThreshold: 16 });
  const button = document.querySelector('button');
  button.onclick = e => {
    const start = performance.now();
    document.querySelector('output').textContent = seen.length ? '17 units available' : 'Stock available';
    button.textContent = 'Show quantity';
    while (performance.now() - start < 35) {}
    seen.push({ visible: document.visibilityState, trusted: e.isTrusted, pageMs: start });
  };
</script>`;

const profiles = {
  attended: [['attended', 'agent'], ['attended', 'agent']],
  background: [['unattended', 'agent'], ['unattended', 'agent']],
  takeover: [['unattended', 'agent'], ['attended', 'person']],
  unreported: [null, null],
};

export function classify(signal) {
  return { attendance: signal?.[0] ?? 'unknown', actor: signal?.[1] ?? 'unknown',
    source: signal ? 'simulated host' : 'none' };
}

export function distribution(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const rank = p => ordered[Math.ceil(p * ordered.length) - 1] ?? null;
  return { count: values.length, p50Ms: rank(0.5), p90Ms: rank(0.9) };
}

export function groupByAttendance(steps) {
  return Object.fromEntries(['attended', 'unattended', 'unknown'].map(name =>
    [name, distribution(steps.filter(s => s.attendance === name).map(s => s.click.duration))]));
}

export function groupByStep(trials) {
  return [0, 1].map(i => groupByAttendance(trials.map(t => t.steps[i])));
}

export async function attendance(repeats = 10) {
  return withLab(html, {}, async (browser, origin) => {
    const trials = [];
    const order = Object.keys(profiles);
    for (let i = 0; i < repeats; i++) {
      for (const profile of order) {
        const page = await browser.newPage();
        try {
          await page.goto(origin + '/page');
          const steps = [];
          for (const [index, signal] of profiles[profile].entries()) {
            const label = classify(signal);
            const begin = performance.now();
            await page.getByRole('button', { name: index ? 'Show quantity' : 'Show stock' }).click();
            const hostActionMs = round(performance.now() - begin);
            await page.waitForFunction(i => window.timings.length > i, index, { timeout: 2000 });
            const data = await page.evaluate(i => ({
              page: window.seen[i], click: window.timings[i], output: document.querySelector('output').textContent,
            }), index);
            assert.equal(data.output, index ? '17 units available' : 'Stock available');
            assert.ok(data.page.trusted && data.click.interactionId > 0);
            steps.push({ index, ...label, hostActionMs, ...data });
          }
          trials.push({ profile, iteration: i + 1, steps });
        } finally {
          await page.close();
        }
      }
      order.push(order.shift());
    }
    const clickDurations = rows => distribution(rows.flatMap(row => row.steps.map(s => s.click.duration)));
    const byProfile = Object.fromEntries(order.map(p => [p, clickDurations(trials.filter(t => t.profile === p))]));
    const all = trials.flatMap(t => t.steps);
    const byAttendance = groupByAttendance(all);
    return { input: 'two automated clicks per page', fixtureWorkMsPerClick: 35,
      labelSource: 'simulated host or absent', percentile: 'nearest rank, Event Timing click duration',
      byProfile, byStep: groupByStep(trials), byAttendance, trials };
  });
}

if (isMain(import.meta.url)) console.log(JSON.stringify(await attendance(), null, 2));
