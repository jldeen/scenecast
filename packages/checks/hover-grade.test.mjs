import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoverGrade } from './hover-grade.mjs';

test('a hover report passes at 90% of the hovers whose control is there, and fails below', () => {
  const rep = (shown, missing = []) => ({ total: 10, shown, pages: { p: { missing } }, errors: [], placed: [] });
  assert.equal(hoverGrade(rep(10)).ok, true);
  assert.equal(hoverGrade(rep(8)).ok, false, '8 of 10 fails, whatever another size shows');
  assert.equal(hoverGrade(rep(8, ['a', 'b'])).ok, true, 'two with no control on the screens are left out');
  assert.equal(hoverGrade({ ...rep(10), placed: [{}] }).ok, false);
});
