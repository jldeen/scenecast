import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileFlow, finishFlow, validate } from './flow.mjs';
import { loadDemo } from '../lib/demo.mjs';

test('app shortcuts cannot collide with focus, next or fill', () => {
  const flow = key => ({
    apps: [{ id: 'app', key }],
    states: { start: { app: 'app', snap: 'start' } },
    beats: [{ active: 'app', states: { app: 'start' } }],
  });

  for (const key of ['F', 'f', 'N', 'P', '1', '?']) {
    assert.ok(validate(flow(key)).some(p => p.startsWith('app key')), key);
  }
  assert.deepEqual(validate(flow('A')), []);
});

test('flow finishing applies overrides before focus points', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', apps: [{ id: 'a', key: 'A' }] }));
  const recording = { states: { start: { app: 'a', snap: 'start' } }, beats: [{ active: 'a', states: { a: 'start' } }] };
  writeFileSync(join(dir, 'recording.json'), JSON.stringify(recording));
  const demo = loadDemo(dir);
  const { flow } = await compileFlow(demo);
  writeFileSync(join(dir, 'flow.overrides.mjs'), "export default flow => { flow.custom = 'edited'; };\n");
  writeFileSync(join(dir, 'focus.mjs'), "export default flow => [{ id: flow.custom, app: 'a', states: ['start'], find: 'text', beat: 0 }];\n");
  const result = await finishFlow(demo, flow, recording);
  assert.deepEqual(result.problems, []);
  assert.equal(result.flow.focus[0].id, 'edited');
  assert.deepEqual(result.flow.modules, ['/app/focus-module.js']);
});

test('focus points follow wording and date edits', async () => {
  const { focusAfterEdits } = await import('./flow.mjs');
  const states = { a: { snap: 'a' }, b: { snap: 'b' } };
  const points = [
    { id: 'p1', states: ['a'], find: 'The earliest is due Friday.' },
    { id: 'p2', states: ['b'], union: ['due Friday', { text: 'Friday', up: 1 }, { sel: 'button' }] },
  ];
  const out = focusAfterEdits(points, [{ replace: ['Friday', 'Monday'] }], states);
  assert.equal(out[0].find, 'The earliest is due Monday.');
  assert.deepEqual(out[1].union, ['due Monday', { text: 'Monday', up: 1 }, { sel: 'button' }]);
  // An edit for some captures only changes the points on them.
  const only = focusAfterEdits(points, [{ replace: ['Friday', 'Monday'], in: ['b'] }], states);
  assert.equal(only[0].find, 'The earliest is due Friday.');
  assert.equal(only[1].union[0], 'due Monday');
  assert.equal(points[0].find, 'The earliest is due Friday.');
  // A dropRow takes rows out of pages; it leaves a point's words alone.
  assert.equal(focusAfterEdits([{ id: 'p', states: ['a'], find: 'Expert' }], [{ dropRow: 'Expert' }], states)[0].find, 'Expert');
});

test('a newer take (Record again) replaces the demo\'s copy of the recording', async t => {
  // Jessica's Mac, Nov 20: the second recording (11 screens) was built as the first (14) because the demo folder's
  // recording.json from the first build won over the raw one.
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const raw = join(dir, 'raw');
  mkdirSync(raw);
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', raw, apps: [{ id: 'a', key: 'A' }] }));
  const take = id => ({ states: { [id]: { app: 'a', snap: id } }, beats: [{ active: 'a', states: { a: id } }] });
  writeFileSync(join(raw, 'recording.json'), JSON.stringify(take('first')));
  assert.ok((await compileFlow(loadDemo(dir))).flow.states.first);
  const later = new Date(Date.now() + 5000);
  writeFileSync(join(raw, 'recording.json'), JSON.stringify(take('second')));
  utimesSync(join(raw, 'recording.json'), later, later);
  const { flow } = await compileFlow(loadDemo(dir));
  assert.ok(flow.states.second && !flow.states.first, Object.keys(flow.states).join());
});

test('focus points from an earlier script that don\'t fit a new take are left out, not a failed build', async t => {
  // Nov 20: a new Record for me take had fewer beats than the last script, and Build stopped on its focus point.
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', apps: [{ id: 'a', key: 'A' }] }));
  const recording = { states: { start: { app: 'a', snap: 'start' } }, beats: [{ active: 'a', states: { a: 'start' } }] };
  writeFileSync(join(dir, 'recording.json'), JSON.stringify(recording));
  writeFileSync(join(dir, 'focus.json'), JSON.stringify({ points: [
    { id: 'keep', app: 'a', states: ['start'], find: 'x', beat: 0 },
    { id: 'old-beat', app: 'a', states: ['start'], find: 'x', beat: 4 },
    { id: 'old-screen', app: 'a', states: ['gone'], find: 'x', beat: 0 },
  ] }));
  const demo = loadDemo(dir);
  const { flow } = await compileFlow(demo);
  const result = await finishFlow(demo, flow, recording);
  assert.deepEqual(result.flow.focus.map(p => p.id), ['keep']);
  assert.deepEqual(result.problems, []);
  assert.ok(result.flow.notes.some(n => /old-beat, old-screen/.test(n)));
});

test('a take recorded in a narrower window: compared at its size, zoom bands below it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', raw: 'raw', viewport: { width: 1920, height: 1080, dpr: 2 }, apps: [{ id: 'chat', key: 'C' }] }));
  mkdirSync(join(dir, 'raw'));
  const recording = {
    viewport: { width: 1374, height: 733, dpr: 2.2 },
    states: { start: { app: 'chat', snap: 'start' } }, beats: [{ active: 'chat', states: { chat: 'start' } }],
    sides: { zoom: [
      { app: 'chat', state: 'start', snap: 'v150-start', z: 150, vw: 916, bw: 1374, pw: 1099 },
      { app: 'chat', state: 'start', snap: 'v200-start', z: 200, vw: 687, pw: 916 },
    ] },
  };
  writeFileSync(join(dir, 'raw', 'recording.json'), JSON.stringify(recording));
  writeFileSync(join(dir, 'raw', 'viewport.json'), JSON.stringify(recording.viewport));
  const demo = loadDemo(dir);
  // demo.json says 1920 × 1080 @2 (as the app writes it): the recorded window wins.
  assert.deepEqual(demo.cfg.viewport, { width: 1374, height: 733, dpr: 2.2 });
  const { flow } = await compileFlow(demo);
  // The same numbers as the Rust compiler's test (flow.rs): no band at or above the 1374 window.
  assert.deepEqual(flow.apps[0].layout.responsive[0].bands.map(b => b.below), [1008, 802]);
});

test('a renamed control is clicked by its new name, in the path and in each state', async () => {
  const { targetsAfterEdits } = await import('./flow.mjs');
  const flow = {
    edits: [{ replace: ['Contract Policy Analyst', 'Contract Policy Expert'] }, { replace: ['Run 5', 'Run five'], in: ['other'] }],
    states: { start: { app: 'a', snap: 'start', on: [{ click: { sel: 'a', text: 'Contract Policy Analyst - 1 Baseline' } }, { hover: { role: 'link', name: 'Run 5' } }] } },
    path: [{ app: 'a', checkpoint: 'start' }, { click: { sel: 'a', text: 'Contract Policy Analyst - 1 Baseline' } }],
  };
  targetsAfterEdits(flow);
  assert.equal(flow.states.start.on[0].click.text, 'Contract Policy Expert - 1 Baseline');
  assert.equal(flow.path[1].click.text, 'Contract Policy Expert - 1 Baseline');
  assert.equal(flow.states.start.on[1].hover.name, 'Run 5', 'an edit for another screen leaves it');
  const words = { edits: [{ replace: ['Old name', 'New name'] }], states: {}, path: [
    { click: { sel: 'button[aria-label="Old name"]', label: 'Old name' } }, { hover: { textStarts: 'Old name is' } },
    { enter: { sel: "[title='Old name']", text: 'Old name' } }, { clear: { name: 'Old name' } }] };
  targetsAfterEdits(words);
  assert.deepEqual(words.path, [
    { click: { sel: 'button[aria-label="New name"]', label: 'New name' } }, { hover: { textStarts: 'New name is' } },
    { enter: { sel: "[title='New name']", text: 'New name' } }, { clear: { name: 'New name' } }]);
  // A step's checkpoint is where it lands: its target is on the screen before (an edit for that screen applies).
  const hop = { edits: [{ replace: ['Open', 'Launch'], in: ['a'] }, { replace: ['Open', 'Start'], in: ['b'] }], states: { a: { snap: 'a' }, b: { snap: 'b' } },
    path: [{ checkpoint: 'a' }, { click: { text: 'Open' }, checkpoint: 'b' }, { click: { text: 'Open' } }] };
  targetsAfterEdits(hop);
  assert.deepEqual(hop.path.slice(1).map(s => s.click.text), ['Launch', 'Start']);
  // Escapes already in a selector stay as they are; only new words are escaped.
  const esc = { edits: [{ replace: ['Old', 'New "one"'] }], states: {}, path: [{ click: { sel: 'a[aria-label="Open \\"quoted\\" item"]' } }, { click: { sel: 'b[title="Old"]' } }] };
  targetsAfterEdits(esc);
  assert.deepEqual(esc.path.map(s => s.click.sel), ['a[aria-label="Open \\"quoted\\" item"]', 'b[title="New \\"one\\""]']);
  const dropped = { edits: [{ dropRow: 'Expert' }], states: { s: { snap: 's', on: [{ click: { text: 'Expert' } }] } }, path: [] };
  targetsAfterEdits(dropped);
  assert.equal(dropped.states.s.on[0].click.text, 'Expert', 'a dropRow leaves a target\'s words');
  // A shared control holds its screen's own matcher: a new name that holds the old one is applied once.
  const m = { text: 'New' }, other = { text: 'New' };
  const shared = { edits: [{ replace: ['New', 'New chat'] }], states: { pr: { snap: 'pr', on: [{ click: m }] }, q: { snap: 'q', on: [{ click: other }] } },
    apps: [{ shared: [{ click: m, alt: [other], from: 'pr' }] }], path: [] };
  targetsAfterEdits(shared);
  assert.deepEqual([m.text, other.text], ['New chat', 'New chat']);
});
