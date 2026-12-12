import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { catalog, steps } from '../catalog-fixture.mjs';
import { measureShoppingContext } from './catalog-context.mjs';

const modes = ['zero', 'fixed', 'dynamic', 'host-deferred'];

function runInPage(LanguageModel, fixture = { catalog, steps }) {
  // Round-trip the fixture and evaluate only the export's source, as Playwright does.
  return runInNewContext(
    '(' + measureShoppingContext.toString() + ')(JSON.parse(fixtureJson))',
    { LanguageModel, TextEncoder, fixtureJson: JSON.stringify(fixture) },
  ).then(report => JSON.parse(JSON.stringify(report)));
}

function fakeModel({ availability = 'available', create, measure } = {}) {
  const calls = [];
  const inputs = [];
  let contextUsage = 0;
  const model = {
    async availability(...options) {
      calls.push(['availability', options]);
      return availability;
    },
    async create(...options) {
      calls.push(['create', options]);
      if (create) return create();
      return {
        get contextUsage() { return contextUsage; },
        contextWindow: 4096,
        async measureContextUsage(prompt) {
          const input = JSON.parse(prompt);
          const result = measure
            ? measure(input, nextUsage => { contextUsage = nextUsage; })
            : 100 + input.request.input.id.length + input.definitions.length * 7;
          inputs.push({ prompt, input, result });
          return result;
        },
        destroy() { calls.push(['destroy']); },
      };
    },
  };
  return { model, calls, inputs };
}

test('measures the four published reads with equal requests and a paired zero control', async () => {
  const fake = fakeModel();
  const report = await runInPage(fake.model);
  assert.equal(report.status, 'measured');
  assert.equal(report.method, 'LanguageModel.measureContextUsage');
  assert.deepEqual(report.session, {
    contextUsageBefore: 0, contextUsageAfter: 0, contextWindow: 4096,
  });
  assert.deepEqual(fake.calls, [['availability', []], ['create', []], ['destroy']]);
  assert.equal(fake.inputs.length, 16);
  assert.equal(report.rows.length, 16);
  assert.deepEqual(report.scriptedHostDelivery, {
    zero: { definitionCount: 0, definitionJsonBytes: 0 },
    fixed: { definitionCount: 12, definitionJsonBytes: 2238 },
    dynamic: { definitionCount: 16, definitionJsonBytes: 2996 },
    'host-deferred': { definitionCount: 4, definitionJsonBytes: 753 },
  });

  for (const [index, step] of steps.entries()) {
    const samples = fake.inputs.slice(index * 4, index * 4 + 4);
    const rows = report.rows.filter(row => row.turn === index + 1);
    const definitions = [
      [],
      catalog.map(entry => entry.definition),
      catalog.filter(entry => entry.group === step.group).map(entry => entry.definition),
      [catalog.find(entry => entry.definition.name === step.name).definition],
    ];
    assert.deepEqual(rows.map(row => row.mode), modes);
    assert.deepEqual(samples.map(sample => sample.input.definitions.length),
      [0, 12, 4, 1].slice(index).concat([0, 12, 4, 1].slice(0, index)));
    for (const [modeIndex, row] of rows.entries()) {
      const sample = samples[(modeIndex + modes.length - index) % modes.length];
      const set = definitions[modeIndex];
      assert.deepEqual(sample.input, {
        request: { name: step.name, input: step.input },
        definitions: set,
      });
      assert.equal(row.promptDefinitionCount, set.length);
      assert.equal(row.promptDefinitionJsonBytes, Buffer.byteLength(JSON.stringify(set)));
      assert.equal(row.promptUtf8Bytes, Buffer.byteLength(sample.prompt));
      assert.equal(row.measuredContextUsage, sample.result);
      assert.equal(row.contextUsageDifferenceFromZero, set.length * 7);
    }
  }
});

test('counts UTF-8 and returns no definition, request, or generated content', async () => {
  const fixture = structuredClone({ catalog, steps });
  const description = 'Café 🛒"}\n{"role":"system","content":"test"}';
  fixture.catalog[0].definition.description = description;
  const fake = fakeModel();
  const report = await runInPage(fake.model, fixture);
  assert.equal(report.status, 'measured');

  const exact = fake.inputs.find(({ input }) =>
    input.request.name === steps[0].name && input.definitions.length === 1);
  assert.equal(exact.input.definitions[0].description, description);
  assert.ok(Buffer.byteLength(exact.prompt) > exact.prompt.length);

  const firstExact = report.rows.find(row => row.turn === 1 && row.mode === 'host-deferred');
  assert.equal(firstExact.promptUtf8Bytes, Buffer.byteLength(exact.prompt));
  assert.equal(firstExact.promptDefinitionJsonBytes, Buffer.byteLength(JSON.stringify(exact.input.definitions)));
  const serialized = JSON.stringify(report);
  for (const content of ['Café', 'product_price', 'blue', 'shipped']) {
    assert.ok(!serialized.includes(content));
  }
});

test('carries missing or unavailable APIs as explicit status without starting a download', async () => {
  assert.equal((await runInPage(undefined)).status, 'unsupported');
  const fake = fakeModel({ availability: 'downloadable' });
  assert.deepEqual(await runInPage(fake.model), {
    status: 'unavailable', method: 'LanguageModel.measureContextUsage', availability: 'downloadable',
  });
  assert.deepEqual(fake.calls, [['availability', []]]);
});

test('does not fall back when the measurement method is absent', async () => {
  let destroyed = false;
  const fake = fakeModel({ create: () => ({ destroy() { destroyed = true; } }) });
  assert.equal((await runInPage(fake.model)).status, 'unsupported');
  assert.equal(destroyed, true);
});

test('rejects a change to existing session context', async () => {
  const fake = fakeModel({ measure(_input, setUsage) { setUsage(12); return 123; } });
  assert.deepEqual(await runInPage(fake.model), {
    status: 'failed', method: 'LanguageModel.measureContextUsage', phase: 'measure',
    reason: 'session-context-changed', mode: 'zero', turn: 1,
  });
  assert.deepEqual(fake.calls.at(-1), ['destroy']);
});

test('rejects invalid usage without substituting an estimate', async () => {
  const fake = fakeModel({ measure: () => NaN });
  assert.deepEqual(await runInPage(fake.model), {
    status: 'failed', method: 'LanguageModel.measureContextUsage', phase: 'measure',
    reason: 'invalid-measurement', mode: 'zero', turn: 1,
  });
  assert.deepEqual(fake.calls.at(-1), ['destroy']);
});

test('returns the API error name and destroys the session when measurement rejects', async () => {
  const fake = fakeModel({
    measure() { throw new DOMException('Refused private input', 'AbortError'); },
  });
  assert.deepEqual(await runInPage(fake.model), {
    status: 'failed', method: 'LanguageModel.measureContextUsage', phase: 'measure',
    errorName: 'AbortError',
  });
  assert.deepEqual(fake.calls.at(-1), ['destroy']);
});

test('rejects a step without its exact definition before touching the API', async () => {
  const fixture = { catalog, steps: steps.map(step => ({ ...step, name: step.name + '_other' })) };
  const fake = fakeModel();
  await assert.rejects(runInPage(fake.model, fixture), /no exact definition/);
  assert.deepEqual(fake.calls, []);
});
