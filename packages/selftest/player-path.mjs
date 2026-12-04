// The player along a recorded path, on a demo made by hand (no browser recording, seconds): ⌥0 starts over as the
// replica opens (a change that came late plays again), the place on the path after a jump is the beat's, ⌥N types
// each typed step's own text and waits for it before the next press, a press waiting its turn is dropped by a jump,
// and the run-through checks only the screens it samples. Two apps: "a" (⌥A) and "b" (no key).
//   node packages/selftest/player-path.mjs [--keep]
import './reap.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { selftestGuard } from './guard.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SCENECAST_BIN ? resolve(process.env.SCENECAST_BIN) : join(KIT, '..', 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
const keep = process.argv.includes('--keep');
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-player-path-'));
await selftestGuard({ tmp });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 800)}` : '')); if (!ok) fails.push(name); };
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

const DEMO = join(tmp, 'pp'), RAW = join(tmp, 'raw');
const ASK = { sel: 'input[aria-label="Ask"]' };
let server = null, browser = null;
try {
  let r = spawnSync(BIN, ['new', 'pp', '--dir', tmp, '--app', 'a=https://a.invalid', '--app', 'b=https://b.invalid'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('scenecast new: ' + r.stderr + r.stdout);
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  cfg.raw = RAW; cfg.viewport = { width: 1200, height: 800, dpr: 1 }; cfg.port = await freePort();
  cfg.apps = cfg.apps.map(a => { const { key, ...rest } = a; return a.id === 'a' ? { ...rest, key: 'A' } : rest; });
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  // Screens: a1 (the start), a1b (a notice came a moment later), a1b-typed, a3 (sent), b1.
  mkdirSync(join(RAW, 'snaps'), { recursive: true });
  const page = (title, body) => ({ key: 'main', parent: null, frameUrl: '', urls: [], inline: {}, meta: { title, url: 'https://a.invalid/', viewport: { w: 1200, h: 800, dpr: 1 }, colorScheme: 'light', customElements: [] },
    html: `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font:16px sans-serif;margin:40px"><h1>${title}</h1>${body}</body></html>` });
  const snaps = {
    a1: page('Start', '<input aria-label="Ask" value="">'),
    a1b: page('Start', '<input aria-label="Ask" value=""><p role="status">A notice</p>'),
    'a1b-typed': page('Start', '<input aria-label="Ask" value="alpha"><p role="status">A notice</p>'),
    a3: page('Sent', '<p>Sent</p>'),
    b1: page('Other app', '<p>B</p>'),
  };
  for (const [id, d] of Object.entries(snaps)) writeFileSync(join(RAW, 'snaps', `${id}.json`), JSON.stringify({ id, docs: [d] }));
  writeFileSync(join(RAW, 'urls.json'), '{}');
  // The screen's text is a later visit's ("beta"); the path's step typed "alpha".
  const fill = [{ ...ASK, value: 'beta' }];
  writeFileSync(join(RAW, 'recording.json'), JSON.stringify({
    kit: 1, opts: { mode: 'checkpoints', ids: true }, viewport: cfg.viewport,
    apps: [{ id: 'a', match: 'a.invalid', start: 'a1', end: 'a1' }, { id: 'b', match: 'b.invalid', start: 'b1', end: 'b1' }],
    states: {
      a1: { app: 'a', snap: 'a1', on: [] },
      a1b: { app: 'a', snap: 'a1b', on: [{ type: ASK, to: 'a1b-typed' }], fill },
      'a1b-typed': { app: 'a', snap: 'a1b-typed', fill, typedOf: { base: 'a1b', key: JSON.stringify(ASK), spec: ASK }, on: [{ type: ASK, empty: 'a1b' }, { enter: ASK, to: 'a3' }] },
      a3: { app: 'a', snap: 'a3', on: [], esc: 'a1' },
      b1: { app: 'b', snap: 'b1', on: [] },
    },
    streams: {},
    path: [{ app: 'a', checkpoint: 'a1' }, { late: true, ms: 300, checkpoint: 'a1b' }, { app: 'b', checkpoint: 'b1' }, { app: 'a', checkpoint: 'a1b' },
      { type: ASK, text: 'alpha', checkpoint: 'a1b-typed' }, { enter: ASK, checkpoint: 'a3' }, { key: 'Escape', checkpoint: 'a1' }],
    beats: [{ label: 'start', active: 'a', states: { a: 'a1', b: 'b1' } }, { label: 'b', active: 'b', states: { a: 'a1b', b: 'b1' } }],
    notes: [], drags: [], sides: {},
  }));
  r = spawnSync(BIN, ['build', '--demo', DEMO], { encoding: 'utf8', timeout: 300000 });
  check('a demo made by hand builds', r.status === 0, r.stdout + r.stderr);

  const URL = `http://127.0.0.1:${cfg.port}/`;
  server = spawn(process.execPath, [join(KIT, 'player', 'serve.mjs'), '--demo', DEMO, '--port', String(cfg.port), '--no-editor'], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1', REPLICA_EXIT_WITH_PARENT: '1' } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(URL + 'manifest.json')).ok) break; } catch (e) {} await sleep(100); }
  browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
  const MOD = process.platform === 'win32' ? 'Control+Alt+' : 'Alt+';
  const open = async () => { const p = await browser.newPage({ viewport: { width: 1200, height: 800 } }); await p.goto(URL); await p.waitForFunction(() => window.d1 && window.d1.state && window.d1.state.active); await p.evaluate(() => window.d1.idle()); return p; };
  const where = p => p.evaluate(() => ({ active: window.d1.state.active, a: window.d1.state.states.a, b: window.d1.state.states.b }));
  const idle = async p => { await p.evaluate(() => window.d1.idle()); await sleep(150); await p.evaluate(() => window.d1.idle()); };

  // ⌥0 starts over as the replica opens: the notice that came a moment after the start comes again.
  const p = await open();
  await p.keyboard.press(MOD + 'Digit0'); await idle(p);
  check('⌥0: a change that came a moment after the start plays again', (await where(p)).a === 'a1b', JSON.stringify(await where(p)));
  // After a jump the place on the path is the beat's, not where loading the other app put it: ⌥N right after ⌥0 takes
  // the path's first step, then switches to b.
  await p.evaluate(async () => { await window.d1.jump(0); window.d1.next(); await window.d1.idle(); });
  const n1 = await where(p);
  await p.evaluate(async () => { window.d1.next(); await window.d1.idle(); });
  const n2 = await where(p);
  check('after ⌥0, ⌥N goes on from the start (its next step, then the switch to b)', n1.a === 'a1b' && n2.active === 'b', JSON.stringify({ n1, n2 }));
  // ⌥N types the typed step's own text, and a press while it's typing waits for it: Enter sends all of it.
  await p.evaluate(async () => { window.d1.next(); await window.d1.idle(); });
  await p.evaluate(() => { const w = window.d1.doc('a').defaultView; w.addEventListener('keydown', e => { if (e.key === 'Enter') window.__sent = e.target.value; }, true); });
  await p.evaluate(async () => { window.d1.next(); await new Promise(r => setTimeout(r, 120)); window.d1.next(); });
  await sleep(1500); await idle(p);
  const sent = await p.evaluate(() => window.__sent);
  check('⌥N types the step\'s own text, and the next press waits until it\'s typed', sent === 'alpha' && (await where(p)).a === 'a3', JSON.stringify({ sent, at: await where(p) }));
  // A press waiting its turn is dropped by a jump: the beat stays as it is.
  // (The flow's beats: 0 Reset, 1 the start, 2 the switch to b.)
  await p.evaluate(async () => { const g = window.d1.go('a', 'a1'); window.d1.next(); window.d1.jump(2); await g; });
  await sleep(600); await idle(p);
  check('a jump drops a ⌥N press that was waiting its turn', (await where(p)).active === 'b', JSON.stringify(await where(p)));
  await p.close();

  // The run-through: each screen it checks is the recording's, and it checks as many as the path has to check.
  r = spawnSync(process.execPath, [join(KIT, 'checks', 'check.mjs'), '--demo', DEMO, '--runs', '1', '--url', URL, '--out', join(tmp, 'check')], { encoding: 'utf8', timeout: 300000 });
  let rep = null; try { rep = JSON.parse(readFileSync(join(tmp, 'check', 'report.json'), 'utf8')); } catch (e) {}
  check('the run-through passes a path with a change that comes late and an app without a key', r.status === 0 && rep && rep.pass && rep.runs[0].screens === rep.steps, rep ? JSON.stringify({ steps: rep.steps, runs: rep.runs }) : r.stdout.slice(-800) + r.stderr.slice(-400));
} catch (e) {
  check('ran to the end', false, e.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
  if (keep || fails.length) console.log(`kept: ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(fails.length ? `${fails.length} FAILED: ${fails.join('; ')}` : 'player path: all passed');
process.exit(fails.length ? 1 : 0);
