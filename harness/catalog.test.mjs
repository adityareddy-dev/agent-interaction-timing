import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { modes, steps } from './catalog-fixture.mjs';
import { orderFor, runCatalog } from './run-catalog.mjs';

test('six rounds balance mode position and predecessor', () => {
  const orders = Array.from({ length: 6 }, (_, round) => orderFor(round));
  assert.equal(new Set(orders.map(order => order.join('/'))).size, 6);
  for (let position = 0; position < modes.length; position++) {
    for (const mode of modes) assert.equal(orders.filter(order => order[position] === mode).length, 2);
  }
});

const lab = () => runCatalog({ rounds: 1 });

test('a failed CLI run emits an incomplete trace and fails the process', () => {
  const script = fileURLToPath(new URL('./run-catalog.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '0'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const failed = JSON.parse(result.stdout);
  assert.equal(failed.incomplete, true);
  assert.deepEqual(failed.trials, []);
  assert.match(failed.failure, /positive integer/);
});

test('Chrome supplies the same definitions and executes the same reads after a verified reset', async () => {
  const runs = await lab();
  assert.equal(runs.trials.length, 6);
  assert.equal(runs.definitions.length, 12);
  const expectedCounts = {
    fixed: [1, 12, 0, 1, 12, 1, 12],
    dynamic: [4, 16, 12, 4, 16, 4, 16],
    'host-deferred': [1, 12, 0, 1, 12, 4, 4],
  };
  for (const [index, mode] of modes.entries()) {
    const [cold, warm] = runs.trials.slice(index * 2, index * 2 + 2);
    assert.equal(cold.mode, mode);
    assert.equal(warm.mode, mode);
    assert.equal(cold.session, 'cold');
    assert.equal(warm.session, 'warm');
    assert.equal(cold.initial.epoch, 0);
    assert.equal(warm.initial.epoch, 1);
    assert.equal(warm.initial.timeOrigin, cold.initial.timeOrigin);
    assert.deepEqual([...warm.initial.removedByReset].sort(), cold.turns.at(-1).visible);
    assert.deepEqual(cold.initial.removedByReset, []);
    assert.ok(warm.initial.resetMs >= 0);
    assert.ok(cold.pageSetupMs > 0);
    for (const trial of [cold, warm]) {
      assert.ok(trial.complete);
      assert.ok(trial.elapsedMs > 0);
      assert.deepEqual(trial.initial.hostNamesAtStart, []);
      assert.deepEqual(trial.initial.pageNamesAtStart, []);
      assert.equal(trial.initial.callbacksAtStart, 0);
      assert.deepEqual(trial.turns.map(turn => [turn.name, turn.input, turn.call.output]),
        steps.map(({ name, input, value }) => [name, input, { ...input, value }]));
      const { pageUpdateBatches, pageRegistrations, pageRemovals, hostCatalogUpdates,
        definitionsDiscovered, hostDeliveries, definitionsSupplied } = trial.counts;
      assert.deepEqual([pageUpdateBatches, pageRegistrations, pageRemovals, hostCatalogUpdates,
        definitionsDiscovered, hostDeliveries, definitionsSupplied], expectedCounts[mode]);
      assert.equal(trial.counts.definitionBytesSupplied, trial.turns.reduce((bytes, turn) => {
        if (!turn.delivery) return bytes;
        const schemas = turn.delivery.names.map(name => runs.definitions.find(definition => definition.name === name));
        return bytes + Buffer.byteLength(JSON.stringify(schemas));
      }, 0));
      if (mode === 'host-deferred') {
        assert.ok(trial.turns.every(turn => turn.delivery.kind === 'exact-lookup'));
        assert.deepEqual(trial.turns.map(turn => turn.delivery.names), steps.map(({ name }) => [name]));
      }
    }
  }

  const [missing, miss, wrong] = runs.failureControls;
  assert.ok(runs.failureControls.every(control => !control.complete));
  assert.equal(missing.turns[1].outcome, 'definition-unavailable');
  assert.equal(missing.turns[1].call, null);
  assert.ok(!missing.turns[1].visible.includes('cart_total'));
  assert.ok(!missing.turns[1].visible.includes('product_price'));
  assert.equal(miss.turns[0].outcome, 'definition-unavailable');
  assert.equal(miss.turns[0].call, null);
  assert.ok(miss.turns[0].visible.includes('product_price'));
  assert.deepEqual(miss.turns[0].delivery.names, []);
  assert.equal(wrong.turns[0].call.status, 'Completed');
  assert.equal(wrong.turns[0].call.output.value, -1);
  assert.equal(wrong.turns[0].outcome, 'wrong-output');
});
