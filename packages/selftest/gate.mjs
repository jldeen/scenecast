// The gate (checks/gate.mjs) on a demo made by hand in seconds: app a captured, app b live (a message box and Go, its
// steps typing a prompt). Every size and mode passes, the live frame at each size's own density, a screenshot a step;
// with ?live=0 the same demo's ⌥N path is walked instead; and when the live app goes wrong at her own size, the jobs
// after it don't start.
//   node packages/selftest/gate.mjs [--keep]
import './reap.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selftestGuard } from './guard.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SCENECAST_BIN ? resolve(process.env.SCENECAST_BIN) : join(KIT, '..', 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
const keep = process.argv.includes('--keep');
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-gate-'));
await selftestGuard({ tmp });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 800)}` : '')); if (!ok) fails.push(name); };
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

const DEMO = join(tmp, 'gt'), RAW = join(tmp, 'raw'), BAD = join(tmp, 'bad');
let server = null;
try {
  let r = spawnSync(BIN, ['new', 'gt', '--dir', tmp, '--app', 'a=https://a.invalid', '--app', 'b=https://b.invalid'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('scenecast new: ' + r.stderr + r.stdout);
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  cfg.raw = RAW; cfg.viewport = { width: 1000, height: 700, dpr: 1 }; cfg.port = await freePort();
  cfg.apps = cfg.apps.map(a => { const { key, ...rest } = a; return { ...rest, key: a.id.toUpperCase() }; });
  cfg.liveApps = { b: { command: ['live-app.mjs', '{port}'], port: await freePort(), path: '/', steps: 'b-steps.json' } };
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  writeFileSync(join(DEMO, 'b-steps.json'), JSON.stringify([{ click: { sel: '#f' } }, { type: 'hello live', ms: 5 }, { press: 'Enter' }]));
  // White written as oklch (as Tailwind v4 writes it) is a light page. While the file BAD is there, the live app is wider than a 1000 px window: it scrolls sideways at her size only.
  writeFileSync(join(DEMO, 'live-app.mjs'), `import { createServer } from 'node:http'; import { readFileSync, existsSync } from 'node:fs';
const AGENT = readFileSync(process.env.SCENECAST_LIVE_AGENT, 'utf8');
const APP = () => '<!doctype html><script src="/agent.js"></script><body style="font:16px sans-serif;background:oklch(1 0 0)">' + (existsSync(${JSON.stringify(BAD)}) ? '<style>@media (min-width: 950px) { body { min-width: 3000px } }</style>' : '') + '<textarea id="f" aria-label="Ask" rows="1"></textarea> <button aria-label="Go">Go</button><ol id="log"></ol><script>f.addEventListener("keydown", e => { if (e.key === "Enter") log.append(Object.assign(document.createElement("li"), { textContent: f.value })); });</script>';
createServer((q, r) => { const js = q.url === '/agent.js'; r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' }); r.end(js ? AGENT : APP()); }).listen(+process.argv[2], '127.0.0.1');
setInterval(() => { if (process.ppid === 1) process.exit(0); }, 500);
`);
  mkdirSync(join(RAW, 'snaps'), { recursive: true });
  const page = (title, body) => ({ key: 'main', parent: null, frameUrl: '', urls: [], inline: {}, meta: { title, url: 'https://a.invalid/', viewport: { w: 1000, h: 700, dpr: 1 }, colorScheme: 'light', customElements: [] },
    html: `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font:16px sans-serif;margin:40px"><h1>${title}</h1>${body}</body></html>` });
  const GO = { sel: 'button[aria-label="Go"]' };
  const snaps = { a1: page('Start', '<button aria-label="Go">Go</button>'), a2: page('Gone', '<p>Gone</p>'), b1: page('Live app', '<p>B</p>') };
  for (const [id, d] of Object.entries(snaps)) writeFileSync(join(RAW, 'snaps', `${id}.json`), JSON.stringify({ id, docs: [d] }));
  writeFileSync(join(RAW, 'urls.json'), '{}');
  writeFileSync(join(RAW, 'recording.json'), JSON.stringify({
    kit: 1, viewport: cfg.viewport,
    apps: [{ id: 'a', match: 'a.invalid', start: 'a1', end: 'a2' }, { id: 'b', match: 'b.invalid', start: 'b1', end: 'b1' }],
    states: { a1: { app: 'a', snap: 'a1', on: [{ click: GO, to: 'a2' }] }, a2: { app: 'a', snap: 'a2', on: [] }, b1: { app: 'b', snap: 'b1', on: [] } },
    streams: {},
    path: [{ app: 'a', checkpoint: 'a1' }, { click: GO, checkpoint: 'a2' }, { app: 'b', checkpoint: 'b1' }],
    beats: [{ label: 'start', active: 'a', states: { a: 'a1', b: 'b1' } }],
    notes: [], drags: [], sides: {},
  }));
  r = spawnSync(BIN, ['build', '--demo', DEMO], { encoding: 'utf8', timeout: 300000 });
  check('a demo made by hand, with a live app, builds', r.status === 0, r.stdout + r.stderr);

  const URL = `http://127.0.0.1:${cfg.port}/`;
  server = spawn(process.execPath, [join(KIT, 'player', 'serve.mjs'), '--demo', DEMO, '--port', String(cfg.port), '--no-editor'], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1', REPLICA_EXIT_WITH_PARENT: '1' } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(URL + 'manifest.json')).ok) break; } catch (e) {} await sleep(100); }
  for (let i = 0; i < 100; i++) { try { if ((await (await fetch(URL + '__replica/live')).json()).b.ready) break; } catch (e) {} await sleep(200); }

  // At most two Chromes at once (--jobs 2 or 1).
  const gate = (out, extra) => {
    const g = spawnSync(process.execPath, [join(KIT, 'checks', 'gate.mjs'), '--demo', DEMO, '--out', out, '--sizes', '800x600@2', ...extra], { encoding: 'utf8', timeout: 600000 });
    let rep = null; try { rep = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')); } catch (e) { /* none */ }
    return { code: g.status, log: g.stdout + g.stderr, rep };
  };

  // 1 · Live: her size (1000×700 @1) and 800×600 at 200% zoom (density 2), light and dark, plus 2 quiet rounds.
  let g = gate(join(tmp, 'out-live'), ['--url', URL, '--jobs', '2', '--rounds', '2']);
  check('the gate passes every size and mode of the live app', g.code === 0 && g.rep && g.rep.pass, g.log.slice(-1500));
  const rows = (g.rep && g.rep.rows) || [];
  check('one row per size and mode, her size first, then the quiet rounds shared out', JSON.stringify(rows.map(x => [x.kind, x.size, x.mode, x.rounds || 0])) === JSON.stringify([
    ['size', '1000x700', 'light', 0], ['size', '1000x700', 'dark', 0], ['rounds', '1000x700', 'light', 1], ['rounds', '1000x700', 'light', 1], ['size', '800x600@2', 'light', 0], ['size', '800x600@2', 'dark', 0]]), JSON.stringify(rows.map(x => [x.kind, x.size, x.mode])));
  check('the quiet rounds add up: 2/2 clean', g.rep && g.rep.summary.includes('quiet rounds: 2/2 clean'), g.rep && g.rep.summary.join('\n'));
  const shots = join(tmp, 'out-live', '800x600@2-dark');
  check('a screenshot for each step at each size (the steps and the start)', existsSync(shots) && readdirSync(shots).filter(f => f.endsWith('.png')).length === 4, existsSync(shots) && readdirSync(shots).join(', '));

  // 2 · The same demo with its live app played from captures: the walk's ⌥N path at each size.
  g = gate(join(tmp, 'out-walk'), ['--url', URL + '?live=0', '--jobs', '2', '--modes', 'light']);
  check('without live apps, the gate walks the ⌥N path at each size', g.code === 0 && g.rep && g.rep.rows.length === 2 && g.rep.rows.every(x => x.pass) && existsSync(join(tmp, 'out-walk', '800x600@2-light', 'walk', 'report.json')), g.log.slice(-1500));

  // 3 · The live app scrolls sideways at her size: that job fails and the jobs not yet started don't start.
  writeFileSync(BAD, '');
  g = gate(join(tmp, 'out-bad'), ['--url', URL, '--jobs', '1']);
  const bad = (g.rep && g.rep.rows) || [];
  check('a failure at her size fails the gate', g.code === 1 && bad[0] && !bad[0].pass && bad[0].problems.some(p => /scrolls sideways/.test(p)), g.log.slice(-1500));
  check('and stops the rest: they\'re listed as not run', bad.length === 4 && bad.slice(1).every(x => x.skipped && /not run/.test(x.line)), JSON.stringify(bad.map(x => x.line)));
} catch (e) {
  check('ran to the end', false, e.stack || e);
} finally {
  if (server) server.kill();
  if (keep || fails.length) console.log(`kept: ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(fails.length ? `${fails.length} FAILED: ${fails.join('; ')}` : 'gate: all passed');
process.exit(fails.length ? 1 : 0);
