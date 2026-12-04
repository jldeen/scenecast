import test from 'node:test';
import assert from 'node:assert/strict';
import { bgAlpha, regionKey, sameRegion, trailAfter, openerOf, backOf, isOverlayClose, togglePatch, patchScore, applyPatch } from './nav.js';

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

// Enough of an element for the toggle patch: a tag, attributes and children.
const node = (tag, attrs = {}, kids = []) => {
  const e = { localName: tag, children: kids, attrs: { ...attrs } };
  Object.defineProperty(e, 'attributes', { get: () => Object.keys(e.attrs).map(name => ({ name })) });
  e.getAttribute = k => k in e.attrs ? e.attrs[k] : null;
  e.setAttribute = (k, v) => { e.attrs[k] = v; };
  e.removeAttribute = k => { delete e.attrs[k]; };
  return e;
};
const page = (sidebarStyle, mainCls, content) => ({ body: node('body', {}, [node('div', { class: 'shell' }, [node('aside', { style: sidebarStyle }), node('main', { class: mainCls }, [node('p', { title: content })])])]) });

test('a toggle recorded on one screen makes the same change on another', () => {
  const patch = togglePatch(page('width: 220px', 'ml-220', 'a'), page('width: 0', 'ml-0', 'a'));
  assert.equal(patch.length, 2);
  const other = page('width: 220px', 'ml-220', 'something else');
  assert.equal(patchScore(other.body, patch, 'ab'), 1);
  assert.equal(patchScore(other.body, patch, 'ba'), 0);
  assert.equal(applyPatch(other.body, patch, 'ab'), 2);
  assert.equal(other.body.children[0].children[0].getAttribute('style'), 'width: 0');
  assert.equal(other.body.children[0].children[1].children[0].getAttribute('title'), 'something else');
  assert.equal(applyPatch(other.body, patch, 'ab'), 0);
  assert.equal(applyPatch(other.body, patch, 'ba'), 2);
  assert.equal(other.body.children[0].children[1].getAttribute('class'), 'ml-220');
});

test('a backdrop is see-through in any colour syntax', () => {
  assert.equal(bgAlpha('oklab(0.129 -0.0039 -0.0418 / 0.4)'), 0.4);
  assert.equal(bgAlpha('rgba(15, 23, 42, 0.2)'), 0.2);
  assert.equal(bgAlpha('oklch(0.2 0 0 / 40%)'), 0.4);
  assert.equal(bgAlpha('rgb(255, 255, 255)'), 1);
  assert.equal(bgAlpha('transparent'), 0);
});
