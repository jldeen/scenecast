import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickControls, classify, failScope, isOpened, exitsFor, composerFields, likelyDead, popupOff } from './walk-lib.mjs';

const c = (id, o = {}) => ({ id, target: id, role: 'button', name: id, x: 10, y: 10, w: 20, h: 20, ...o });

test('pickControls skips what a presenter can\'t click, tries rows and nav first, and caps the rest', () => {
  const list = [
    c('btn', { y: 50 }), c('off', { disabled: true }), c('under', { covered: true }), c('box', { field: true }),
    c('min', { windowCtl: true }), c('here', { role: 'tab', current: true }), c('row', { role: 'list-row', y: 90 }), c('outer', { target: 'btn' }),
    c('btn2', { y: 50, name: 'btn' }), c('tab', { role: 'tab', y: 70 }), c('more', { y: 200 }),
  ];
  const { tried, skipped } = pickControls(list, { cap: 3 });
  assert.deepEqual(tried.map(x => x.id), ['row', 'tab', 'btn']);
  assert.deepEqual(Object.fromEntries(skipped.map(x => [x.id, x.why])), { off: 'disabled', under: 'covered', box: 'field', min: 'window control', here: 'current', more: 'capped' });
  assert.equal(pickControls(list).skipped.some(x => x.why === 'capped'), false);
});

test('classify tells a dead click from one that did something', () => {
  const base = { active: 'a', states: { a: 's1', b: 't1' }, clicks: [], flags: '{}', groups: '[]', sig: '1', misses: null };
  assert.equal(classify(base, { ...base }).outcome, 'dead');
  assert.deepEqual(classify(base, { ...base, states: { a: 's2', b: 't1' } }), { outcome: 'state', to: 's2' });
  assert.equal(classify(base, { ...base, active: 'b' }).outcome, 'state');
  assert.equal(classify(base, { ...base, clicks: ['menu'] }).outcome, 'overlay');
  assert.equal(classify(base, { ...base, groups: '["g"]' }).outcome, 'toggle');
  assert.equal(classify(base, { ...base, sig: '2' }).outcome, 'changed');
  // A player that counts the clicks it had nothing for is believed over a page that moved.
  assert.equal(classify({ ...base, misses: 0 }, { ...base, sig: '2', misses: 1 }).outcome, 'dead');
  // What the player said before the click: the screen already showing, a zoom button, a disabled control.
  assert.deepEqual(classify(base, { ...base }, { how: 'current' }), { outcome: 'inert', why: 'current' });
  assert.deepEqual(classify(base, { ...base }, { how: null, disabled: true }), { outcome: 'inert', why: 'disabled' });
  assert.deepEqual(classify(base, { ...base }, { how: 'zoom' }), { outcome: 'changed', why: 'zoom' });
  assert.equal(classify(base, { ...base }, { how: null }).outcome, 'dead');
  assert.equal(classify({ ...base, misses: 0 }, { ...base, misses: 1 }, { how: 'current' }).outcome, 'dead');
});

const flow = {
  apps: [{ id: 'a', on: [{ click: { sel: 'nav a' }, to: 'nav', when: ['s1'] }] }],
  streams: { st: { to: 'sent' } },
  states: {
    s1: { app: 'a', on: [{ click: { sel: 'a.row' }, to: 's2' }] },
    s2: { app: 'a', on: [{ type: { sel: '#q' }, to: 's2t' }] },
    s2t: { app: 'a', on: [{ enter: { sel: '#q' }, stream: 'st' }, { click: { sel: 'button[aria-label="Send"]' }, typedFrom: { sel: '#q' }, stream: 'st' }] },
    sent: { app: 'a' }, nav: { app: 'a' }, off: { app: 'a' },
    w: { app: 'a', on: [{ click: { sel: 'button', text: 'Escalate' }, typedFrom: { sel: '#s' }, to: 'x' }] }, x: { app: 'a' },
  },
  path: [{ app: 'a', checkpoint: 's1' }, { click: { sel: 'a.row' }, checkpoint: 's2' }, { type: { sel: '#q' }, text: 'hi there', checkpoint: 's2t' }, { enter: { sel: '#q' }, checkpoint: 'sent' },
    { type: { sel: '#s' }, text: 'INV', checkpoint: 'w' }],
};

test('failScope: the path\'s screens and the ones its recorded clicks reach', () => {
  const { path, scope } = failScope(flow);
  assert.deepEqual([...path].sort(), ['s1', 's2', 's2t', 'sent', 'w']);
  assert.ok(scope.has('nav') && scope.has('x') && !scope.has('off'));
});

test('composerFields: fields the path sends from, not a result the typed text picks', () => {
  assert.deepEqual(composerFields(flow), [{ app: 'a', field: { sel: '#q' }, text: 'hi there', typed: 's2t', sent: 'sent', button: { sel: 'button[aria-label="Send"]' }, step: 2, from: 's2' }]);
});

test('isOpened and exitsFor: what was opened, and the ways out to try', () => {
  assert.equal(isOpened({}, { menus: 1 }, false), 'menu');
  assert.equal(isOpened({ esc: 'x' }, {}, false), 'escape');
  assert.equal(isOpened({}, { breadcrumbs: 1 }, true), 'detail');
  assert.equal(isOpened({}, { breadcrumbs: 1 }, false), null);
  const ctl = [c('x', { exit: 'close', inPopup: true }), c('page-close', { exit: 'close' }), c('back', { exit: 'back' }), c('crumb', { exit: 'breadcrumb' }), c('win', { exit: 'close', windowCtl: true })];
  assert.deepEqual(exitsFor('menu', ctl, { x: 1, y: 1 }).map(e => e.how + (e.control ? ':' + e.control.id : '')), ['Escape', 'click outside', 'close:x']);
  assert.deepEqual(exitsFor('detail', ctl, null).map(e => e.how + (e.control ? ':' + e.control.id : '')), ['Escape', 'close:x', 'close:page-close', 'back:back', 'breadcrumb:crumb']);
});

test('likelyDead: the dead clicks a presenter hits first', () => {
  const dead = [{ app: 'a', c: c('New', { name: 'New' }) }, { app: 'a', c: c('r', { role: 'link', inList: true }) }, { app: 'a', c: c('Help', { name: 'Help' }) }, { app: 'a', c: c('Issues', { name: 'Issues' }) }];
  assert.deepEqual(likelyDead(dead, [{ app: 'a', c: c('Issues', { name: 'Issues' }) }]), ['New or Send', 'a row of a list', null, 'works on another screen']);
});

test('popupOff: a menu sits against its control on the side it opens to, on screen', () => {
  const ctl = { x: 1108, y: 430, w: 99, h: 28 };
  assert.equal(popupOff(ctl, { side: 'bottom', x: 1108, y: 466, w: 272, h: 75 }, 1600, 900), null);
  assert.equal(popupOff(ctl, { side: 'top', x: 1065, y: 400, w: 186, h: 26 }, 1600, 900), null);
  // The model menu replayed where it was captured: 227 px below its control.
  assert.match(popupOff(ctl, { side: 'bottom', x: 1101, y: 685, w: 272, h: 75 }, 1600, 900), /227 px from the control's bottom edge/);
  assert.match(popupOff(ctl, { side: 'bottom', x: 200, y: 462, w: 100, h: 40 }, 1600, 900), /beside the control/);
  assert.match(popupOff(ctl, { side: 'bottom', x: 1500, y: 466, w: 272, h: 75 }, 1600, 900), /off screen/);
  // No side given: the nearest one.
  assert.equal(popupOff(ctl, { side: null, x: 1210, y: 420, w: 120, h: 60 }, 1600, 900), null);
});
