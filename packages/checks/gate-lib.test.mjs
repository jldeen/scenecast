import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultJobs, shardRounds, gateJobs, runQueue } from './gate-lib.mjs';

test('jobs default to cores minus two, at least 1 and at most 4', () => {
  assert.deepEqual([1, 2, 4, 6, 16].map(defaultJobs), [1, 1, 2, 4, 4]);
});

test('quiet rounds split evenly over the Chromes and add up', () => {
  assert.deepEqual(shardRounds(20, 4), [5, 5, 5, 5]);
  assert.deepEqual(shardRounds(7, 3), [3, 2, 2]);
  assert.deepEqual(shardRounds(2, 4), [1, 1]);
  assert.deepEqual(shardRounds(0, 4), []);
});

test('the presenter\'s size runs first, then the quiet rounds, then the other sizes', () => {
  const list = gateJobs(['her', 'big'], ['light', 'dark'], 4, 2);
  assert.deepEqual(list.map(j => [j.kind, j.size, j.mode, j.rounds || 0, !!j.first]), [
    ['size', 'her', 'light', 0, true], ['size', 'her', 'dark', 0, true],
    ['rounds', 'her', 'light', 2, false], ['rounds', 'her', 'light', 2, false],
    ['size', 'big', 'light', 0, false], ['size', 'big', 'dark', 0, false],
  ]);
});

test('the queue runs N at a time and keeps the order', async () => {
  let live = 0, most = 0;
  const out = await runQueue([30, 10, 20, 5, 1].map(ms => ({ ms })), 2, async j => { live++; most = Math.max(most, live); await new Promise(r => setTimeout(r, j.ms)); live--; return { pass: true, ms: j.ms }; });
  assert.equal(most, 2);
  assert.deepEqual(out.map(r => r.ms), [30, 10, 20, 5, 1]);
});

test('a failure at the presenter\'s size stops the rest from starting', async () => {
  const started = [];
  const list = [{ id: 1, first: true }, { id: 2 }, { id: 3 }, { id: 4 }];
  const out = await runQueue(list, 2, async j => { started.push(j.id); await new Promise(r => setTimeout(r, j.first ? 5 : 30)); return { pass: !j.first }; });
  assert.deepEqual(started, [1, 2]);
  assert.deepEqual(out.map(r => r.skipped ? 'skipped' : r.pass), [false, true, 'skipped', 'skipped']);
});

test('a failure elsewhere doesn\'t stop the rest', async () => {
  const out = await runQueue([{ first: true }, {}, {}], 1, async (j, i) => ({ pass: i !== 1 }));
  assert.deepEqual(out.map(r => r.skipped ? 'skipped' : r.pass), [true, false, true]);
});
