import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTransform, fitWorld, placeOverlay } from './app/checkpoints.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test('a move-and-scale is read in either order, and as a matrix; anything else is left alone', () => {
  assert.deepEqual(parseTransform('translate(-84px, -50px) scale(0.75)'), { tx: -84, ty: -50, s: 0.75 });
  // scale(2) translate(10px, 5px) moves by 2·(10, 5).
  assert.deepEqual(parseTransform('scale(2) translate(10px, 5px)'), { tx: 20, ty: 10, s: 2 });
  assert.deepEqual(parseTransform('matrix(0.5, 0, 0, 0.5, 12, -3)'), { tx: 12, ty: -3, s: 0.5 });
  assert.equal(parseTransform('rotate(10deg) scale(2)'), null);
  assert.equal(parseTransform('scale(2, 3)'), null);
  assert.equal(parseTransform(''), null);
});

test('a world fitted to its pane is fitted again about the pane\'s middle', () => {
  const t = { tx: -84, ty: -50, s: 0.75 };
  // The same pane: the same view.
  const same = fitWorld(t, 1118, 560, 1118, 560);
  close(same.tx, t.tx); close(same.ty, t.ty); close(same.s, t.s);
  // A narrower pane (her window): scaled by its shorter way, and the world point at the middle stays at the middle.
  const n = fitWorld(t, 1118, 560, 894, 560);
  close(n.s, 0.75 * 894 / 1118);
  const mid = (tt, w, h) => [(w / 2 - tt.tx) / tt.s, (h / 2 - tt.ty) / tt.s];
  const [ax, ay] = mid(t, 1118, 560), [bx, by] = mid(n, 894, 560);
  close(ax, bx, 1e-6); close(ay, by, 1e-6);
  // A bigger pane (the stage): bigger.
  assert.ok(fitWorld(t, 1118, 560, 1500, 760).s > t.s);
});

const R = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

test('an overlay stays where it opened by its control', () => {
  // A dropdown 38 px below its field, as wide as it: the field moved and got narrower; so does the list.
  const p = placeOverlay({ dx: 0, dy: 38, rdx: 0, tw: 411, th: 38 }, R(300, 100, 360, 38), R(0, 0, 411, 300), { width: 1322, height: 613 });
  assert.deepEqual(p, { x: 300, y: 138, width: 360 });
  // A menu lined up with its button's right edge.
  const m = placeOverlay({ dx: -148, dy: 32, rdx: 14, tw: 32, th: 28 }, R(1400, 10, 32, 28), R(0, 0, 194, 78), { width: 1600, height: 900 });
  assert.deepEqual(m, { x: 1400 + 32 + 14 - 194, y: 42 });
});

test('an overlay with no room below opens above, or is capped to the room it has', () => {
  // Room above, none below: above, never over the control.
  const up = placeOverlay({ dx: 0, dy: 40, rdx: 0, tw: 200, th: 36 }, R(100, 500, 200, 36), R(0, 0, 200, 300), { width: 1322, height: 613 });
  assert.equal(up.y + 300, 500 - 4);
  assert.equal(up.maxHeight, undefined);
  // Not enough room either way: on the side with more, as tall as that room.
  const cap = placeOverlay({ dx: 0, dy: 40, rdx: 0, tw: 200, th: 36 }, R(100, 250, 200, 36), R(0, 0, 200, 500), { width: 1322, height: 613 });
  assert.equal(cap.y, 250 + 36 + 4);
  assert.equal(cap.maxHeight, Math.floor(613 - (250 + 36) - 4 - 4));
});
