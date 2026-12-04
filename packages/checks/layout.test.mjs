import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSize, matrixOf, specOf } from './matrix.mjs';
import { layoutProblems, reflowProblems, clipVerdict } from './layout-lib.mjs';

test('sizes: a zoomed window is a smaller CSS viewport at a higher density, as Chrome reports it', () => {
  // Her Chrome at 110% on 127.0.0.1: 1454×674 at devicePixelRatio 2.2.
  assert.deepEqual([parseSize('1454x674@1.1', 2).width, parseSize('1454x674@1.1', 2).height, parseSize('1454x674@1.1', 2).dpr], [1454, 674, 2.2]);
  // A 4K display at 2x, full screen: 1920×1080 CSS pixels at 2.
  const d = parseSize('d3840x2160*2', 2);
  assert.deepEqual([d.width, d.height, d.dpr, d.screen.width], [1920, 1080, 2, 1920]);
  // --zooms: each plain window again, zoomed.
  const m = matrixOf(['--sizes', '1600x1000', '--zooms', '1,1.25'], 2);
  assert.deepEqual(m.map(s => [s.width, s.height, s.dpr]), [[1600, 1000, 2], [1280, 800, 2.5]]);
  for (const s of matrixOf(['--matrix', 'stage'], 2)) assert.equal(specOf(parseSize(specOf(s), 2)), specOf(s));
  assert.equal(matrixOf([], 2), null);
});

test('layout: a clip the recorded size also has is the app\'s; one a size brings, a sideways scroll, a short frame and a popup off the window fail', () => {
  const clip = { key: '|body:0/div:3', what: 'div', text: 'Invoice summary', box: { w: 400, h: 40 }, content: { w: 400, h: 220 }, cut: 'Supplier' };
  const base = { w: 1600, h: 900, stage: { x: 0, y: 0, w: 1600, h: 900 }, clipped: [], overflow: [], popups: [] };
  assert.deepEqual(layoutProblems(base, base), []);
  const at = { ...base, w: 1454, h: 674, stage: { x: 0, y: 0, w: 1454, h: 674 }, clipped: [clip], overflow: [{ key: 'app', where: 'the app', by: 30 }], popups: [{ key: 'p', text: 'Existing', x: 244, y: 273, w: 411, h: 400 }] };
  assert.deepEqual(layoutProblems(at, base).map(p => p.kind), ['clipped', 'overflow', 'popup']);
  assert.deepEqual(layoutProblems(at, { ...base, clipped: [clip], overflow: [{ key: 'app' }] }).map(p => p.kind), ['popup']);
  assert.deepEqual(layoutProblems({ ...base, stage: { x: 0, y: 0, w: 1600, h: 900 }, w: 1920, h: 1080 }, base).map(p => p.kind), ['stage']);
});

test('reflow: a box that kept its size from before a resize, outermost only; one that differs for another reason is not the resize\'s', () => {
  const b = (w, h) => ({ w, h, tag: 'div', text: '' });
  const fresh = { '|a': b(1900, 600), '|a/b': b(1800, 300), '|c': b(400, 200), '|nav': b(197, 492) };
  const prev = { '|a': b(1440, 600), '|a/b': b(1300, 300), '|c': b(400, 200), '|nav': b(197, 492) };
  // The map kept its laptop width; a nav she collapsed on the way (114) is narrower than either fresh open.
  const resized = { '|a': b(1440, 600), '|a/b': b(1300, 300), '|c': b(404, 200), '|nav': b(114, 492) };
  assert.deepEqual(reflowProblems(resized, fresh, prev).map(p => p.key), ['|a']);
});

test('clips: a card taller than a box the capture sized fails even at the recorded size; a pane that scrolls does not clip', () => {
  // Teams' chat at her laptop size: <div style="height: 463px; overflow: hidden"> holding a 682 px adaptive card.
  const frozenBox = clipVerdict({ over: 682 - 463, side: 0, overflowX: 'hidden', overflowY: 'hidden', style: 'display: flex; height: 463px;' });
  assert.equal(frozenBox.frozen, true);
  const clip = { key: '|body:0/div:1', frozen: true, what: 'div', text: 'INV-2026-08034', box: { w: 614, h: 463 }, content: { w: 614, h: 682 }, cut: 'Open document' };
  const base = { w: 1600, h: 900, stage: null, clipped: [clip], overflow: [], popups: [] };
  assert.deepEqual(layoutProblems({ ...base, w: 1454, h: 674 }, base).map(p => p.kind), ['clipped']);
  // The same box sized by its stylesheet is the app's own where the recorded size has it too.
  assert.deepEqual(layoutProblems({ ...base, clipped: [{ ...clip, frozen: false }] }, base), []);
  // The chat's viewport (overflow auto) scrolls the card; the hidden box around it is as tall as the viewport.
  assert.equal(clipVerdict({ over: 3494 - 463, side: 0, overflowX: 'auto', overflowY: 'auto' }), null);
  assert.equal(clipVerdict({ over: 0, side: 0, overflowX: 'hidden', overflowY: 'hidden' }), null);
  // A row with a measured height and its overflow visible spills over the next one.
  assert.equal(clipVerdict({ over: 120, side: 0, overflowX: 'visible', overflowY: 'visible', style: 'height: 96px' }).spills, true);
  // A stylesheet rule's height (Teams' message list given .dt's 3.2rem by a capture's colliding class): the cards spill.
  assert.equal(clipVerdict({ over: 3494 - 51, side: 0, constrained: true, overflowX: 'visible', overflowY: 'visible' }).spills, true);
  // A box as tall as its content isn't constrained; its absolutely placed insides are its own business.
  assert.equal(clipVerdict({ over: 40, side: 0, constrained: false, overflowX: 'visible', overflowY: 'visible' }), null);
  // Line clamps and one-line ellipses are cut on purpose.
  assert.equal(clipVerdict({ over: 40, side: 0, overflowX: 'hidden', overflowY: 'hidden', lineClamp: '2' }), null);
});
