import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSizes, cardsOff } from './card-lib.mjs';

test('sizes read as CSS viewport and browser zoom', () => {
  assert.deepEqual(parseSizes(['1454x674@1.1', '1280x720@125%,1920x1080'], []).map(s => [s.w, s.h, s.zoom]), [[1454, 674, 1.1], [1280, 720, 1.25], [1920, 1080, 1]]);
  assert.equal(parseSizes([], ['1600x1000@1'])[0].label, '1600x1000@100%');
  assert.throws(() => parseSizes(['big'], []));
});

test('a card cut to its title fails; one whole passes', () => {
  const want = [{ title: 'Review document ready', h: 226, visible: 226, reach: true, last: 'Back to invoice' }];
  assert.deepEqual(cardsOff([{ ...want[0], visible: 36 }], want).map(o => o.why), ['cut']);
  assert.deepEqual(cardsOff([{ ...want[0], visible: 224 }], want), []);
  assert.deepEqual(cardsOff([{ ...want[0], reach: false }], want).map(o => o.why), ['reach']);
  assert.deepEqual(cardsOff([], want).map(o => o.why), ['count']);
});
