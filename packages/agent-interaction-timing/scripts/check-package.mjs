// Run the installed package outside the checkout. Self-references in the
// repository alone would pass even if npm omitted a file from the tarball.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'agent-interaction-timing-'));
const run = (args, cwd = dir) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
const npm = process.env.npm_execpath;
try {
  const [pack] = JSON.parse(run([npm, 'pack', '--json', '--pack-destination', dir], process.cwd()));
  const files = pack.files.map(file => file.path);
  const root = 'packages/agent-interaction-timing';
  assert.deepEqual(files.sort(), [
    'LICENSE', 'README.md', 'CHANGELOG.md', 'CITATION.cff', 'package.json',
    root + '/dist/tool-call.js',
    ...['index', 'tool-call', 'faro-adapter'].flatMap(name =>
      ['mjs', 'd.mts'].map(ext => root + '/src/' + name + '.' + ext)),
  ].sort());

  writeFileSync(join(dir, 'package.json'), '{"private":true}');
  run([npm, 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', './' + pack.filename]);
  run(['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const name = 'agent-interaction-timing';
    const { AgentInteractionTiming, AgentVitalsInstrumentation } = await import(name);
    assert.equal(require(name).AgentInteractionTiming, AgentInteractionTiming);
    assert.equal(AgentVitalsInstrumentation, AgentInteractionTiming);
    const timing = new AgentInteractionTiming();
    const { attachFaroAdapter } = require(name + '/faro');
    assert.equal((await import(name + '/faro')).attachFaroAdapter, attachFaroAdapter);
    const { installToolCallTiming } = require(name + '/tool-call');
    assert.equal((await import(name + '/tool-call')).installToolCallTiming, installToolCallTiming);
    assert.equal(installToolCallTiming().installed, false);
    const values = [];
    const detach = attachFaroAdapter(timing, {
      pushMeasurement(m) { values.push(m.values); }, pushEvent() {},
    });
    timing.processEventTimingEntry({ name: 'click', interactionId: 1, startTime: 1, duration: 24 });
    detach();
    assert.deepEqual(values, [{ unknown_inp_ms: 24 }]);
    await import(name + '/tool-call.js');
  `]);
  for (const file of ['consumer.mts', 'consumer.cts']) {
    copyFileSync(new URL('../test/types/' + file, import.meta.url), join(dir, file));
  }
  run([resolve('node_modules/typescript/bin/tsc'), '--strict', '--exactOptionalPropertyTypes',
    '--noUncheckedIndexedAccess', '--noEmit', '--module', 'NodeNext', '--target', 'ES2022',
    'consumer.mts', 'consumer.cts']);
  console.log(pack.filename, pack.size, 'bytes. Offline install, ESM, require(), Faro and TypeScript passed.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
