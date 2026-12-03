import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flashes } from './flash-lib.mjs';

const f = (hv, pops = [], look = 'a', state = 's') => ({ hv, pops, look, state });
const pop = (shown, styled = shown) => [{ key: 'm', shown, styled }];

test('flashes: a hover that comes on once, a popup that fades in, a control that changes once are fine', () => {
  assert.deepEqual(flashes([f(''), f(''), f('h', pop(true), 'b'), f('h', pop(true), 'b')]), []);
  // A screen change (the hover is a step of the path) ends what's compared.
  assert.deepEqual(flashes([f(''), f('h', [], 'b'), f('', [], 'a', 't')]), []);
});

test('flashes: a hover off and on again, a popup gone and back, a look back and forth, an unstyled popup', () => {
  const what = fr => flashes(fr).map(x => x.what);
  assert.deepEqual(what([f(''), f('h'), f(''), f('h')]), ['hover toggled']);
  assert.deepEqual(what([f('', pop(true)), f('', pop(false)), f('', pop(true))]), ['popup flashed']);
  assert.deepEqual(what([f('', [], 'a'), f('', [], 'b'), f('', [], 'a')]), ['control flickered']);
  assert.deepEqual(what([f('', pop(true, false)), f('', pop(true, true))]), ['popup unstyled']);
});
