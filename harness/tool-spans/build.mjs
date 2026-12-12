import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dir = fileURLToPath(new URL('.', import.meta.url));
const upstream = new URL('.build/upstream/', import.meta.url);
const checkout = process.env.RAKUTEN_REPO ?? fileURLToPath(new URL('.build/source.git/', import.meta.url));
const revision = 'dc376608724c917729e59f872a1741e51fd284df';
const core = 'packages/core';
const promptApi = 'packages/instrumentation-prompt-api';

await mkdir(upstream, { recursive: true });
if (!process.env.RAKUTEN_REPO) {
  execFileSync('git', ['init', '-q', '--bare', checkout]);
  execFileSync('git', ['-C', checkout, 'fetch', '--quiet', '--no-tags', '--depth=1',
    'https://github.com/rakutentech/built-in-ai-observability.git', revision]);
}
const archive = execFileSync('git', [
  '-C', checkout, 'archive', revision,
  `${core}/src`, `${promptApi}/src`, `${core}/package.json`, `${promptApi}/package.json`,
]);
execFileSync('tar', ['-xf', '-', '-C', fileURLToPath(upstream)], { input: archive });

const readJson = async url => JSON.parse(await readFile(url, 'utf8'));
const lab = await readJson(new URL('package.json', import.meta.url));
const corePackage = await readJson(new URL(`${core}/package.json`, upstream));
const promptApiPackage = await readJson(new URL(`${promptApi}/package.json`, upstream));

await build({
  absWorkingDir: dir,
  entryPoints: ['browser.mjs'],
  outfile: '.build/browser.js',
  platform: 'browser',
  format: 'iife',
  bundle: true,
  alias: { [corePackage.name]: fileURLToPath(new URL(`${core}/src/index.ts`, upstream)) },
  define: {
    __SOURCE_VERSIONS__: JSON.stringify({
      revision,
      core: corePackage.version,
      promptApi: promptApiPackage.version,
      otelApi: lab.dependencies['@opentelemetry/api'],
      otelTrace: lab.dependencies['@opentelemetry/sdk-trace'],
    }),
  },
});
