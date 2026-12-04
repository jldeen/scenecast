import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickBand, bandAction } from './bands.js';

// Foundry's Train wizard (7410): its own capture at 1600, and 110–200% zoom captures laid out at 1454 … 800.
const choices = [
  { variant: null, width: 1600 },
  { variant: 'v110', width: 1454, below: 1528 }, { variant: 'v125', width: 1280, below: 1368 },
  { variant: 'v150', width: 1067, below: 1174 }, { variant: 'v175', width: 914, below: 991 }, { variant: 'v200', width: 800, below: 857 },
];
const at = vw => (pickBand(choices, vw) || {}).variant;

test('bands: the widest capture laid out at no more than the window, flexed up to it', () => {
  assert.equal(at(1600), null);
  assert.equal(at(1920), null);
  // Her laptop at 110%: its own zoom.
  assert.equal(at(1454), 'v110');
  // Between captures, the narrower one (it grows to fit), never the one laid out wider than the window: at 1024 the
  // 150% capture is laid out for 1067 and cut its fields' chevrons.
  assert.equal(at(1024), 'v175');
  assert.equal(at(960), 'v175');
  assert.equal(at(853), 'v200');
  assert.equal(at(1550), 'v110');
  // Narrower than every capture: the narrowest.
  assert.equal(at(756), 'v200');
});

test('bands: a capture whose width is unknown goes by its threshold', () => {
  const old = choices.map(c => ({ ...c, width: c.variant === 'v150' ? 0 : c.width }));
  assert.equal(pickBand(old, 1024).variant, 'v150');
  assert.equal(pickBand(old, 1600).variant, null);
});

test('bands: a window switched live, then steps: each screen gets the band its width wants, even when its capture loads late', () => {
  // The player's pass, as shell.js runs it: pick by width, then act; a 'wait' is run again once the capture loads.
  const part = { band: null, gen: 0 };
  const loaded = new Set();
  const pass = (state, vw, gen) => {
    const want = (pickBand(choices.map(c => ({ ...c, variant: c.variant && `${c.variant}-${state}` })), vw) || {}).variant || null;
    const a = bandAction({ want, have: part.band, haveGen: part.gen, gen, ready: !want || loaded.has(want) });
    if (a === 'morph') { part.band = want; part.gen = gen; }
    return { a, want };
  };
  // Her laptop at 1322 wide (the 125% capture fits), then a 1080p display at 2x (960): the 175% capture.
  let gen = 1;
  assert.equal(pass('06', 1322, gen).want, 'v125-06');
  for (const [i, s] of ['07', '08', '09', '10', '09'].entries()) {
    gen++;
    // Every other step's pass runs before its capture is in (as under load); the rest have it already.
    if (i % 2) loaded.add(`v175-${s}`);
    const late = !loaded.has(`v175-${s}`);
    const first = pass(s, 960, gen);
    assert.equal(first.want, `v175-${s}`);
    if (late) { assert.equal(first.a, 'wait'); loaded.add(first.want); assert.equal(pass(s, 960, gen).a, 'morph'); }
    else { assert.equal(first.a, 'morph'); assert.equal(pass(s, 960, gen).a, 'keep'); }
    assert.equal(part.band, `v175-${s}`);
  }
});

test("bands: an earlier screen's band left on the part isn't this screen's", () => {
  // Foundry after ⌥N×36: the part still says v175-03-traces when 10-monitor's morph has put its own capture in.
  // The pass is given no band for a marker from an older generation (shell.js), so 10's capture is waited for and
  // swapped in, not taken as on.
  assert.equal(bandAction({ want: 'v175-10', have: null, haveGen: 12, gen: 13, ready: false }), 'wait');
  assert.equal(bandAction({ want: 'v175-10', have: null, haveGen: 12, gen: 13, ready: true }), 'morph');
  // The same band after a step is this screen's capture again, so it's swapped in fresh, not kept.
  assert.equal(bandAction({ want: 'v175-09', have: 'v175-09', haveGen: 12, gen: 13, ready: true }), 'morph');
  assert.equal(bandAction({ want: null, have: null, haveGen: 12, gen: 13, ready: true }), 'none');
});
