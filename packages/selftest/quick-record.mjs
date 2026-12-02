// Quick record against the usual take, on the fixture in the capture browser: the selftest's record phase run twice
// (selftest.mjs --capture --record-only), the usual way and with capture.quick, and the two recordings compared. The
// same steps must give the same states, path, beats and streams; every side state the usual take found on a screen
// quick record swept (in the background, or in the tab at stop) must be there too; the background windows wrote
// nothing; and the steps' own time is measured both ways.
//   node packages/selftest/quick-record.mjs
import './reap.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { browserApp } from '@stuntdouble/capture/browser.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ': ' + String(detail).slice(0, 1500) : ''}`); if (!ok) failed++; };
// The capture browser's own platforms (as capture-browser.mjs): a real Chrome's windows need a display.
if (!['darwin', 'win32'].includes(process.platform)) { console.log('SKIP quick record: macOS and Windows only'); process.exit(0); }
if (!browserApp('chrome')) { console.log('SKIP quick record: no Chrome installed'); process.exit(0); }

const work = mkdtempSync(join(tmpdir(), 'scenecast-quick-record-'));
function take(quick) {
  const keepFile = join(work, quick ? 'quick.txt' : 'usual.txt');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join(HERE, 'selftest.mjs'), '--capture', '--record-only'], {
    stdio: 'inherit', env: { SCENECAST_SELFTEST_PORT_SHIFT: '200', ...process.env, SCENECAST_SELFTEST_KEEP: keepFile, SCENECAST_CAPTURE_QUICK: quick ? '1' : '0' },
  });
  const tmp = existsSync(keepFile) ? readFileSync(keepFile, 'utf8').trim() : null;
  const raw = tmp && join(tmp, 'raw');
  const rec = raw && existsSync(join(raw, 'recording.json')) ? JSON.parse(readFileSync(join(raw, 'recording.json'), 'utf8')) : null;
  const times = tmp && existsSync(join(tmp, 'times.json')) ? JSON.parse(readFileSync(join(tmp, 'times.json'), 'utf8')) : {};
  return { code: r.status, tmp, raw, rec, times, secs: Math.round((Date.now() - t0) / 1000) };
}

const usual = take(false), quick = take(true);
try {
  check('the usual take records', usual.code === 0 && !!usual.rec, usual.tmp);
  check('the quick take records', quick.code === 0 && !!quick.rec, quick.tmp);
  if (usual.rec && quick.rec) {
    const U = usual.rec, Q = quick.rec;
    check('the same states', isDeepStrictEqual(Object.keys(U.states).sort(), Object.keys(Q.states).sort()), JSON.stringify([Object.keys(U.states), Object.keys(Q.states)]));
    check('the same path', isDeepStrictEqual(U.path, Q.path), JSON.stringify([U.path, Q.path]));
    check('the same beats', isDeepStrictEqual(U.beats, Q.beats), JSON.stringify([U.beats, Q.beats]));
    check('the same streams', isDeepStrictEqual(Object.keys(U.streams).sort(), Object.keys(Q.streams).sort()) && Object.values(Q.streams).every(s => U.streams[s.raw] && U.streams[s.raw].to === s.to), JSON.stringify([U.streams, Q.streams]));
    // Side states by the screen they belong to: every kind the build reads (raw/recording.json sides).
    const at = (sides, kind) => (sides[kind] || []).map(x => ({ state: x.state || x.base || String(x.page || '').replace(/-frame\d+$/, ''), key: `${kind} ${x.page || x.snap || x.state}${x.handle ? ' ' + x.handle : ''}${kind === 'clicks' ? ' ' + (x.results || []).filter(r => r.restore).map(r => r.name).sort().join('|') : ''}` }));
    const kinds = ['hovers', 'clicks', 'groups', 'chips', 'zoom', 'lists', 'drags'];
    const all = sides => kinds.flatMap(k => at(sides, k));
    const q = Q.quick || {};
    const skipped = new Set((q.fallbacks || []).filter(f => f.swept === 'skipped').map(f => f.state));
    const qKeys = new Set(all(Q.sides).map(x => x.key));
    const missing = all(U.sides).filter(x => !qKeys.has(x.key));
    const unexplained = missing.filter(x => !skipped.has(x.state));
    console.log(`side states: usual ${all(U.sides).length}, quick ${qKeys.size}; missing ${missing.length} (on screens quick record skipped: ${missing.length - unexplained.length})`);
    for (const f of q.fallbacks || []) console.log(`  ${f.state}: ${f.why} → ${f.swept}`);
    for (const x of missing) console.log(`  missing: ${x.key}`);
    check('every side state the usual take found on a screen quick record swept is there', !unexplained.length, JSON.stringify(unexplained));
    check('hovers, menus, dropdowns and tooltips swept in the background', (Q.autos || []).some(a => a.quick) && (Q.sides.hovers || []).length > 0 && (Q.sides.clicks || []).length > 0, JSON.stringify(Q.autos));
    // The parts the build reads, as files: each hover page's parts and each click audit's base, both ways.
    const parts = raw => readdirSync(raw, { recursive: true }).map(f => String(f).split('\\').join('/')).filter(f => /(^|\/)hov-/.test(f)).sort();
    const uParts = parts(usual.raw), qParts = new Set(parts(quick.raw));
    const lostParts = uParts.filter(f => !qParts.has(f) && ![...skipped].some(s => f.includes(s)));
    check('the same side-state part files, but on skipped screens', !lostParts.length, JSON.stringify(lostParts.slice(0, 20)));
    check('the background windows wrote nothing (their guard held every write)', q.heldWrites === (q.held || []).length, JSON.stringify(q));
    const UT = U.timing || {}, QT = Q.timing || {};
    console.log(`TIME usual: the steps ${usual.times.presenter} s, record stop ${usual.times.recording - usual.times.presenter} s, take ${UT.wallSecs} s (side states in the tab ${UT.sweepSecs} s, recorder ${UT.recorderSecs} s)`);
    console.log(`TIME quick: the steps ${quick.times.presenter} s, record stop ${quick.times.recording - quick.times.presenter} s, take ${QT.wallSecs} s (background ${QT.quickSecs} s, waited for at stop ${QT.quickStopSecs} s, recorder ${QT.recorderSecs} s)`);
    check('quick: the steps take less time than the usual take\'s', quick.times.presenter < usual.times.presenter, `${quick.times.presenter} s vs ${usual.times.presenter} s`);
  }
} finally {
  for (const t of [usual.tmp, quick.tmp]) if (t && !failed) rmSync(t, { recursive: true, force: true });
  if (failed) console.log(`kept: ${usual.tmp} ${quick.tmp}`);
  rmSync(work, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'quick record: all passed');
process.exit(failed ? 1 : 0);
