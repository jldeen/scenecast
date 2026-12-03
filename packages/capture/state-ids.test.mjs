import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutIds } from './state-ids.mjs';

const reference = (ids, t) => ids.reduce((s, id) => s.split(id).join(''), t);

test('the same text as removing each state id from the whole file in turn', () => {
  const cases = [
    [['bcd', 'ab'], 'zabcd z"abcd"'],
    [['ab', 'ab'], 'aabb'],
    [['ab'], 'aabb'],
    [['s01-open', 's01'], '<a data-k="s01-open-b1">s01</a>s01-open'],
    [['é-x', 'x'], 'aé-xx é-é-xx'],
    [['😀a'], 'b😀a😀'],
    [['', 'a'], 'banana'],
    [[], 'anything'],
  ];
  for (const [ids, t] of cases) assert.equal(withoutIds(ids)(t), reference(ids, t), JSON.stringify([ids, t]));
  const A = 'ab-c."x <é';
  const pick = n => Array.from({ length: n }, () => A[Math.random() * A.length | 0]).join('');
  for (let i = 0; i < 20000; i++) {
    const ids = Array.from({ length: 1 + Math.random() * 4 | 0 }, () => pick(1 + Math.random() * 3 | 0)).sort((a, b) => b.length - a.length);
    const t = pick(Math.random() * 30 | 0);
    assert.equal(withoutIds(ids)(t), reference(ids, t), JSON.stringify([ids, t]));
  }
});
