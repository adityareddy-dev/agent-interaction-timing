import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { checkClock } from './clock.mjs';

const archive = file => JSON.parse(readFileSync(new URL(file, import.meta.url))).rows;
test('all saved readings admit a common runner start', () => {
  for (const row of [...archive('observed.json'), ...archive('repeat/observed.json')]) checkClock(row);
});
test('separately possible readings require a shared clock origin', () => {
  const [row] = archive('observed.json');
  row.patched.totalMs = row.observed.closeMs;
  assert.throws(() => checkClock(row), /common start/);
});
test('a single text chunk has one timestamp even inside a wider interval', () => {
  const row = archive('observed.json')[1];
  row.patched.ttftMs = row.observed.firstTextMs;
  assert.throws(() => checkClock(row), /single chunk/);
});
test('entering next() after the following delivery is impossible', () => {
  const row = archive('observed.json')[2];
  row.observed.firstNextMs = row.observed.chunks[1].atMs + 0.01;
  assert.throws(() => checkClock(row), /next delivery/);
});
