import test from 'node:test';
import assert from 'node:assert/strict';
import { attendance, classify, distribution } from './run-attendance.mjs';

test('missing signals leave attendance and actor unknown', () => {
  assert.deepEqual(classify(null), { attendance: 'unknown', actor: 'unknown', source: 'none' });
  assert.deepEqual(distribution([]), { count: 0, p50Ms: null, p90Ms: null });
  assert.deepEqual(distribution([55, 22, 44, 33]), { count: 4, p50Ms: 33, p90Ms: 55 });
});

test('the host can change labels within a task without losing unknown clicks', async () => {
  const { trials, byAttendance, byStep } = await attendance(1);
  assert.deepEqual(byStep.map(row => Object.values(row).map(group => group.count)), [[1, 2, 1], [2, 1, 1]]);
  assert.deepEqual(Object.values(byAttendance).map(d => d.count), [3, 3, 2]);
  const takeover = trials.find(t => t.profile === 'takeover');
  assert.deepEqual(takeover.steps.map(s => s.actor), ['agent', 'person']);
  const control = trials.find(t => t.profile === 'unreported');
  assert.ok(control.steps.every(s => s.page.trusted && s.attendance === 'unknown' && s.actor === 'unknown'));
});
