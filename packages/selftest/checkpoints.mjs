// Checkpoint recording, end to end, on the fixture in the capture browser (demo.json "recorder": "checkpoints"): a
// "person" runs the demo once in two apps (a prompt sent with Enter that streams in, a menu whose styles exist only
// while it's open, a pane closed and opened, a page, a search, a row's details, Escape, a second prompt sent with the
// send arrow, a control that appears after its screen was saved, and a part of a saved screen drawn again before she
// clicks in it); the replica is built the usual way and walked
// as she presents it (checks/readiness.mjs: ⌥N alone, real mouse and keys, arrival, stage sizes live and in a Chrome of
// their own, real pixel ratios, offline).
//   node packages/selftest/checkpoints.mjs [--keep]
import './reap.mjs';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startFixture } from '../../examples/fixture-app/server.mjs';
import { browserApp } from '@stuntdouble/capture/browser.mjs';
import { selftestGuard } from './guard.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SCENECAST_BIN ? resolvePath(process.env.SCENECAST_BIN) : join(KIT, '..', 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
if (!existsSync(BIN)) { console.log(`no scenecast binary at ${BIN}: cargo build -p stuntdouble-cli first (or set SCENECAST_BIN)`); process.exit(1); }
// The capture browser's own platforms (as capture-browser.mjs): a real Chrome's windows need a display.
if (!['darwin', 'win32'].includes(process.platform)) { console.log('SKIP checkpoint recording: macOS and Windows only'); process.exit(0); }
if (!browserApp('chrome')) { console.log('SKIP checkpoint recording: no Chrome installed'); process.exit(0); }
const keep = process.argv.includes('--keep');
const RX = 47781, REPLICA = 47783, FX = [47881, 47882];
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-checkpoints-'));
await selftestGuard({ tmp, receivers: [RX], ports: [REPLICA, ...FX] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 1500)}` : '')); if (!ok) fails.push(name); };
const ENV = { ...process.env, REPLICA_RX_PORT: String(RX), REPLICA_NO_OPEN: '1', GIT_AUTHOR_NAME: 'checkpoints test', GIT_AUTHOR_EMAIL: 'ck@localhost', GIT_COMMITTER_NAME: 'checkpoints test', GIT_COMMITTER_EMAIL: 'ck@localhost' };
const procs = [];
const run = (args, opts = {}) => new Promise(res => {
  const p = spawn(opts.node ? process.execPath : BIN, args, { cwd: opts.cwd || tmp, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => { out += d; if (opts.echo) process.stdout.write(d); }); p.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => { out += `\n(timed out after ${opts.limitS || 600} s)`; p.kill(); }, (opts.limitS || 600) * 1000);
  p.on('close', code => { clearTimeout(t); res({ code, out }); });
});
const json = s => { try { return JSON.parse(s.slice(s.indexOf('{'))); } catch (e) { return { raw: s.slice(-600) }; } };
const fx = startFixture({ chatPort: FX[0], adminPort: FX[1] });
let browser = null;
const times = {};
try {
  // 1 · A demo recorded as checkpoints in the capture browser.
  let r = await run(['new', 'ck-demo', '--dir', tmp, '--title', 'Checkpoints', '--port', String(REPLICA), '--app', `chat=${fx.chat}`, '--app', `admin=${fx.admin}`]);
  check('scaffold', r.code === 0, r.out);
  const DEMO = join(tmp, 'ck-demo');
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  Object.assign(cfg, { raw: join(tmp, 'raw'), receiverPort: RX, viewport: { width: 1600, height: 900, dpr: 1 }, recorder: 'checkpoints',
    capture: { profile: join(tmp, 'capture-profile'), window: process.env.SCENECAST_CAPTURE_WINDOW || 'auto', ...(process.env.CI ? { mockKeychain: true } : {}) } });
  cfg.record = { ...(cfg.record || {}), busy: [{ sel: '[aria-label="Stop"]' }], everyMs: 250 };
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  const at = { cwd: DEMO };
  const cmd = async (...a) => json((await run(a, at)).out);
  const rx = spawn(BIN, ['receiver', '--demo', DEMO], { cwd: tmp, env: ENV, stdio: 'ignore' }); procs.push(rx);
  await sleep(600);
  const pf = await cmd('preflight', '--json');
  check('preflight starts the capture browser and both apps', pf.ready === true, JSON.stringify(pf).slice(0, 800));
  const hs = JSON.parse(readFileSync(join(DEMO, '.out', 'capture.json'), 'utf8'));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${hs.cdp}`);
  const ctx = browser.contexts()[0];
  const chat = ctx.pages().find(p => p.url().startsWith(fx.chat)), admin = ctx.pages().find(p => p.url().startsWith(fx.admin));
  for (const p of [chat, admin]) if (p) p.bringToFront = async () => {};
  check('both apps in the capture browser', !!chat && !!admin, ctx.pages().map(p => p.url()).join(' '));

  const settled = async () => { await sleep(300); for (let i = 0, ok = 0; i < 1200; i++) { const s = await cmd('record', 'status'); if (!s.busy && !(s.typing || []).length) { if (++ok >= 2) return s; } else ok = 0; await sleep(200); } throw new Error('recorder never settled'); };
  const t0 = Date.now();
  let s = await cmd('record', 'start');
  check('record start: checkpoints, nothing swept', s.recording === true && s.mode === 'checkpoints' && s.auto === false && !s.quick, JSON.stringify(s));
  await settled();
  await chat.click('[aria-label="Message"]'); await chat.keyboard.type('Summarize the supplier delay on PO-450101', { delay: 12 });
  await chat.keyboard.press('Enter'); await settled();
  await chat.click('[aria-label="More options"]'); await settled();
  await chat.keyboard.press('Escape'); await settled();
  await chat.click('[aria-label="Close workspace"]'); await settled();
  await chat.click('[aria-label="Show workspace"]'); await settled();
  // The page draws a part of a saved screen again (new nodes, the same markup) before she clicks in it: the screen
  // takes its save's ids, and the click names the node the save has.
  await chat.evaluate(() => { const h = document.querySelector('.ws-head'); h.replaceWith(h.cloneNode(true)); });
  await sleep(300);
  await chat.click('[aria-label="Close workspace"]'); await settled();
  await chat.click('[aria-label="Show workspace"]'); await settled();
  // A control that comes after its screen was saved (late content): the page is saved again as she saw it, first.
  await chat.evaluate(() => { const b = document.createElement('button'); b.id = 'late'; b.textContent = 'Late notice'; b.setAttribute('aria-label', 'Late notice'); b.style.cssText = 'position:fixed;left:400px;bottom:140px;z-index:30'; b.onclick = () => { b.textContent = 'Late notice read'; }; document.body.appendChild(b); });
  await sleep(600);
  await chat.click('#late'); await settled();
  await chat.click('[aria-label="Plugins"]'); await settled();
  await admin.click('[aria-label="Search tools by name"]'); await admin.keyboard.type('alpha', { delay: 25 });
  await admin.keyboard.press('Enter'); await settled();
  await admin.click('[role=gridcell]:text-is("alpha-6")'); await settled();
  await admin.keyboard.press('Escape'); await settled();
  // Back in chat, something that came while she was in admin: a step of its own, never a save over the screen she saw
  // before she left.
  const lateButton = (page, label) => page.evaluate(l => { const b = document.createElement('button'); b.textContent = l; b.setAttribute('aria-label', l); b.style.cssText = 'position:fixed;left:400px;bottom:180px;z-index:30'; document.body.appendChild(b); }, label);
  await lateButton(chat, 'Switch notice'); await sleep(600);
  await chat.click('[aria-label="Switch notice"]'); await settled();
  await chat.click('[aria-label="New"]'); await settled();
  await chat.click('[aria-label="Message"]'); await chat.keyboard.type('What will it cost us?', { delay: 12 });
  await settled();
  // A control that came after the typed screen was saved: the screen saved again, still typed.
  await lateButton(chat, 'Typed notice'); await sleep(600);
  await chat.click('[aria-label="Typed notice"]'); await settled();
  await chat.click('[aria-label="Send"]'); await settled();
  times.steps = Math.round((Date.now() - t0) / 1000);
  s = await cmd('record', 'stop');
  times.recording = Math.round((Date.now() - t0) / 1000);
  const T = s.timing || {};
  console.log(`TIME checkpoints: the steps ${times.steps} s, stop ${times.recording - times.steps} s; take ${T.wallSecs} s: actions ${T.actionSecs} s (product ${T.productSecs} s), captures ${T.captureSecs} s, sweeps ${T.sweepSecs} s`);
  check('record stop: both answers streamed, nothing swept, nothing held back', s.streams === 2 && !(s.autos || []).length && T.sweepSecs === 0 && !s.blocked, JSON.stringify(s).slice(0, 1200));
  const rec = JSON.parse(readFileSync(join(tmp, 'raw', 'recording.json'), 'utf8'));
  const clicks = rec.path.filter(p => p.click);
  check('every recorded click names its node', clicks.length >= 7 && clicks.every(p => Number.isInteger(p.click.sdn)), JSON.stringify(clicks.map(p => p.click)));
  // Each click's node is on the screen it was made on, by its id.
  const snapOf = id => JSON.parse(readFileSync(join(tmp, 'raw', 'snaps', `${rec.states[id].snap}.json`), 'utf8')).docs.find(d => d.key === 'main').html;
  const onIts = [];
  // …and is the control its matcher describes there (its aria-label), not another node with that id.
  const tagOf = (html, n) => (html.match(new RegExp(`<[^>]* data-sdn="${n}"[^>]*>`)) || [''])[0];
  for (const [id, st] of Object.entries(rec.states)) for (const t of st.on || []) {
    const m = t.click || t.enter || t.type;
    if (!m || !Number.isInteger(m.sdn) || m.frame) continue;
    const tag = tagOf(snapOf(id), m.sdn), labels = [...[...String(m.sel || '').matchAll(/aria-label="([^"]+)"/g)].map(x => x[1]), ...(m.label ? [m.label] : [])];
    if (!tag || labels.some(l => !tag.includes(`aria-label="${l}"`))) onIts.push(`${id}: ${JSON.stringify(m)} is ${tag.slice(0, 160) || 'not there'}`);
  }
  check('each transition\'s node is in the screen it starts from, and is its control', !onIts.length, onIts.join('\n'));
  const closes = rec.path.filter(p => p.click && /Close workspace/.test(JSON.stringify(p.click)));
  check('a part drawn again: the screen takes its save\'s ids, and her click names the saved node', closes.length === 2 && closes[0].click.sdn === closes[1].click.sdn, JSON.stringify(closes));
  const late = clicks.find(p => /Late notice/.test(JSON.stringify(p.click)));
  const lateFrom = late && Object.entries(rec.states).find(([, st]) => (st.on || []).some(t => t.click && t.click.sdn === late.click.sdn));
  check('a control that came after its screen was saved: the screen is saved again with it, before the click', !!lateFrom && snapOf(lateFrom[0]).includes('Late notice'), JSON.stringify(late));
  // Its screen was reached by a step she'd made before (Show workspace, again), so it can't land elsewhere: the screen
  // changing by itself is a step of its own, to the screen saved again.
  const lateStep = rec.path.find(p => p.late);
  check('a screen that changed after a step she\'d made before: the change is a step of its own', !!lateStep && !!lateFrom && lateStep.checkpoint === lateFrom[0], JSON.stringify(lateStep));
  const menuFrom = clicks.find(p => /More options/.test(JSON.stringify(p.click)));
  const lateAt = label => { const i = rec.path.findIndex(p => p.late && snapOf(p.checkpoint).includes(label)); return i < 0 ? null : { i, p: rec.path[i], before: rec.path[i - 1] }; };
  const sw = lateAt('Switch notice');
  check('a change she found on coming back to an app: a step of its own after the switch, the screen before as she saw it', !!sw && !!sw.before.app && sw.before.app === 'chat' && !snapOf(sw.before.checkpoint).includes('Switch notice'), JSON.stringify(sw));
  const ty = lateAt('Typed notice');
  check('a control that came after a typed screen was saved: a step of its own to the screen, still typed', !!ty && !!ty.before.type && JSON.stringify(rec.states[ty.p.checkpoint].fill) === JSON.stringify(rec.states[ty.before.checkpoint].fill) && (rec.states[ty.p.checkpoint].on || []).some(t => t.empty), JSON.stringify(ty && { ...ty, st: rec.states[ty.p.checkpoint] }));
  check('the menu\'s screen has the styles it brings while it\'s open', !!menuFrom && /\.fx-menu\s*\{[^}]*background:\s*rgb\(250,\s*240,\s*255\)/.test(snapOf(menuFrom.checkpoint)), menuFrom && menuFrom.checkpoint);
  check('no two screens of one app are the same capture', new Set(Object.values(rec.states).map(st => `${st.app} ${st.snap}`)).size === Object.keys(rec.states).length);
  await browser.close(); browser = null;
  await cmd('capture', 'stop');

  // 2 · Built the usual way.
  const tb = Date.now();
  r = await run(['build', '--demo', DEMO], { ...at, limitS: 900 });
  times.build = Math.round((Date.now() - tb) / 1000);
  check('scenecast build', r.code === 0 && existsSync(join(DEMO, 'manifest.json')), r.out.slice(-1500));
  console.log(`TIME build ${times.build} s`);
  const snaps = readdirSync(join(DEMO, 'data', 'snaps')).filter(f => f.endsWith('.html'));
  // A replica asked for by its address is the one walked: one that isn't there fails, never swapped for the demo's.
  r = await run([join(KIT, 'checks', 'readiness.mjs'), '--demo', DEMO, '--url', 'http://127.0.0.1:9/', '--only', 'offline'], { node: true, limitS: 60 });
  check('the readiness check takes the replica at the address it\'s given, or fails', r.code === 2 && /no replica at http:\/\/127\.0\.0\.1:9\//.test(r.out), r.out.slice(-400));
  check('the built screens keep their node ids', snaps.length > 0 && snaps.every(f => readFileSync(join(DEMO, 'data', 'snaps', f), 'utf8').includes(' data-sdn="')), snaps.join(' '));

  // 3 · Walked as she presents it.
  const tw = Date.now();
  r = await run([join(KIT, 'checks', 'readiness.mjs'), '--demo', DEMO], { node: true, limitS: 1200, echo: true });
  times.walk = Math.round((Date.now() - tw) / 1000);
  const walk = existsSync(join(DEMO, '.out', 'ready', 'ready.json')) ? JSON.parse(readFileSync(join(DEMO, '.out', 'ready', 'ready.json'), 'utf8')) : null;
  for (const part of ['next', 'mouse', 'arrival', 'sizes', 'stage', 'density', 'offline']) check(`ready: ${part}`, !!walk && walk.parts[part] && !walk.parts[part].problems.length, walk ? JSON.stringify(walk.parts[part]).slice(0, 1200) : r.out.slice(-1200));
  console.log(`TIME walk ${times.walk} s`);
} catch (e) {
  check('ran to the end', false, e.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  await run(['capture', 'stop', '--demo', join(tmp, 'ck-demo')]).catch(() => {});
  for (const p of procs) try { p.kill(); } catch (e) {}
  fx.close();
  if (keep || fails.length) console.log(`kept: ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(fails.length ? `${fails.length} FAILED: ${fails.join('; ')}` : 'checkpoint recording: all passed');
process.exit(fails.length ? 1 : 0);
