import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { withBrowser } from './local-browser.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const runner = await readFile('runner.js');
const adapter = await readFile('measure.js');
const suite = await readFile('prompts.jsonl');
assert.equal(hash(runner), 'f55d3c4458329bd4a23fa107503125e825f0eb4553387b9670e66d7ca28a4b53');
assert.equal(hash(suite), '14c5f6121d965df0df72bbcd5091fd8531b1e249f9c591ea785cdb9a2ce5db16');
const ids = ['det-03', 'det-02', 'write-04', 'create-03'];
const cases = suite.toString().trim().split(/\r?\n/).map(line => JSON.parse(line));
const selected = ids.map(id => cases.find(c => c.id === id));
assert.ok(selected.every(Boolean));
const scripts = new Map([['/runner.js', runner], ['/measure.js', adapter]]);
await withBrowser(scripts, async (page, browser) => {
  const metadata = { ...browser, runnerSha256: hash(runner), suiteSha256: hash(suite) };
  if (process.argv.includes('--prime')) {
    console.log(JSON.stringify(metadata));
  } else if (!process.argv.includes('--direct')) {
    const report = await page.evaluate(async cases => {
      const { run } = await import('/runner.js');
      await import('/measure.js');
      return globalThis.adi122Measure({ cases, reps: 2, timeoutMs: 60000 }, run);
    }, selected);
    console.log(JSON.stringify({ ...metadata, adapterSha256: hash(adapter), ...report }, null, 2));
    assert.ok(report.rows.some(r => r.status === 'completed'));
    assert.ok(report.rows.every(r => Object.values(r.comparison).every(v => v === true || v.matches)));
  } else {
    const results = await page.evaluate(async cases => {
      const { run } = await import('/runner.js');
      const { responses } = await run({ LanguageModel, cases, modes: ['balanced'], reps: 2,
        signal: AbortSignal.timeout(150000) });
      return responses.map(r => ({
        caseId: r.caseId, rep: r.rep, status: r.unsupported ? 'unsupported' :
          r.error ? 'error' : r.truncated ? 'truncated' : r.output.length ? 'complete' : 'empty',
        createMs: r.createMs, firstTextMs: r.ttftMs, lastTextMs: r.lastTextMs, closeMs: r.totalMs,
        firstUnits: r.firstChunkCodeUnits, units: r.output?.length,
      }));
    }, selected);
    console.log(JSON.stringify({ ...metadata, results }, null, 2));
    assert.ok(results.some(r => r.status === 'complete'));
  }
});
