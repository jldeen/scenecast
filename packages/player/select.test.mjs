import test from 'node:test';
import assert from 'node:assert/strict';
import { relaxSel } from './app/select.js';

test('a text or search input is found whichever type it has now', () => {
  const any = ':is([type=text],[type=search],:not([type]))';
  assert.equal(relaxSel('input[role="combobox"][type="search"]'), `input[role="combobox"]${any}`);
  assert.equal(relaxSel('input[type=text][placeholder="Find"]'), `input${any}[placeholder="Find"]`);
  assert.equal(relaxSel('button[type="button"]'), 'button[type="button"]');
  assert.equal(relaxSel('input[type="checkbox"]'), 'input[type="checkbox"]');
  assert.equal(relaxSel(undefined), undefined);
});
