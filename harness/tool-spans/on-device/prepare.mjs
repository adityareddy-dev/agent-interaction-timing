import assert from 'node:assert/strict';
import { copyFile, cp, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Only stage copies of the two installed components in a new, disposable directory.
const [destination, components, variant = 'native'] = process.argv.slice(2);
assert(destination && components && ['first', 'second', 'native'].includes(variant),
  'node prepare.mjs NEW_DIRECTORY COMPONENT_ROOT [native|first|second]');
const root = await realpath(components);
const parts = ['OptGuideOnDeviceModel/2025.8.8.1141', 'OptimizationGuideModelsManifest/1.20261108.2'];
const dest = path.resolve(await realpath(path.dirname(destination)), path.basename(destination));
assert(path.relative(root, dest).split(path.sep)[0] === '..' || path.parse(dest).root !== path.parse(root).root,
  'Use a working directory outside the component root');
for (const part of parts) {
  const source = path.join(root, part);
  assert((await lstat(source)).isDirectory() && (await realpath(source)) === source, 'Expected a component directory');
}
await mkdir(dest);
const lab = path.join(dest, 'harness', 'tool-spans');
await mkdir(lab, { recursive: true });
const stage = (file, target) => copyFile(fileURLToPath(new URL(file, import.meta.url)), target);
await stage('../../lab-browser.mjs', path.join(dest, 'harness', 'lab-browser.mjs'));
for (const file of ['build.mjs', 'package.json', 'package-lock.json']) {
  await stage('../' + file, path.join(lab, file));
}
await stage(variant + '.mjs', path.join(dest, 'run.mjs'));
await stage(variant === 'first' ? 'original-bridge.mjs' : 'bridge.mjs', path.join(lab, 'browser.mjs'));
// Reuse the exact isolated Chrome setup from the archived protocol for activation.
const source = await readFile(new URL('native.mjs', import.meta.url), 'utf8');
const start = source.indexOf('  const warmup =');
const end = source.lastIndexOf('} finally {');
assert(start > 0 && end > start);
const activate = `  const status = await page.evaluate(async () => {
    const abort = AbortSignal.timeout(30000);
    let session;
    try {
      session = await LanguageModel.create({ signal: abort, expectedOutputs: [{ type: 'text', languages: ['en'] }] });
      return await LanguageModel.availability();
    } finally {
      session?.destroy();
    }
  });
  assert.equal(status, 'available');
  console.error('Installed component ready');
`;
await writeFile(path.join(dest, 'prime.mjs'), source.slice(0, start) + activate + source.slice(end));
for (const part of parts) {
  const target = path.join(dest, 'profile', part);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.join(root, part), target, {
    recursive: true, force: false, errorOnExist: true,
    filter: async source => {
      const entry = await lstat(source);
      assert(entry.isDirectory() || entry.isFile(), 'Unexpected component entry');
      return true;
    },
  });
}
