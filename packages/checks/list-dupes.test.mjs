import test from 'node:test';
import assert from 'node:assert/strict';
import { renamedNames, listDupes } from './list-dupes.mjs';

test('the names renames produce', () => {
  assert.deepEqual(renamedNames([{ replace: ['analyst', 'expert'] }, { replace: ['Analyst', 'Expert'] }, { remove: 'x' }, { replace: ['a', 'expert'] }]), ['expert', 'Expert']);
});

test('an item named with a renamed name twice in one list fails; a longer name holding it, or two lists, do not', () => {
  const lists = [
    { list: 'Agents', items: ['contract-policy-expert', 'contract-policy-expert', 'helper'] },
    { list: 'Datasets', items: ['contract-policy-expert-rft-train.jsonl', 'contract-policy-expert-rft-train.jsonl', 'contract-policy-expert'] },
    { list: 'Recent', items: ['contract-policy-expert', 'other'] },
    { list: 'Evaluations', items: ['Contract Policy Expert - 1 Baseline (v15)', 'Contract Policy Expert - 2 Optimized'] },
  ];
  assert.deepEqual(listDupes(lists, ['contract-policy-expert', 'Contract Policy Expert']), ['Agents: "contract-policy-expert" on 2 items']);
  assert.deepEqual(listDupes(lists.slice(1), ['contract-policy-expert']), []);
});
