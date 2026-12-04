import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinFolders, joinTakes } from './join.mjs';

const take = (app, extra = {}) => ({
  rec: {
    opts: { mode: 'checkpoints' }, viewport: { width: 1600, height: 900 }, apps: [{ id: app, start: 'c001', end: 'c002' }],
    states: {
      c001: { app, snap: 'c001', on: [{ click: { sel: 'button', sdn: 4 }, to: 'c002' }, { type: { sel: 'input', sdn: 2 }, to: 'c001-typed' }] },
      'c001-typed': { app, snap: 'c001-typed', on: [{ type: { sel: 'input', sdn: 2 }, empty: 'c001' }, { enter: { sel: 'input', sdn: 2 }, stream: 's001' }], typedOf: { base: 'c001', key: 'k' } },
      c002: { app, snap: 'c002', on: [], esc: 'c001' },
    },
    streams: { s001: { raw: 's001', to: 'c002', frames: [0, 4] } },
    path: [{ app, checkpoint: 'c001' }, { click: { sel: 'button', sdn: 4 }, checkpoint: 'c002' }, { key: 'Escape', checkpoint: 'c001' }],
    beats: [{ label: 'start', active: app, states: { [app]: 'c001' } }, { label: `${app}: c002`, active: app, states: { [app]: 'c002' } }],
    notes: [], drags: [], ...extra,
  },
  snaps: ['c001', 'c001-typed', 'c002'], streams: ['s001'],
});

test('two takes join into one recording: the second take\'s ids that the first has are renamed wherever they\'re named', () => {
  const { rec, maps } = joinTakes([take('foundry'), take('waypoint')]);
  assert.deepEqual(rec.apps.map(a => [a.id, a.start, a.end]), [['foundry', 'c001', 'c002'], ['waypoint', 't2-c001', 't2-c002']]);
  const w = rec.states['t2-c001'];
  assert.equal(w.app, 'waypoint'); assert.equal(w.snap, 't2-c001'); assert.equal(w.on[0].to, 't2-c002');
  assert.equal(rec.states['t2-c001-typed'].on[0].empty, 't2-c001');
  assert.equal(rec.states['t2-c001-typed'].on[1].stream, 't2-s001');
  assert.equal(rec.states['t2-c001-typed'].typedOf.base, 't2-c001');
  assert.equal(rec.states['t2-c002'].esc, 't2-c001');
  assert.deepEqual(rec.streams['t2-s001'], { raw: 't2-s001', to: 't2-c002', frames: [0, 4] });
  assert.equal(rec.streams.s001.to, 'c002');
  assert.deepEqual(maps[1], { snaps: { c001: 't2-c001', 'c001-typed': 't2-c001-typed', c002: 't2-c002' }, streams: { s001: 't2-s001' } });
  // The path goes on from the first take's last step to a switch to the second take's app.
  assert.deepEqual(rec.path.map(p => p.checkpoint), ['c001', 'c002', 'c001', 't2-c001', 't2-c002', 't2-c001']);
  assert.equal(rec.path[3].app, 'waypoint');
  // Every beat names every app: before its take, an app's start; after, where its take ended.
  assert.deepEqual(rec.beats.map(b => b.states), [
    { foundry: 'c001', waypoint: 't2-c001' }, { foundry: 'c002', waypoint: 't2-c001' },
    { foundry: 'c002', waypoint: 't2-c001' }, { foundry: 'c002', waypoint: 't2-c002' }]);
});

test('an app in two takes, or a take that isn\'t a checkpoint recording, isn\'t joined', () => {
  assert.throws(() => joinTakes([take('foundry'), take('foundry')]), /foundry is in more than one take/);
  assert.throws(() => joinTakes([take('foundry'), take('waypoint', { opts: {} })]), /take 2 isn't a checkpoint recording/);
  assert.throws(() => joinTakes([take('foundry'), take('waypoint', { opts: { mode: 'checkpoints' }, sides: { clicks: [{ page: 'p1' }] } })]), /take 2 has side captures/);
});

test('a joined recording joined again with a third take: the third take\'s ids never land on one the joined recording has', () => {
  const first = joinTakes([take('foundry'), take('waypoint')]).rec;
  const again = { rec: first, snaps: Object.values(first.states).map(s => s.snap), streams: Object.values(first.streams).map(s => s.raw) };
  const { rec } = joinTakes([again, take('teams')]);
  // Each app's answer is still its own, and its states its own.
  assert.equal(rec.streams['t2-s001'].to, 't2-c002');
  assert.equal(rec.states['t2-c002'].app, 'waypoint');
  const teams = rec.apps.find(a => a.id === 'teams');
  assert.equal(rec.states[teams.start].app, 'teams');
  const typed = rec.states[teams.start].on.find(t => t.type).to;
  const teamsStream = rec.states[typed].on.find(t => t.enter).stream;
  assert.equal(rec.states[rec.streams[teamsStream].to].app, 'teams');
  assert.notEqual(teamsStream, 't2-s001');
});

test('join writes only into a new or empty folder, and never removes a take', () => {
  const dir = mkdtempSync(join(tmpdir(), 'join-test-'));
  try {
    const raw = (name, app) => {
      const d = join(dir, name), t = take(app);
      for (const sub of ['snaps', 'streams/s001']) mkdirSync(join(d, sub), { recursive: true });
      for (const id of t.snaps) writeFileSync(join(d, 'snaps', `${id}.json`), JSON.stringify({ id, docs: [] }));
      writeFileSync(join(d, 'streams', 's001', '0000.json'), '{}');
      writeFileSync(join(d, 'recording.json'), JSON.stringify(t.rec));
      return d;
    };
    const a = raw('a', 'foundry'), b = raw('b', 'waypoint');
    // A folder with something in it is refused, and what's there stays.
    const busy = join(dir, 'busy'); mkdirSync(busy); writeFileSync(join(busy, 'keep.txt'), 'mine');
    assert.throws(() => joinFolders([a, b], busy), /isn't empty/);
    assert.equal(readFileSync(join(busy, 'keep.txt'), 'utf8'), 'mine');
    // A take where a staging folder could be named after the output (.out.joining…) stays as it is.
    const decoy = raw('.out.joining', 'teams');
    joinFolders([a, b], join(dir, 'out'));
    assert.ok(readFileSync(join(decoy, 'recording.json'), 'utf8').includes('teams'));
    assert.deepEqual(readdirSync(join(dir, 'out', 'streams')).sort(), ['s001', 't2-s001']);
    assert.deepEqual(readdirSync(dir).filter(f => f.includes('joining-')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
