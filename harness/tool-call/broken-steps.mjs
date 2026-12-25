/**
 * Breaks one step of an implementation at a time and checks that the web platform tests notice.
 *
 *   node broken-steps.mjs /path/to/browser /path/to/chromedriver [--native] [--out file.json] [id...]
 *
 * Without --native it breaks dist/tool-call.js, with the edits in broken-steps.json. The browser needs
 * WebMCP, but not the entry. With --native it breaks Chromium, which has to be built with
 * chromium-broken-steps.patch on top of chromium.patch. Each broken version runs the whole suite, and
 * its results are compared with those of the working one.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: options, positionals: [browser, driver, ...only] } = parseArgs({
  allowPositionals: true,
  options: { native: { type: 'boolean', default: false }, out: { type: 'string' } },
});
const here = path => fileURLToPath(new URL(path, import.meta.url));
const original = readFileSync(here('../../packages/agent-interaction-timing/dist/tool-call.js'), 'utf8');
const steps = JSON.parse(readFileSync(here(options.native ? 'chromium-broken-steps.json' : 'broken-steps.json'), 'utf8'))
  .filter(({ id }) => !only.length || only.includes(id));

mkdirSync(here('work/broken'), { recursive: true });

// Returns the status of every subtest.
function run(id, script) {
  const report = here(`work/broken/${id}.json`);
  const args = [browser, driver, '--processes', '4', '--log-wptreport', report];
  const env = { ...process.env };
  if (options.native) {
    env.TOOL_CALL_BROKEN_STEP = id;
  } else {
    const file = here(`work/broken/${id}.js`);
    writeFileSync(file, script);
    args.push('--inject-script', file);
  }
  rmSync(report, { force: true }); // So that a run that can't start isn't compared with an old report.
  const { status } = spawnSync(here('run-tests.sh'), args, { env, stdio: ['ignore', 'ignore', 'inherit'] });
  if (status === null) throw new Error(`${id}: the tests did not run`);
  return new Map(JSON.parse(readFileSync(report, 'utf8')).results.flatMap(({ test, subtests }) =>
    subtests.map(({ name, status }) => [`${test.split('/').pop().split('.')[0]}: ${name}`, status])));
}

const clean = run('original', original);
let missed = 0;
for (const step of steps) {
  let script = original;
  for (const { find, replace } of step.edits ?? []) {
    if (script.split(find).length !== 2) throw new Error(`${step.id}: the text to replace isn't there once: ${find}`);
    script = script.replace(find, () => replace);
  }
  const broken = run(step.id, script);
  step.noticedBy = [...new Set([...clean.keys(), ...broken.keys()])].filter(name => clean.get(name) !== broken.get(name));
  delete step.edits;
  if (!step.noticedBy.length) missed++;
  console.log(`${step.noticedBy.length ? 'noticed' : 'MISSED '} ${step.broken}`);
  for (const name of step.noticedBy) console.log(`          ${name}`);
}
console.log(`${steps.length - missed} of ${steps.length} noticed`);
if (options.out) writeFileSync(options.out, `${JSON.stringify(steps, null, 1)}\n`);
process.exitCode = missed ? 1 : 0;
