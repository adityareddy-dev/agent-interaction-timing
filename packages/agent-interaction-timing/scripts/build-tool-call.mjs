/**
 * Writes dist/tool-call.js, the classic script version of src/tool-call.mjs (`npm run build:tool-call`).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = new URL('../src/tool-call.mjs', import.meta.url);
const output = new URL('../dist/tool-call.js', import.meta.url);

export function buildToolCallScript(code = readFileSync(source, 'utf8')) {
  const body = code.replaceAll(/^export (?=function|const|class)/gm, '');
  // `wpt run --inject-script` pastes the file into a <script> element of any page, whatever its encoding.
  for (const [pattern, reason] of [
    [/^\s*(import|export)\b/m, 'an import or export'],
    [/<\/script|<!--/i, 'text that ends or changes an inline script'],
    [/[^\x00-\x7f]/, 'a character outside ASCII'],
  ]) {
    if (pattern.test(body)) throw new Error(`src/tool-call.mjs can't become a classic script: it has ${reason}`);
  }
  return `// Generated from src/tool-call.mjs by "npm run build:tool-call". Edit that file instead.
(() => {
'use strict';

${body.trim()}

installToolCallTiming();
})();
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(new URL('.', output), { recursive: true });
  writeFileSync(output, buildToolCallScript());
  console.log(`Wrote ${fileURLToPath(output)}`);
}
