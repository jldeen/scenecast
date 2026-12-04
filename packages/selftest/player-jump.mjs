// ⌥N after a jump, and ⌥N presses waiting their turn, on a demo made by hand (no recording, seconds). Two apps: "a"
// (⌥A) and "b"; the path goes a → b → back to a's start screen → a click. After ⌥0, ⌥N goes on from the start (the
// switch to b), not from a's later visit; and a jump drops a press that was waiting for a step under way.
//   node packages/selftest/player-jump.mjs [--keep]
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
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-player-jump-'));
await selftestGuard({ tmp });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 800)}` : '')); if (!ok) fails.push(name); };
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

const DEMO = join(tmp, 'pp'), RAW = join(tmp, 'raw');
let server = null, browser = null;
try {
  let r = spawnSync(BIN, ['new', 'pp', '--dir', tmp, '--app', 'a=https://a.invalid', '--app', 'b=https://b.invalid'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('scenecast new: ' + r.stderr + r.stdout);
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  cfg.raw = RAW; cfg.viewport = { width: 1200, height: 800, dpr: 1 }; cfg.port = await freePort();
  cfg.apps = cfg.apps.map(a => { const { key, ...rest } = a; return a.id === 'a' ? { ...rest, key: 'A' } : rest; });
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  mkdirSync(join(RAW, 'snaps'), { recursive: true });
  const page = (title, body) => ({ key: 'main', parent: null, frameUrl: '', urls: [], inline: {}, meta: { title, url: 'https://a.invalid/', viewport: { w: 1200, h: 800, dpr: 1 }, colorScheme: 'light', customElements: [] },
    html: `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font:16px sans-serif;margin:40px"><h1>${title}</h1>${body}</body></html>` });
  const GO = { sel: 'button[aria-label="Go"]' };
  const snaps = { a1: page('Start', '<button aria-label="Go">Go</button>'), a2: page('Gone', '<p>Gone</p>'), b1: page('Other app', '<p>B</p>') };
  for (const [id, d] of Object.entries(snaps)) writeFileSync(join(RAW, 'snaps', `${id}.json`), JSON.stringify({ id, docs: [d] }));
  writeFileSync(join(RAW, 'urls.json'), '{}');
  writeFileSync(join(RAW, 'recording.json'), JSON.stringify({
    kit: 1, viewport: cfg.viewport,
    apps: [{ id: 'a', match: 'a.invalid', start: 'a1', end: 'a2' }, { id: 'b', match: 'b.invalid', start: 'b1', end: 'b1' }],
    states: { a1: { app: 'a', snap: 'a1', on: [{ click: GO, to: 'a2' }] }, a2: { app: 'a', snap: 'a2', on: [] }, b1: { app: 'b', snap: 'b1', on: [] } },
    streams: {},
    path: [{ app: 'a', checkpoint: 'a1' }, { app: 'b', checkpoint: 'b1' }, { app: 'a', checkpoint: 'a1' }, { click: GO, checkpoint: 'a2' }],
    beats: [{ label: 'start', active: 'a', states: { a: 'a1', b: 'b1' } }, { label: 'b', active: 'b', states: { a: 'a1', b: 'b1' } }],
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

  const p = await open();
  // After a jump the place on the path is the beat's, not where loading the other app put it.
  await p.evaluate(async () => { await window.d1.jump(0); window.d1.next(); await window.d1.idle(); });
  check('after ⌥0, ⌥N goes on from the start: the switch to b', (await where(p)).active === 'b', JSON.stringify(await where(p)));
  // A press waiting its turn is dropped by a jump: the beat stays as it is.
  // (The flow's beats: 0 Reset, 1 the start, 2 the switch to b.)
  await p.evaluate(async () => { const g = window.d1.go('a', 'a1'); window.d1.next(); window.d1.jump(2); await g; });
  await sleep(600); await idle(p);
  check('a jump drops a ⌥N press that was waiting its turn', (await where(p)).active === 'b', JSON.stringify(await where(p)));
  await p.close();
} catch (e) {
  check('ran to the end', false, e.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
  if (keep || fails.length) console.log(`kept: ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(fails.length ? `${fails.length} FAILED: ${fails.join('; ')}` : 'player jump: all passed');
process.exit(fails.length ? 1 : 0);
