import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partOf, safeZone, carriedParts } from './hover-parts.mjs';

const keep = rec => rec.res.portals.filter(q => q.pos && !safeZone(partOf(rec, q.part)));

test("a layer the page already had isn't kept twice: its added popup is kept on its own, or what was added into it goes", () => {
  // A message's toolbar: Fluent's portal node (there before, only an attribute changed) holds the safe zone and the
  // toolbar, each a part of its own.
  const toolbar = {
    parts: ['<span hidden="" data-d1-hpart="0"></span>', '<div data-portal-node="true" data-d1-hpart="1"><div data-safe-zone="" data-d1-hpart="2"><svg></svg></div><div role="group" data-d1-hpart="3"></div></div>', '<div data-safe-zone="" data-d1-hpart="2"><svg></svg></div>', '<div role="group" data-d1-hpart="3"></div>'],
    res: { portals: [{ part: 1, kind: 'attr', pos: {} }, { part: 2, kind: 'add', pos: {} }, { part: 3, kind: 'add', pos: {} }] },
  };
  const t = carriedParts(toolbar, keep(toolbar));
  assert.deepEqual([1, 2, 3].map(t.drop), [true, false, false]);
  assert.ok(safeZone(partOf(toolbar, 2)));
  // A persona card: its host (there before) is the popup; the card added into it, an in-place change of the host,
  // would be added again inside it.
  const card = {
    parts: ['<div id="composer" data-d1-hpart="1"></div>', '<div id="layer-host" data-d1-hpart="2"><div id="card" data-d1-hpart="0"></div></div>', '<div id="card" data-d1-hpart="0"></div>'],
    res: { portals: [{ part: 1, kind: 'attr', pos: null }, { part: 2, kind: 'attr', pos: {} }] },
  };
  const c = carriedParts(card, keep(card));
  assert.deepEqual([0, 2].map(c.drop), [true, false]);
});
