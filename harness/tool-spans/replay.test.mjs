import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { replay } from './run.mjs';
import { verifyReplay } from './verify.mjs';

test('saved callback and span endpoints reproduce all association counts', async () => {
  const saved = JSON.parse(await readFile(new URL('results.json', import.meta.url), 'utf8'));
  assert.deepEqual(verifyReplay(saved).counts, saved.counts);
  const duplicate = saved.rows.find(row => row.name === 'reordered-duplicate-id');
  duplicate.spans[0].turnIndex = 2;
  assert.throws(() => verifyReplay(saved), /reordered-duplicate-id/);
});

test('pinned Rakuten span reconstruction versus actual Chrome WebMCP callbacks', async () => {
  const tmp = new URL('.build/tmp/', import.meta.url);
  await mkdir(tmp, { recursive: true });
  process.env.TMPDIR = fileURLToPath(tmp);
  const result = await replay({ v2: false });
  const { counts } = verifyReplay(result);
  assert.equal(result.versions.revision, 'dc376608724c917729e59f872a1741e51fd284df');
  assert.deepEqual(counts, {
    runs: 40,
    callbackObservations: 50,
    cdpInvocations: 45,
    cdpCompleted: 45,
    reconstructedSpans: 45,
    directCallbacksWithoutToolSpan: 5,
    exactAssociations: 25,
    unknownIdNoAssociation: 5,
    missingIdNoAssociation: 5,
    ambiguousDuplicateIdMisassociations: 10,
    privacyCheckedSpans: 80,
  });
});
