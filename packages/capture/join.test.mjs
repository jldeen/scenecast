import test from 'node:test';
import assert from 'node:assert/strict';
import { joinTakes } from './join.mjs';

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
