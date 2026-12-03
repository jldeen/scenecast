import test from 'node:test';
import assert from 'node:assert/strict';
import { regionKey, sameRegion, trailAfter, openerOf, backOf, isOverlayClose } from './nav.js';

// Enough of an element for regionKey: a tag, attributes and a parent; matches() only knows the selectors used here.
const el = (tag, attrs = {}, parent = null) => ({
  localName: tag, parentElement: parent, getAttribute: k => attrs[k] ?? null,
  matches: sel => sel.split(', ').some(s => s === tag || (s.startsWith(`[role="`) && attrs.role === s.slice(7, -2)) || (s === `section[aria-label]` && tag === 'section' && attrs['aria-label'])),
});

test('a control\'s region is its nearest landmark or labelled region', () => {
  const body = el('body');
  const sidebar = el('nav', { 'aria-label': 'Sidebar' }, el('div', {}, body));
  const list = el('section', { 'aria-label': 'Issues' }, el('main', {}, body));
  const newInNav = el('button', {}, el('div', {}, sidebar));
  const newInList = el('button', {}, el('div', { role: 'toolbar' }, list));
  assert.equal(regionKey(newInNav), 'nav|Sidebar');
  assert.equal(regionKey(newInList), 'toolbar|');
  assert.notEqual(regionKey(newInNav), regionKey(newInList));
  assert.equal(regionKey(el('button', {}, body)), '');
});

test('a recorded exit back to the opener closes the overlay instead of growing the trail', () => {
  let tr = trailAfter([], 'list', 'fresh').trail;
  tr = trailAfter(tr, 'trace', undefined).trail; tr[1].overlay = true;
  tr = trailAfter(tr, 'trace-span', undefined).trail; tr[2].overlay = true;
  assert.deepEqual(openerOf(tr, 'trace-span'), { to: 'list', back: 0 });
  const closed = trailAfter(tr, 'list', undefined);
  assert.deepEqual(closed.trail.map(x => x.state), ['list']);
  assert.equal(closed.step, false);
  assert.equal(backOf(closed.trail, 'list'), null);
  // without an overlay, going back to a screen is a step like any other
  const plain = trailAfter([{ state: 'a' }, { state: 'b' }], 'a', undefined);
  assert.deepEqual(plain.trail.map(x => x.state), ['a', 'b', 'a']);
  assert.deepEqual(backOf(plain.trail, 'a'), { to: 'b', back: 1 });
  assert.deepEqual(trailAfter(plain.trail, 'x', 'transient').trail, plain.trail);
});

test('an overlay\'s own Close: Close, Dismiss, Close dialog or Close <its name>, inside it', () => {
  const btn = (label, overlay) => ({ getAttribute: k => k === 'aria-label' ? label : null, closest: () => overlay, ownerDocument: null });
  const details = { getAttribute: k => k === 'aria-label' ? 'Details' : null };
  assert.ok(isOverlayClose(btn('Close', details)));
  assert.ok(isOverlayClose(btn('Close dialog', details)));
  assert.ok(isOverlayClose(btn('Close details', details)));
  assert.ok(isOverlayClose(btn('Dismiss', details)));
  assert.ok(!isOverlayClose(btn('Close issue', details)));
  assert.ok(!isOverlayClose(btn('Close', null)));
  assert.ok(!isOverlayClose(btn('Close issue', null)));
  assert.ok(!isOverlayClose(btn('Closed', details)));
});

test('navigation is one region; a close names its overlay by its first words', () => {
  assert.ok(sameRegion('nav|', 'nav|Breadcrumb'));
  assert.ok(sameRegion('navigation|Sidebar', 'nav|'));
  assert.ok(!sameRegion('nav|', 'toolbar|'));
  const btn = (label, name) => ({ getAttribute: k => k === 'aria-label' ? label : null, closest: () => ({ getAttribute: k => k === 'aria-label' ? name : null }), ownerDocument: null });
  assert.ok(isOverlayClose(btn('Close run detail', 'Run detail for INV-2026-08034')));
  assert.ok(!isOverlayClose(btn('Close run', 'Running jobs')));
  assert.ok(!isOverlayClose(btn('Close issue', 'Run detail for INV-2026-08034')));
});

test('a close named only by its text counts', () => {
  const x = { getAttribute: () => null, textContent: ' Close run detail ', closest: () => ({ getAttribute: k => k === 'aria-label' ? 'Run detail for INV-1' : null }), ownerDocument: null };
  assert.ok(isOverlayClose(x));
});
