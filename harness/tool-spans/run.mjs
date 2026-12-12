import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { cdpConsumer, configFromArgs, isMain, round, waitUntil, withLab } from '../lab-browser.mjs';
import { verifyReplay } from './verify.mjs';

const repeatCount = 5;
const bodyMs = 40;
const betweenRegistrationsMs = 35;
const one = [{ slot: 'a', id: 'call-a', turnIndex: 1 }];
const both = [...one, { slot: 'b', id: 'call-b', turnIndex: 2 }];
const duplicate = [...one, { slot: 'b', id: 'call-a', turnIndex: 2 }];
const cases = [
  { name: 'direct', calls: [], replies: [], waits: [0, 0] },
  { name: 'matched', calls: one, replies: ['call-a'], waits: [20, 20] },
  { name: 'extra-before', calls: one, replies: ['call-a'], waits: [100, 20] },
  { name: 'extra-after', calls: one, replies: ['call-a'], waits: [20, 100] },
  { name: 'unknown-id', calls: one, replies: ['unknown'], waits: [20, 20] },
  { name: 'missing-id', calls: one, replies: [null], waits: [20, 20] },
  { name: 'reordered-unique-ids', calls: both, replies: ['call-b', 'call-a'], waits: [20, 20] },
  { name: 'reordered-duplicate-id', calls: duplicate, replies: ['call-a', 'call-a'], waits: [20, 20] },
];

async function clockSample(page) {
  const hostBeforeMs = performance.now();
  const pageClock = await page.evaluate(() => ({
    originEpochMs: performance.timeOrigin,
    sampleMs: performance.now(),
  }));
  const hostAfterMs = performance.now();
  const sampleEpochMs = pageClock.originEpochMs + pageClock.sampleMs;
  return {
    hostOriginEpochMs: performance.timeOrigin,
    pageOriginEpochMs: pageClock.originEpochMs,
    pageMinusHostEpochOffsetBoundsMs: [
      round(sampleEpochMs - (performance.timeOrigin + hostAfterMs)),
      round(sampleEpochMs - (performance.timeOrigin + hostBeforeMs)),
    ],
  };
}

async function invoke(page, host, toolName, slot) {
  const input = await page.evaluate(
    ({ slot, bodyMs }) => adi112.cdpInput(slot, bodyMs), { slot, bodyMs },
  );
  const call = await host.invoke(toolName, input);
  const completed = await waitUntil(() => host.responded(call.invocationId), 5000);
  assert.equal(completed?.data.status, 'Completed', 'CDP tool invocation did not complete');
  const output = completed.data.output;
  const result = output?.content?.[0]?.type === 'text'
    ? JSON.parse(output.content[0].text)
    : output;
  assert.ok(await page.evaluate(result => adi112.hasExpectedResponse(result), result),
    `Unexpected CDP response shape: ${Object.keys(output ?? {}).join(', ')}`);
  return result;
}

async function measure(page, host, toolName, { name, calls, replies, waits }) {
  const [beforeMs, afterMs] = waits;
  const startEventIndex = host.events.length;
  const registrations = [];
  const delivery = [];
  await page.evaluate(hasSdkTraffic => adi112.initialize(hasSdkTraffic), calls.length > 0);
  if (calls.length === 0) {
    assert.ok(await page.evaluate(bodyMs => adi112.direct('a', bodyMs), bodyMs));
  } else {
    for (const call of calls) {
      if (registrations.length) await sleep(betweenRegistrationsMs);
      const runnableMs = await page.evaluate(call => adi112.register(call), { ...call, bodyMs });
      registrations.push({ ...call, runnableMs });
    }
    await sleep(beforeMs);
    const outcomes = [];
    for (const { slot } of calls) {
      outcomes.push({ slot, result: await invoke(page, host, toolName, slot) });
    }
    await sleep(afterMs);
    // Track the fixture slot separately from the IDs visible to the SDK.
    const inputs = outcomes.reverse().map((outcome, index) => ({ ...outcome, id: replies[index] }));
    delivery.push(...inputs.map(({ slot, id }) => ({ slot, id })));
    await page.evaluate(batch => adi112.consume(batch), inputs.map(({ id, result }) => ({ id, result })));
  }

  const browser = await page.evaluate(() => adi112.collect());
  const events = host.events.slice(startEventIndex);
  return {
    name, waits, registrations, delivery, ...browser,
    cdpInvocations: events.filter(event => event.event === 'toolInvoked').length,
    cdpCompleted: events.filter(event => event.event === 'toolResponded' && event.data.status === 'Completed').length,
  };
}

export async function replay(config) {
  const bundle = await readFile(new URL('.build/browser.js', import.meta.url), 'utf8');
  return withLab('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'">', config, async (browser, origin) => {
    const browserErrors = [];
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await page.route('**/*', route => new URL(route.request().url()).origin === origin
        ? route.continue() : route.abort());
      page.on('pageerror', error => browserErrors.push(error.name));
      const host = await cdpConsumer(page);
      assert.equal(host.unavailable, null);
      await page.goto(`${origin}/page`);
      await page.addScriptTag({ content: bundle });

      const { versions, toolName } = await page.evaluate(() => ({
        versions: adi112.versions, toolName: adi112.toolName,
      }));
      assert.ok(await waitUntil(() => host.names().includes(toolName), 5000));
      const clocks = await clockSample(page);
      const rows = [];
      // Alternate order across repeats to spread warmup and scheduling effects.
      for (let repeat = 0; repeat < repeatCount; repeat++) {
        const orderedCases = repeat % 2 ? cases.toReversed() : cases;
        for (const scenario of orderedCases) {
          rows.push({ repeat: repeat + 1, ...await measure(page, host, toolName, scenario) });
        }
      }
      assert.deepEqual(browserErrors, []);
      return { versions, clocks, repeatCount, bodyMs, betweenRegistrationsMs, rows };
    } finally {
      await page.close();
    }
  });
}

function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const lowerMiddle = sorted[Math.floor((sorted.length - 1) / 2)];
  const upperMiddle = sorted[Math.floor(sorted.length / 2)];
  return {
    min: round(sorted[0]),
    median: round((lowerMiddle + upperMiddle) / 2),
    max: round(sorted.at(-1)),
  };
}

function summarize(result, verdict) {
  const { rows, ...meta } = result;
  return {
    ...meta,
    counts: verdict.counts,
    rows,
    cases: Object.fromEntries(cases.map(({ name, waits }) => {
      const runs = rows.filter(run => run.name === name);
      const offsets = verdict.offsets.filter(row => row.name === name);
      return [name, {
        runCount: runs.length,
        configuredBeforeMs: waits[0],
        configuredAfterMs: waits[1],
        callbackMs: distribution(runs.flatMap(run => run.callbackRows.map(row => row.endedAtMs - row.startedAtMs))),
        ...(offsets.length > 0 && {
          spanMs: distribution(offsets.map(row => row.spanMs)),
          startLeadMs: distribution(offsets.map(row => row.startLeadMs)),
          endLagMs: distribution(offsets.map(row => row.endLagMs)),
          durationDeltaMs: distribution(offsets.map(row => row.spanMs - row.callbackMs)),
        }),
      }];
    })),
  };
}

if (isMain(import.meta.url)) {
  const result = await replay(configFromArgs());
  console.log(JSON.stringify(summarize(result, verifyReplay(result)), null, 2));
}
