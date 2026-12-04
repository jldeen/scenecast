import test from 'node:test';
import assert from 'node:assert/strict';
import { controlsStep, controlKey, CLOSE } from './controls.mjs';

const MSG = { sel: 'div[aria-label="Message"]' };
const flow = () => ({
  apps: [{ id: 'c', on: [] }],
  streams: { s1: { to: 'answer' }, s2: { to: 'answer2' } },
  states: {
    start: { app: 'c', snap: 'start', on: [] },
    pr: { app: 'c', snap: 'pr', on: [{ click: { sel: 'button', text: 'New' }, to: 'new' }] },
    menu: { app: 'c', snap: 'menu', esc: 'pr', on: [] },
    new: { app: 'c', snap: 'new', on: [{ click: { sel: 'button[aria-label="Toggle sidebar"]' }, to: 'collapsed' }, { type: MSG, to: 'typed' }] },
    collapsed: { app: 'c', snap: 'collapsed', on: [] },
    typed: { app: 'c', snap: 'typed', on: [{ type: MSG, empty: 'new' }, { enter: MSG, stream: 's1' }] },
    answer: { app: 'c', snap: 'answer', on: [{ type: MSG, to: 'typed2' }] },
    typed2: { app: 'c', snap: 'typed2', on: [{ click: { sel: 'button[aria-label="Send message"]' }, typedFrom: MSG, stream: 's2' }] },
    answer2: { app: 'c', snap: 'answer2', on: [] },
    dialog: { app: 'c', snap: 'dialog', on: [{ click: { sel: 'button[aria-label="Close"]' }, to: 'pr' }] },
  },
});
const shared = (f, kind, name) => (f.apps[0].shared || []).filter(t => t[kind] && controlKey(kind, t[kind]).endsWith('|' + name.toLowerCase()));

test('Enter and Send do the same; Escape and Close do the same', () => {
  const f = flow(); controlsStep(f);
  const send = f.states.typed.on.find(t => t.click);
  assert.equal(send.stream, 's1'); assert.deepEqual(send.typedFrom, MSG);
  const enter = f.states.typed2.on.find(t => t.enter);
  assert.equal(enter.stream, 's2'); assert.deepEqual(enter.enter, MSG);
  assert.deepEqual(f.states.menu.on.find(t => t.click).click, CLOSE);
  assert.equal(f.states.menu.on.find(t => t.click).to, 'pr');
  assert.equal(f.states.dialog.escClose.to, 'pr');
});

test('a recorded control works on every other screen, its own transitions winning', () => {
  const f = flow();
  f.states.answer2.on.push({ click: { sel: 'button', text: 'New' }, to: 'new', scroll: 'keep' });
  controlsStep(f);
  const [nw] = shared(f, 'click', 'New');
  assert.equal(nw.to, 'new');
  assert.ok(nw.when.includes('start') && nw.when.includes('typed'));
  assert.ok(!nw.when.includes('pr') && !nw.when.includes('answer2') && !nw.when.includes('new'));
  // the same control by role and name: a link's label or its text
  const g = flow();
  g.states.pr.on.push({ click: { sel: 'a[aria-label="Agents"]' }, to: 'start' });
  g.states.answer.on.push({ click: { sel: 'a', text: 'Agents' }, to: 'start' });
  controlsStep(g);
  const [ag] = shared(g, 'click', 'Agents');
  assert.ok(!ag.when.includes('answer') && ag.alt.length === 1);
});

test('typing goes forward only when recorded to different places; toggles and sends stay put', () => {
  const f = flow(); controlsStep(f);
  const typing = shared(f, 'type', 'Message');
  const to = id => (typing.find(t => t.when.includes(id)) || {}).to;
  assert.equal(to('start'), 'typed');
  assert.equal(to('pr'), 'typed');
  assert.equal(to('answer2'), undefined);
  assert.deepEqual(shared(f, 'click', 'Toggle sidebar'), []);
  assert.deepEqual(shared(f, 'click', 'Send message'), []);
  assert.deepEqual(shared(f, 'enter', 'Message'), []);
});

test('off by demo.json engine.shareControls or the hand edits', () => {
  for (const [f, cfg] of [[flow(), { engine: { shareControls: false } }], [Object.assign(flow(), { shareControls: false }), {}]]) {
    assert.equal(controlsStep(f, cfg), null);
    assert.equal(f.apps[0].shared, undefined);
    assert.equal(f.states.dialog.esc, undefined);
  }
});

test('a recorded Close never becomes Escape by itself; Escape\'s Close is only an overlay\'s own', () => {
  const f = flow();
  f.states.pr.on.push({ click: { sel: 'button[aria-label="Close issue"]' }, to: 'start' });
  f.states.answer.on.push({ click: { sel: 'button[aria-label="Settings"]' }, to: 'start' });
  controlsStep(f);
  // "Close issue" isn't Escape: at most escClose, which the player presses only while it's an open overlay's own
  // Close (nav.test.mjs isOverlayClose); a page's "Close issue" never is.
  assert.equal(f.states.pr.esc, undefined);
  assert.equal(f.states.answer.escClose, undefined);
  assert.deepEqual(f.states.dialog.escClose, { click: { sel: 'button[aria-label="Close"]' }, to: 'pr' });
  assert.equal(f.states.dialog.esc, undefined);
  assert.ok(CLOSE.in && CLOSE.overlayClose);
});

test('typing recorded to one place is never shared backwards', () => {
  const f = {
    apps: [{ id: 'c' }], streams: { s1: { to: 'answer' } },
    states: {
      new: { app: 'c', snap: 'new', on: [{ type: MSG, to: 'typed' }] },
      typed: { app: 'c', snap: 'typed', on: [{ enter: MSG, stream: 's1' }] },
      answer: { app: 'c', snap: 'answer', on: [] },
      trace: { app: 'c', snap: 'trace', on: [] },
    },
  };
  controlsStep(f);
  assert.deepEqual(f.apps[0].shared || [], []);
  // a click (nav) still goes back
  f.states.trace.on.push({ click: { sel: 'a', text: 'Home' }, to: 'new' }); delete f.shareControls; f.apps[0].shared = undefined;
  controlsStep(f);
  assert.deepEqual(f.apps[0].shared.find(t => t.click).when, ['typed', 'answer']);
});

test('Send pairs with Enter only where the page has a Send button', () => {
  const f = flow();
  f.states.search = { app: 'c', snap: 'search', on: [{ enter: { sel: 'input[aria-label="Search tools by name"]' }, to: 'start' }] };
  const pages = { typed: '<div aria-label="Message"></div><button aria-label="Send message"></button>', search: '<input aria-label="Search tools by name">' };
  controlsStep(f, {}, { capture: snap => pages[snap] ?? null });
  assert.ok(f.states.typed.on.some(t => t.click && t.paired === 'enter'));
  assert.ok(!f.states.search.on.some(t => t.click));
});

test('an in-place toggle recorded one way goes back the other', () => {
  const f = flow(); controlsStep(f);
  const back = f.states.collapsed.on.find(t => t.paired === 'toggle');
  assert.deepEqual(back.click, { sel: 'button[aria-label="Toggle sidebar"]' });
  assert.equal(back.to, 'new');
  assert.equal(f.states.new.on.filter(t => t.click && /Toggle/.test(t.click.sel)).length, 1);
  // Its own matcher: a wording edit for one screen's capture doesn't rename the other's.
  assert.notEqual(back.click, f.states.new.on.find(t => t.click && /Toggle/.test(t.click.sel)).click);
});

test('in-place toggles recorded as pairs are grouped for the player to make the other half', () => {
  const f = flow(); controlsStep(f);
  assert.deepEqual(f.apps[0].toggles, [{ click: { sel: 'button[aria-label="Toggle sidebar"]' }, pairs: [['new', 'collapsed']] }]);
});
