// scenecast's end-to-end test, offline and headless, through the scenecast binary (SCENECAST_BIN, else
// target/debug/scenecast from cargo build -p stuntdouble-cli), on macOS, Windows and Linux: a fixture product (test/fixture/server.mjs) is recorded by
// the recorder exactly the way a demo is (a "person" clicks, types and presses Enter in two app tabs while the
// agent watches), side paths are captured (hovers, clicks with a menu whose styles load on open, a resize handle,
// step groups, a "+N" chip list, zoom, a virtualized grid), the replica is built, served, and the fidelity checklist
// runs on it, including two identical runs of the recorded path; then script to focus points and the editor
// (script-focus.mjs), the presenter guide (presenter-walk.mjs) and who's presenting (presenter-swap.mjs).
//   node test/selftest.mjs [--keep]        (--keep leaves the temp demo folder and prints where it is)
import './reap.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync, statSync, unlinkSync, utimesSync, renameSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright-core';
import { startFixture } from '../../examples/fixture-app/server.mjs';
import { compileFlow } from '@stuntdouble/core/compile/flow.mjs';
import { loadDemo } from '@stuntdouble/core/lib/demo.mjs';
import { flowParts } from '@stuntdouble/core/lib/buildkey.mjs';
import { scriptAndEditor } from './script-focus.mjs';
import { presenterWalk } from './presenter-walk.mjs';
import { presenterSwapTest } from './presenter-swap.mjs';
import { selftestGuard, edgeHere } from './guard.mjs';
import { has } from '@stuntdouble/core/lib/at.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SCENECAST_BIN ? resolvePath(process.env.SCENECAST_BIN) : join(KIT, '..', 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
if (!existsSync(BIN)) { console.log(`no scenecast binary at ${BIN}: cargo build -p stuntdouble-cli first (or set SCENECAST_BIN)`); process.exit(1); }
// SCENECAST_SELFTEST_KEEP=<file>: keep the demo folder too, and write where it is to that file (selftest/hover-repeat.mjs).
const keep = process.argv.includes('--keep') || !!process.env.SCENECAST_SELFTEST_KEEP;
// The recorder: the extension (MV3, chrome.debugger) by default; --agent for the Playwright-driven agent; --capture for
// the capture browser (the installed Chrome, its own profile, off the screen, the recorder over CDP).
const MODE = process.argv.includes('--agent') || process.env.SCENECAST_RECORDER === 'agent' ? 'agent'
  : process.argv.includes('--capture') || process.env.SCENECAST_RECORDER === 'capture' ? 'capture' : 'extension';
// Quick record (capture browser only, SCENECAST_CAPTURE_QUICK=1): each screen's side states swept in a background
// window while the steps go on (quick-record.mjs compares it with the usual take).
const QUICK = MODE === 'capture' && process.env.SCENECAST_CAPTURE_QUICK === '1';
// SCENECAST_SELFTEST_PORT_SHIFT: every port this test opens moved by that much (quick-record.mjs, beside another run).
const SHIFT = +(process.env.SCENECAST_SELFTEST_PORT_SHIFT || 0);
const RX_PORT = 47691 + SHIFT, REPLICA_PORT = 4699 + SHIFT, FX_PORTS = [47801 + SHIFT, 47802 + SHIFT];
const tmp = mkdtempSync(join(tmpdir(), 'replica-selftest-'));
await selftestGuard({ tmp, receivers: [RX_PORT], extensions: [RX_PORT] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const times = {};
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${detail}` : '')); if (!ok) fails.push(name); };
// A fresh clone has no git identity of its own: the test demo's commits get this one.
const GIT_ID = { GIT_AUTHOR_NAME: 'replica selftest', GIT_AUTHOR_EMAIL: 'selftest@localhost', GIT_COMMITTER_NAME: 'replica selftest', GIT_COMMITTER_EMAIL: 'selftest@localhost' };
const run = (args, opts = {}) => new Promise(res => {
  const p = spawn(BIN, args, { cwd: opts.cwd || tmp, env: { ...process.env, ...GIT_ID, REPLICA_RX_PORT: String(RX_PORT), REPLICA_NO_OPEN: '1', ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => { out += d; if (opts.echo) process.stdout.write(d); }); p.stderr.on('data', d => { out += d; process.stderr.write(d); });
  p.on('close', code => res({ code, out }));
});
const procs = [];
const bg = (args) => { const p = spawn(BIN, args, { cwd: tmp, env: { ...process.env, REPLICA_RX_PORT: String(RX_PORT), REPLICA_NO_OPEN: '1' }, stdio: 'ignore' }); procs.push(p); return p; };
const json = s => { const i = s.indexOf('{'); return JSON.parse(s.slice(i)); };

// Ports in use mean a server from another run is still up: its data would be read instead of this run's.
for (const port of [RX_PORT, REPLICA_PORT, ...FX_PORTS]) {
  const busy = await new Promise(res => { const s = createServer().once('error', () => res(true)).once('listening', () => s.close(() => res(false))).listen(port, '127.0.0.1'); });
  if (busy) { console.log(`port ${port} is in use: stop whatever is on it and run again`); process.exit(1); }
}
// The extension, loaded unpacked into a fresh profile: Playwright's Chromium takes --load-extension; branded Chrome
// and Edge (which dropped that flag) get it through the DevTools protocol's Extensions.loadUnpacked instead.
async function launchWithExtension(ext, profile) {
  const channel = process.env.SCENECAST_EXT_CHANNEL || 'chromium';
  const args = ['--silent-debugger-extension-api', '--force-device-scale-factor=1', '--window-size=1700,1100', '--screen-info={0,0 2560x1600}', '--disable-features=DisableLoadExtensionCommandLineSwitch'];
  const branded = channel !== 'chromium';
  const ctx = await chromium.launchPersistentContext(profile, { channel, headless: true, viewport: null, colorScheme: 'light', ignoreDefaultArgs: ['--disable-extensions'],
    args: branded ? [...args, '--enable-unsafe-extension-debugging'] : [...args, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  if (branded) {
    const b = await ctx.browser().newBrowserCDPSession();
    await b.send('Extensions.loadUnpacked', { path: ext });
  }
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 30000 });
  return { ctx, sw };
}
// The window sized so the page is exactly w×h (whatever the browser's own bars take).
async function sizeWindow(page, w, h) {
  const s = await page.context().newCDPSession(page);
  const { windowId } = await s.send('Browser.getWindowForTarget');
  for (let i = 0; i < 4; i++) {
    const [iw, ih, ow, oh] = await page.evaluate(() => [innerWidth, innerHeight, outerWidth, outerHeight]);
    if (iw === w && ih === h) break;
    await s.send('Browser.setWindowBounds', { windowId, bounds: { width: ow + w - iw, height: oh + h - ih } });
    await sleep(300);
  }
  await s.detach();
}
// Stops the extension's service worker, as the browser does to an idle one.
async function stopWorker(ctx, sw) {
  const b = await ctx.browser().newBrowserCDPSession();
  const { targetInfos } = await b.send('Target.getTargets');
  const t = targetInfos.find(x => x.type === 'service_worker' && x.url === sw.url());
  if (!t) throw new Error('no service worker target');
  await b.send('Target.closeTarget', { targetId: t.targetId });
  await b.detach();
  await sleep(1500);
}
const RECORD_ONLY = new Error('record only');
const fx = startFixture({ chatPort: FX_PORTS[0], adminPort: FX_PORTS[1] });
let browser, ctx;
try {
  // 1 · A new demo folder from the template, pointed at the fixture.
  let r = await run(['new', 'fixture-demo', '--dir', tmp, '--title', 'Fixture', '--port', String(REPLICA_PORT), '--app', `chat=${fx.chat}`, '--app', `admin=${fx.admin}`]);
  check('scaffold', r.code === 0 && existsSync(join(tmp, 'fixture-demo', 'demo.json')), r.out);
  const DEMO = join(tmp, 'fixture-demo');
  const manifestOf = () => JSON.parse(readFileSync(join(DEMO, 'manifest.json'), 'utf8'));
  {
    const m = manifestOf();
    check('scaffold: bundle v2, live-page scenes only', m.schema_version === 'scenecast.bundle.v2' && m.graph.scenes.length === 2 && m.graph.scenes.every(sc => sc.kind === 'live-page') && m.apps.map(a => a.id).join() === 'chat,admin', JSON.stringify(m.graph.scenes));
  }
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  Object.assign(cfg, { raw: join(tmp, 'raw'), receiverPort: RX_PORT, viewport: { width: 1600, height: 900, dpr: 1 }, zooms: [67, 150, 200] });
  // The agent recorder runs this very build (no version to check), in a browser preflight doesn't look for.
  if (MODE === 'agent') cfg.recorder = 'agent';
  // The capture browser's profile: a folder of its own in this run's temp (a real one lives in ~/.stuntdouble/capture).
  if (MODE === 'capture') Object.assign(cfg, { recorder: 'capture', capture: { profile: join(tmp, 'capture-profile'), window: process.env.SCENECAST_CAPTURE_WINDOW || 'auto', ...(process.env.CI ? { mockKeychain: true } : {}), ...(QUICK ? { quick: true } : {}) } });
  Object.assign(cfg.record, { settleMs: 1200, typeIdleMs: 700, everyMs: 250, streamMinMs: 1200 });
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  const at = { cwd: DEMO };
  check('scaffold: a focus file', /export default \[/.test(readFileSync(join(DEMO, 'focus.mjs'), 'utf8')));
  // Focus points (⌥F): text, a selector with an arrow, the block around a text, on screens of both apps. The beats
  // come from the recording, so the file is a function of the flow.
  writeFileSync(join(DEMO, 'focus.mjs'), `const F = (id, beat, app, states, target, extra = {}) => ({ id, beat, app, states: [].concat(states), ...(typeof target === 'string' ? { find: target } : Array.isArray(target) ? { union: target } : { union: [target] }), ...extra });
export default flow => {
  const admin = flow.beats.findIndex(b => b.active === 'admin'), chat = flow.beats.map(b => b.active).lastIndexOf('chat');
  return [
    F('answer-risk', 0, 'chat', 'chat-01-message', 'Two builds and three customer orders are at risk'),
    F('admin-search', admin, 'admin', 'admin-start', { sel: 'input[aria-label="Search tools by name"]' }, { mark: 'arrow', dir: 'se' }),
    F('admin-details', admin, 'admin', 'admin-02-alpha-6', [{ sel: '[role=dialog] h2' }, { text: 'Publisher: Fixture', up: 'p' }]),
    F('answer-cost', chat, 'chat', 'chat-05-send', 'The cost of the delay is about $35,073.', { mark: 'arrow', dir: 'sw' }),
  ];
};
`);

  // 2 · The recorder, the receiver, and a browser with the two app tabs (light mode).
  const cmd = async (...a) => { const x = await run(a, at); try { return json(x.out); } catch (e) { return { raw: x.out }; } };
  bg(['receiver', '--demo', DEMO]);
  await sleep(600);
  let chat, admin, sw = null;
  if (MODE === 'extension') {
    // The extension as a presenter has it: loaded unpacked into the browser, talking to the receiver on its own.
    r = await run(['extension', join(tmp, 'ext')], at);
    check('extension builds', r.code === 0 && existsSync(join(tmp, 'ext', 'manifest.json')), r.out);
    ({ ctx, sw } = await launchWithExtension(join(tmp, 'ext'), join(tmp, 'profile')));
    chat = await ctx.newPage(); await chat.goto(fx.chat);
    for (const p of ctx.pages()) if (p !== chat) await p.close();
    await sizeWindow(chat, 1600, 900);
    await chat.bringToFront(); await sleep(500);
    let e = {};
    for (let i = 0; i < 40 && !e.version; i++) { e = await cmd('cmd', 'extension'); if (!e.version) await sleep(500); }
    check('extension connects to the receiver', !!e.version, JSON.stringify(e));
    // Preflight: the admin tab is missing, so it opens it (and touches nothing else); then again, all set, fast.
    let t1 = Date.now();
    let pf = await cmd('preflight', '--json');
    times.preflightFix = +((Date.now() - t1) / 1000).toFixed(1);
    const st = id => ((pf.items || []).find(i => i.id === id) || {}).status;
    check('preflight: opens the missing tab, leaves the rest', pf.ready && st('app admin') === 'fixed' && st('app chat') === 'ok' && st('browser') === 'ok' && st('receiver') === 'ok', JSON.stringify(pf));
    admin = ctx.pages().find(p => p.url().startsWith(fx.admin));
    check('preflight: the admin tab is open', !!admin, ctx.pages().map(p => p.url()).join(' '));
    await chat.bringToFront(); await sleep(300);
    t1 = Date.now();
    pf = await cmd('preflight', '--json');
    times.preflight = +((Date.now() - t1) / 1000).toFixed(1);
    check('preflight: all set, nothing done, under a minute', pf.ready && pf.items.every(i => i.status === 'ok') && times.preflight < 60, JSON.stringify(pf));
    const vp = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
    check('window is 1600×900 at 1×', vp.join() === '1600,900,1', vp.join());
  } else if (MODE === 'capture') {
    // The capture browser: Fix starts it (each app in a window of its own, off the screen) and its recorder connects
    // to the receiver. The presenter's part is played through the same browser's debugging port, never raising a
    // window (in real Chrome bringToFront brings it onto the screen).
    let t1 = Date.now();
    const pf = await cmd('preflight', '--json');
    times.preflightFix = +((Date.now() - t1) / 1000).toFixed(1);
    const st = id => ((pf.items || []).find(i => i.id === id) || {}).status;
    check('preflight: starts the capture browser, its recorder connects, both apps open', pf.ready && st('browser') === 'fixed' && st('recorder') === 'ok' && st('app chat') === 'ok' && st('app admin') === 'ok', JSON.stringify(pf));
    const hs = JSON.parse(readFileSync(join(DEMO, '.out', 'capture.json'), 'utf8'));
    console.log('capture browser: ' + JSON.stringify({ mode: hs.mode, fellBack: hs.fellBack, startMs: hs.startMs, preflightS: times.preflightFix }));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${hs.cdp}`); ctx = browser.contexts()[0];
    chat = ctx.pages().find(p => p.url().startsWith(fx.chat)); admin = ctx.pages().find(p => p.url().startsWith(fx.admin));
    check('capture browser: both apps in it', !!chat && !!admin, ctx.pages().map(p => p.url()).join(' '));
    for (const p of [chat, admin]) p.bringToFront = async () => {};
    const vp = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, matchMedia('(prefers-color-scheme: dark)').matches]);
    check('capture browser: the demo\'s viewport, light', vp.join() === '1600,900,1,false', vp.join());
    t1 = Date.now();
    const pf2 = await cmd('preflight', '--json');
    check('preflight: all set the second time, nothing done', pf2.ready && pf2.items.every(i => i.status === 'ok'), JSON.stringify(pf2));
    times.preflight = +((Date.now() - t1) / 1000).toFixed(1);
  } else {
    r = await run(['agent', join(tmp, 'agent')], at);
    check('agent builds', r.code === 0, r.out);
    browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
    ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light' });
    chat = await ctx.newPage(); await chat.goto(fx.chat);
    admin = await ctx.newPage(); await admin.goto(fx.admin);
    await chat.bringToFront(); await sleep(500);
    const agent = eval(readFileSync(join(tmp, 'agent', 'agent.js'), 'utf8'));
    check('agent starts', (await agent(chat)) === 'agent started');
  }

  // 3 · Record: the person runs the demo once. Each new screen's side states (hovers, panes and menus, step groups,
  // "+N", resize handles, zoom, every row of a long list) are captured as it goes: one Chrome pass, nothing after.
  const settled = async () => { await sleep(450); for (let i = 0, ok = 0; i < 1200; i++) { const s = await cmd('record', 'status'); if (!s.busy && !(s.typing || []).length) { if (++ok >= 2) return s; } else ok = 0; await sleep(250); } throw new Error('recorder never settled'); };
  const tRec = Date.now();
  let s = await cmd('record', 'start', ...(MODE === 'agent' ? ['--no-check'] : []));
  check('record start, automatic side paths on', s.recording === true && s.auto === true && !!s.quick === QUICK, JSON.stringify(s));
  await settled();
  // Chat: prompt 1 typed and sent with Enter at once (the recorder holds Enter, captures the typed screen first).
  await chat.click('[aria-label="Message"]'); await chat.keyboard.type('Summarize the supplier delay on PO-450101', { delay: 15 });
  await chat.keyboard.press('Enter'); await settled();
  await chat.click('[aria-label="Close workspace"]'); await settled();
  await chat.click('[aria-label="Show workspace"]'); await settled();
  await chat.click('[aria-label="Plugins"]'); await settled();
  if (MODE === 'extension') {
    // An interruption: the browser stops the extension's service worker mid-recording (MV3 may, any time). The next
    // tab event starts it again and it resumes from the receiver's checkpoint on its own.
    await stopWorker(ctx, sw);
    check('service worker stopped', true);
    await admin.bringToFront(); await sleep(300);
    for (let i = 0; i < 120; i++) { s = await cmd('record', 'status'); if (s.recording && s.resumed) break; await sleep(500); }
    check('resumed from the checkpoint on its own', s.recording === true && s.resumed && s.resumed.states >= 6 && s.resumed.steps >= 5 && !(s.resumed.notOnTheirScreen || []).length, JSON.stringify(s));
    await settled();
  } else {
    // An interruption: the recording stops without being written (as if the agent died). record start --resume
    // picks it up from the receiver's checkpoint.
    s = await cmd('cmd', 'recordAbort');
    check('interrupted', s.aborted === true, JSON.stringify(s));
    s = await cmd('record', 'start', '--resume');
    check('resumed from the checkpoint', s.resumed === true && s.states >= 6 && s.steps >= 5 && !(s.notOnTheirScreen || []).length, JSON.stringify(s));
  }
  // Admin: a search, a row's details, Escape.
  await admin.bringToFront(); await sleep(300);
  await admin.click('[aria-label="Search tools by name"]'); await admin.keyboard.type('alpha', { delay: 30 });
  await admin.keyboard.press('Enter'); await settled();
  await admin.click('[role=gridcell]:text-is("alpha-6")'); await settled();
  await admin.keyboard.press('Escape'); await settled();
  // Chat again: New, prompt 2 typed, a pause, then the send arrow.
  await chat.bringToFront(); await sleep(300);
  await chat.click('[aria-label="New"]'); await settled();
  await chat.click('[aria-label="Message"]'); await chat.keyboard.type('What will it cost us?', { delay: 15 });
  await settled();
  await chat.click('[aria-label="Send"]'); await settled();
  times.steps = Math.round((Date.now() - tRec) / 1000);
  s = await cmd('record', 'stop');
  times.recording = Math.round((Date.now() - tRec) / 1000);
  if (QUICK) {
    const q = s.quick || {};
    console.log(`TIME quick: the steps took ${times.steps} s, record stop ${times.recording - times.steps} s more; background sweep ${(s.timing || {}).quickSecs} s; ${q.done} of ${q.total} screens swept in the background (${q.byAddress} by address, ${q.bySteps} by steps)\n  fallbacks: ${JSON.stringify(q.fallbacks)}`);
    check('quick: every screen queued was swept in the background or listed', q.total > 0 && q.done + (q.fallbacks || []).length === q.total && !q.queued, JSON.stringify(q));
    check('quick: the background windows held every write and sent nothing', Array.isArray(q.held) && q.heldWrites === q.held.length, JSON.stringify(q));
    check('quick: the presenter waited on no side-state sweep', (s.timing || {}).startSweepSecs === 0 && (s.timing || {}).screenSweepSecs === 0, JSON.stringify(s.timing));
  }
  check('record stop', s.states >= 10 && s.streams === 2, JSON.stringify(s).slice(0, 600));
  // Quick record skips the chat's screens after its prompt (reaching them needs a write): 4 of them.
  check('side states captured on the way', (s.autos || []).length >= (QUICK ? 4 : 8), JSON.stringify(s.autos));
  console.log(`TIME recording, one Chrome pass with every side state: ${times.recording} s (side paths ${s.autoSecs} s)\n  ` + (s.autos || []).join('\n  '));
  {
    // The recorder's own time, apart from the product's, and what it comes to at Demo 1's shape (4 apps, 38 screens)
    // at this fixture's density: each app's first screen (its full sweep), every later screen, and each screen's
    // capture and confirm time.
    const T = s.timing || {};
    const autos = (s.autos || []).map(x => ({ state: x.split(' ')[0], secs: +x.split(' ')[1] }));
    const starts = autos.filter(a => /-start$/.test(a.state)), later = autos.filter(a => !/-start$/.test(a.state));
    const avg = xs => xs.reduce((n, x) => n + x.secs, 0) / Math.max(1, xs.length);
    const perState = (T.captureSecs + T.confirmSecs) / Math.max(1, s.states);
    const demo1 = (4 * avg(starts) + 34 * avg(later) + 38 * perState) / 60;
    Object.assign(times, { recorderSecs: T.recorderSecs, productSecs: T.productSecs, sweepSecs: T.sweepSecs, startScreenSecs: +avg(starts).toFixed(1), laterScreenSecs: +avg(later).toFixed(1), perStateSecs: +perState.toFixed(1), demo1RecorderMin: +demo1.toFixed(1) });
    console.log(`TIME recorder ${T.recorderSecs} s (side states ${T.sweepSecs} s, captures ${T.captureSecs} s, confirming ${T.confirmSecs} s); product ${T.productSecs} s`);
    console.log(`TIME per screen: an app's first ${times.startScreenSecs} s, later ${times.laterScreenSecs} s, capture+confirm ${times.perStateSecs} s → Demo 1's shape (4 apps, 38 screens) at this density: ${times.demo1RecorderMin} min (budget 15)`);
    check('recorder time measured apart from the product\'s', T.recorderSecs > 0 && T.productSecs > 0, JSON.stringify(T));
    // The wall-clock split (the take's timeline): what the recorder did, what the presenter waited for, the rest the
    // presenter's own time. Fixed waits are part of each sweep, never more (they were counted twice before 0.5.1).
    const K = T.sweepKinds || {};
    console.log(`TIME take ${T.wallSecs} s: start ${T.startSecs} s, start-screen sweeps ${T.startSweepSecs} s, later sweeps ${T.screenSweepSecs} s, actions ${T.actionSecs} s (product ${T.productSecs} s), typed ${T.typedSecs} s, held for the recorder ${T.heldSecs} s, presenter ${T.presenterSecs} s\n  ` +
      Object.entries(K).map(([k, v]) => `${k}: ${v.secs} s in ${v.runs} runs (${v.waitSecs} s fixed waits, ${v.found} found)`).join('\n  '));
    const parts = T.startSecs + T.startSweepSecs + T.screenSweepSecs + T.sideSweepSecs + T.actionSecs + T.typedSecs + T.stopSecs + T.presenterSecs;
    check('the take\'s timeline adds up to its wall clock', T.wallSecs > 0 && Math.abs(parts - T.wallSecs) <= 1 && Object.values(K).every(v => v.waitSecs <= v.secs + 0.1), JSON.stringify(T));
    // The speed budget: the fixture take (its side states included) must not get slower than this. Lowered as each
    // stage of the speed plan lands (docs/engine/speed.md). SCENECAST_TAKE_BUDGET overrides it for a slow machine.
    const budget = +(process.env.SCENECAST_TAKE_BUDGET || 240);
    check(`the fixture take stays within its time budget (${budget} s)`, T.wallSecs <= budget, `${T.wallSecs} s`);
  }
  if (MODE === 'extension') { await ctx.close(); ctx = null; } else { await browser.close(); browser = null; }
  if (MODE === 'capture') { const r = await cmd('capture', 'stop'); check('the capture browser stops', r.ok === true, JSON.stringify(r)); }
  // --record-only: stop here (for timing the recorder while working on it).
  if (process.argv.includes('--record-only')) { writeFileSync(join(tmp, 'times.json'), JSON.stringify(times)); throw RECORD_ONLY; }

  // A demo the app made says 1920 × 1080 @2 in demo.json, whatever window it's recorded in: from here on everything
  // (the build's zoom bands, the manifest, the compare) takes the window it was recorded in (1600 × 900 here). Nov
  // 2026: a take in a 1374 px window got bands for 1920; at its own size the replica swapped to its 110% layout.
  { const c = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8')); c.viewport = { width: 1920, height: 1080, dpr: 2 }; writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(c, null, 2)); }
  {
    const vp = loadDemo(DEMO).cfg.viewport, rv = JSON.parse(readFileSync(join(tmp, 'raw', 'recording.json'), 'utf8')).viewport;
    check('the window it was recorded in is kept, and wins over demo.json\'s', rv && rv.width === 1600 && rv.height === 900 && vp.width === 1600 && vp.height === 900 && vp.dpr === 1, JSON.stringify({ rv, vp }));
  }
  // 4 · Build: flow.json from the recording, raw captures → data/, secret scan.
  const expectedFlow = JSON.parse(JSON.stringify((await compileFlow(loadDemo(DEMO), { fromRaw: true })).flow));
  let t1 = Date.now();
  r = await run(['build', '--from-raw'], at);
  times.build = +((Date.now() - t1) / 1000).toFixed(1);
  check('build', r.code === 0, r.out.slice(-1500));
  check('build: the manifest has the window it was recorded in', (manifestOf().viewport || {}).width === 1600 && manifestOf().viewport.height === 900, JSON.stringify(manifestOf().viewport));
  const flow = JSON.parse(readFileSync(join(DEMO, 'flow.json'), 'utf8'));
  check('Rust flow compiler: recording and build inputs match the reference',
    isDeepStrictEqual(flow, expectedFlow) && JSON.stringify(flowParts(flow)) === JSON.stringify(flowParts(expectedFlow)));
  const S = flow.states;
  const ids = Object.keys(S);
  const byApp = a => ids.filter(i => S[i].app === a);
  const answer = Object.values(flow.streams)[0] && Object.values(flow.streams)[0].to;
  check('flow: typed screen before Enter', !!S['chat-start-typed'] && S['chat-start'].on.some(t => t.type && t.to === 'chat-start-typed'), ids.join(' '));
  check('flow: Enter streams the answer', (S['chat-start-typed'].on || []).some(t => t.enter && t.stream), JSON.stringify(S['chat-start-typed']));
  check('flow: stream keeps its prompt and real timing', Object.values(flow.streams).every(x => x.timing === 'real' && x.frames[1] >= 3) && Object.values(flow.streams)[0].prompt === 'Summarize the supplier delay on PO-450101', JSON.stringify(flow.streams));
  const closed = (S[answer].on || []).find(t => t.click && /Close workspace/.test(JSON.stringify(t.click)));
  check('flow: pane closes', !!closed, JSON.stringify(S[answer]));
  check('flow: pane reopens to the same state', closed && (S[closed.to].on || []).some(t => t.to === answer), closed && JSON.stringify(S[closed.to]));
  check('flow: matchers are roles, labels and text', ids.every(i => (S[i].on || []).every(t => { const m = t.click || t.enter || t.type; return !m || !/\.[a-z][\w-]*-\d|class/i.test(m.sel || ''); })));
  check('flow: send arrow carries the typed text', ids.some(i => (S[i].on || []).some(t => t.click && t.typedFrom && t.stream)), '');
  check('flow: Escape closes the details', byApp('admin').some(i => S[i].esc), byApp('admin').map(i => JSON.stringify(S[i])).join('\n'));
  // Side states: once per kind of screen (zoom, chips, drags), once per control (hovers, clicks), once per group.
  // Zoom: a level whose markup is the same as the level below isn't captured again (chat at 200% is its 150% narrow
  // rail: one band); admin's grid changes with size, so all its levels are kept.
  check('flow: zoom bands sit below the recorded window (no swap at its own size)', flow.apps.every(a => !a.layout.responsive || a.layout.responsive[0].bands.every(b => b.below < 1600)), JSON.stringify(flow.apps.map(a => a.layout.responsive)));
  check('flow: zoom bands, once per kind of screen, a level the same as the one below not captured again', (flow.apps.find(a => a.id === 'chat').layout.responsive || [])[0].bands.length === 1 && flow.zoomRefs.length === 8 && !flow.zoomRefs.some(z => z.snap === 'v200-chat-start') && new Set(flow.zoomRefs.map(z => z.state)).size === 4, JSON.stringify(flow.zoomRefs.map(z => z.snap)));
  check('flow: hover pages and the list', flow.hoverPages.length >= 1 && flow.lists.length >= 1 && flow.lists[0].state === 'admin-start' && flow.lists[0].seen === 300, JSON.stringify([flow.hoverPages, flow.lists]));
  check('flow: one click page (no control clicked twice), sections sticky, menus not', flow.clickPages.length === 1 && flow.clickPages[0].sticky.includes('Projects') && !flow.clickPages[0].sticky.includes('More options'), JSON.stringify(flow.clickPages));
  const G = (flow.groups || [])[0] || {};
  check('flow: step groups', flow.groups.length === 1 && G.template.label === '3 steps' && G.open.length === 2 && JSON.stringify(G.grid) === JSON.stringify({ closed: ['row-closed'], open: ['row-open'] }) && G.streams.length === 2, JSON.stringify(flow.groups));
  const CH = (flow.apps.find(a => a.id === 'chat').layout.chips || [])[0];
  check('flow: chips rule', CH && CH.rows === 2 && CH.gap === 6 && CH.plus.less === 'Show less' && flow.variants.includes(CH.plus.from), JSON.stringify(CH));
  check('flow: drag rule', flow.drags.length === 1 && flow.drags[0].target === 'aside[aria-label="Workspace"]' && flow.drags[0].mode === 'live', JSON.stringify(flow.drags));
  check('flow: focus points, and the kit\'s focus module', (flow.focus || []).length === 4 && flow.focus[1].beat > 0 && (flow.modules || [])[0] === '/app/focus-module.js', JSON.stringify([flow.focus, flow.modules]));
  check('flow: beats', flow.beats.length >= 4 && flow.beats[0].states.admin === 'admin-start', JSON.stringify(flow.beats));
  check('data: no secrets, no scripts', /secret scan: clean/.test(r.out));
  {
    // The bundle manifest, from the build: every recorded state a live-page scene, nothing else.
    const m = manifestOf(), sc = m.graph.scenes;
    check('manifest: live-page scenes only, one per state', sc.length === ids.length && sc.every(x => x.kind === 'live-page' && x.live && x.live.snapshot === `data/snaps/${S[x.id].snap}.html` && /^[0-9a-f]{64}$/.test(x.live.sha256)) && /0 fallback|manifest.json: \d+ live-page scene\(s\)/.test(r.out) && !/FALLBACK/.test(r.out), JSON.stringify(sc.map(x => [x.id, x.kind])) + r.out.slice(-400));
    check('manifest: streams, beats, focus points, transitions', m.streams.length === 2 && m.beats.length === flow.beats.length && m.focus_points.length === 4 && sc.some(x => (x.transitions || []).some(t => t.stream)), JSON.stringify([m.streams, m.focus_points.map(f => f.id)]));
    const v = await run(['validate', DEMO]);
    check('manifest: validates', v.code === 0 && !/fallback/.test(v.out), v.out);
  }
  {
    const H = JSON.parse(readFileSync(join(DEMO, 'data', 'snaps', 'hovers-chat.json'), 'utf8'));
    const texts = H.defs.flatMap(d => (d.portals || []).map(q => q.text));
    check('hovers: a chip\'s card and the Projects section', texts.some(t => /Your work: mail/.test(t)) && H.defs.some(d => (d.ops || []).some(o => /New project/.test(o.html || ''))), JSON.stringify(texts).slice(0, 300));
    check('clicks: the menu with its lazy stylesheet', (H.clicks || []).some(c => c.name === 'More options' && c.restore === 'escape') && /fx-menu/.test(Object.values(H.css).join('')), JSON.stringify((H.clicks || []).map(c => [c.name, c.restore])));
  }

  {
    // Story rules (Start from a brief), in a copy of the demo: her words on every frame of the answer one names, the
    // recorded words left on the screens it doesn't; another on a screen, checked on the published build.
    const story = join(tmp, 'story');
    cpSync(DEMO, story, { recursive: true });
    const [name] = Object.keys(flow.streams), answerSnap = S[flow.streams[name].to].snap;
    writeFileSync(join(story, 'flow.editor.json'), JSON.stringify({ version: 1, edits: [{ replace: ['six days', 'five days'], in: [`stream:${name}`], whole: true, story: 'c1' }, { replace: ['Friday', 'Monday'], in: [answerSnap], whole: true, story: 'c2' }] }));
    const b = await run(['build', '--from-raw'], { cwd: story });
    const dir = join(story, 'data', 'streams', name);
    const frames = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.html')).map(f => readFileSync(join(dir, f), 'utf8')) : [];
    const snap = readFileSync(join(story, 'data', 'snaps', answerSnap + '.html'), 'utf8');
    check('build: a story rule shows her words on every frame of its answer, and nowhere else', b.code === 0 && frames.some(h => /five days/.test(h)) && !frames.some(h => /six days/.test(h)) && /six days/.test(snap), b.out.slice(-800));
    check('build: a story rule on a screen, checked on the published build', b.code === 0 && /Monday/.test(snap) && !/Friday/.test(snap), b.out.slice(-800));
    rmSync(story, { recursive: true, force: true });
  }
  {
    const simple = join(tmp, 'no-stream');
    const created = await run(['new', 'no-stream', '--dir', tmp, '--app', `chat=${fx.chat}`]);
    if (created.code === 0) writeFileSync(join(simple, 'recording.json'), JSON.stringify({
      states: { 'chat-start': { app: 'chat', snap: 'chat-start' } },
      beats: [{ label: 'Start', active: 'chat', states: { chat: 'chat-start' } }],
    }));
    const built = created.code === 0
      ? await run(['build'], { cwd: simple, env: { REPLICA_RAW: join(tmp, 'raw') } })
      : created;
    check('build: a first capture without streams', built.code === 0 && existsSync(join(simple, 'data', 'streams')), built.out.slice(-500));
  }
  {
    const unchanged = join(DEMO, 'data', 'snaps', 'chat-start.html');
    const stale = join(DEMO, 'data', 'snaps', 'stale-publish-test.html');
    const assetName = readdirSync(join(DEMO, 'data', 'assets')).find(name => name !== 'missing.woff2');
    const asset = assetName && join(DEMO, 'data', 'assets', assetName);
    const assetBytes = asset && readFileSync(asset);
    const staleAsset = join(DEMO, 'data', 'assets', 'stale-publish-test.png');
    const before = statSync(unchanged).mtimeMs;
    writeFileSync(stale, 'stale');
    writeFileSync(staleAsset, 'stale');
    if (asset) unlinkSync(asset);
    const rebuilt = await run(['build', '--force'], at);
    const built = JSON.parse(readFileSync(join(DEMO, 'data', 'build.json'), 'utf8'));
    check('build: publication keeps unchanged files and removes stale files',
      rebuilt.code === 0 && statSync(unchanged).mtimeMs === before && !existsSync(stale) && !existsSync(staleAsset)
        && built.changed.includes('snaps/stale-publish-test.html (removed)')
        && /^[0-9a-f]{16}$/.test(built.files['snaps/chat-start.html'])
        && asset && existsSync(asset) && readFileSync(asset).equals(assetBytes),
      rebuilt.out.slice(-500));
  }
  {
    const marker = join(tmp, 'raw', 'fingerprint-probe.json');
    try {
      writeFileSync(marker, '{"value":"alpha"}');
      const first = await run(['build', '--from-raw'], at);
      const stable = await run(['build', '--from-raw'], at);
      const fingerprintPath = join(DEMO, '.out', 'build-fingerprint.json');
      const fingerprint = JSON.parse(readFileSync(fingerprintPath, 'utf8'));
      fingerprint.algorithm = 'outdated';
      writeFileSync(fingerprintPath, JSON.stringify(fingerprint));
      const codeChanged = await run(['build', '--from-raw'], at);
      check('build: Rust processing changes invalidate the cache',
        codeChanged.code === 0 && !/"upToDate":true/.test(codeChanged.out), codeChanged.out.slice(-500));
      const before = statSync(marker);
      writeFileSync(marker, '{"value":"omega"}');
      utimesSync(marker, before.atime, before.mtime);
      const after = statSync(marker);
      const changed = await run(['build', '--from-raw'], at);
      check('build: content changes with the same size and timestamp force a rebuild',
        first.code === 0 && stable.code === 0 && /"upToDate":true/.test(stable.out)
          && before.size === after.size && Math.round(before.mtimeMs) === Math.round(after.mtimeMs)
          && changed.code === 0 && !/"upToDate":true/.test(changed.out),
        changed.out.slice(-500));
    } finally { if (existsSync(marker)) unlinkSync(marker); }
  }

  // 5 · Serve the replica (tweaks show on reload), and look at the parts that only show when clicked.
  bg(['serve', '--demo', DEMO]);
  await sleep(800);
  // The menu's styles only existed on the real page while it was open: the replica's menu has them.
  {
    const b2 = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
    const p2 = await b2.newPage({ viewport: { width: 1600, height: 900 } });
    const playerRequests = [];
    p2.on('request', request => playerRequests.push(new URL(request.url()).pathname));
    await p2.goto(`http://127.0.0.1:${REPLICA_PORT}/`); await p2.waitForFunction(() => window.d1 && window.d1.state.active);
    check('replica: reads the bundle, not flow.json', playerRequests.includes('/manifest.json') && !playerRequests.includes('/flow.json'), playerRequests.join(' '));
    await p2.evaluate(() => window.d1.go('chat', 'chat-01-message'));
    const at = await p2.evaluate(() => window.d1.locate({ sel: 'button[aria-label="More options"]' }));
    await p2.mouse.click(at.x, at.y); await sleep(300);
    const bg2 = await p2.evaluate(() => { const m = window.d1.doc('chat').querySelector('[role=menu]'); return m && getComputedStyle(m).backgroundColor; });
    check('replica: lazy menu styles', bg2 === 'rgb(250, 240, 255)', String(bg2));
    await p2.keyboard.press('Escape');
    // Resting on Projects first (its hover puts a button in the section), then clicking: the section still collapses.
    const pr = await p2.evaluate(() => window.d1.locate({ sel: 'button[aria-label="Projects"]' }));
    await p2.mouse.move(pr.x, pr.y, { steps: 3 }); await sleep(800);
    const hovering = (await p2.evaluate(() => window.d1.hovers('chat'))).length;
    await p2.mouse.click(pr.x, pr.y); await sleep(300);
    const collapsed = (await p2.evaluate(() => window.d1.clicks('chat'))).some(c => c.name === 'Projects');
    check('replica: a click after its hover', hovering > 0 && collapsed, JSON.stringify({ hovering, collapsed }));
    // Passing over a chip on the way elsewhere leaves nothing waiting to open (as on the real page); resting on it opens its card.
    await p2.evaluate(() => window.d1.go('chat', 'chat-start'));
    const teams = await p2.evaluate(() => window.d1.locate({ sel: 'aside li[role="listitem"]', text: 'Teams' }));
    await p2.mouse.move(teams.x, teams.y); await p2.mouse.move(1599, 450);
    const frame = () => p2.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r))));
    await frame();
    const waiting = await p2.evaluate(() => window.d1.hoverPending('chat'));
    await p2.mouse.move(teams.x, teams.y); await frame(); await p2.evaluate(() => window.d1.idle());
    const card = (await p2.evaluate(() => window.d1.hovers('chat'))).map(h => h.text).join(' / ');
    check('replica: a hover passed over waits for nothing; rested on, it opens', !waiting.length && /^Teams Chats and channels/.test(card), JSON.stringify({ waiting, card }));
    await p2.mouse.move(1599, 450); await frame(); await p2.evaluate(() => window.d1.idle());
    // Each answer's step group shows its own steps (both are "3 steps").
    await p2.evaluate(() => window.d1.go('chat', 'chat-05-send'));
    const own = async () => {
      const g = (await p2.evaluate(() => window.d1.groupButtons('chat'))).find(x => x.key === '3 steps');
      await p2.mouse.click(g.x, g.y); await sleep(400); await p2.evaluate(() => window.d1.idle());
      return (await p2.evaluate(() => window.d1.groupButtons('chat'))).find(x => x.id === g.id);
    };
    const g2 = await own();
    check('replica: a step group shows its own answer\'s steps', g2 && g2.expanded && /Pricing the delay/.test(g2.text) && !/supplier alert/.test(g2.text), JSON.stringify(g2));
    // The other way in does the same (compile/controls.mjs): the take pressed Enter, she clicks Send; the take clicked
    // Send, she presses Enter; the take pressed Escape, she clicks Close. With the real mouse and keyboard.
    {
      const landing = async (app, state, act) => {
        await p2.evaluate(([a, s]) => window.d1.go(a, s), [app, state]); await p2.evaluate(() => window.d1.idle());
        await act(); await sleep(300); await p2.evaluate(() => window.d1.idle());
        return p2.evaluate(a => window.d1.state.states[a], app);
      };
      const clickOn = sel => async () => { const r = await p2.evaluate(s => window.d1.locate({ sel: s }), sel); if (r) await p2.mouse.click(r.x, r.y); };
      const keyIn = (sel, key) => async () => { const r = await p2.evaluate(s => window.d1.locate({ sel: s }), sel); if (r) await p2.mouse.click(r.x, r.y); await p2.keyboard.press(key); };
      const typedBy = kind => Object.entries(S).find(([, s]) => (s.on || []).some(t => kind === 'enter' ? t.enter && !t.paired : t.click && t.typedFrom && !t.paired))?.[0];
      const enterTyped = typedBy('enter'), sendTyped = typedBy('send'), escState = byApp('admin').find(i => S[i].esc);
      const pairs = [
        ['Send where the take pressed Enter', 'chat', enterTyped, keyIn('[aria-label="Message"]', 'Enter'), clickOn('button[aria-label="Send"]')],
        ['Enter where the take clicked Send', 'chat', sendTyped, clickOn('button[aria-label="Send"]'), keyIn('[aria-label="Message"]', 'Enter')],
        ['Close where the take pressed Escape', 'admin', escState, () => p2.keyboard.press('Escape'), clickOn('button[aria-label="Close details"]')],
      ];
      for (const [name, app, state, recorded, other] of pairs) {
        const want = state && await landing(app, state, recorded), got = state && await landing(app, state, other);
        check(`replica: ${name}`, !!state && want !== state && got === want, JSON.stringify({ state, want, got }));
      }
    }
    // A frame the next screen has and this one doesn't is put in by the move, and loads before the move is done,
    // however slowly it arrives (the admin center's hidden frames: two runs differed by whether they had loaded).
    {
      const p3 = await b2.newPage({ viewport: { width: 1600, height: 900 } });
      await p3.route(/\/snaps\/chat-01-message\.html(\?.*)?$/, async route => { const r = await route.fetch(); route.fulfill({ response: r, body: (await r.text()).replace('</body>', '<iframe data-d1-frame="f98" src="/snaps/chat-01-message.f98.html"></iframe></body>') }); });
      await p3.route(/\/snaps\/chat-01-message\.json(\?.*)?$/, async route => { const r = await route.fetch(); const info = await r.json(); (info.frames = info.frames || []).push({ key: 'f98' }); route.fulfill({ response: r, body: JSON.stringify(info) }); });
      await p3.route(/\/snaps\/chat-01-message\.f98\.html(\?.*)?$/, async route => { await sleep(800); route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><p>slow frame</p></body></html>' }); });
      await p3.goto(`http://127.0.0.1:${REPLICA_PORT}/`); await p3.waitForFunction(() => window.d1 && window.d1.state.active);
      const slow = await p3.evaluate(async () => {
        await window.d1.go('chat', 'chat-start'); await window.d1.idle();
        await window.d1.morph('chat', 'chat-01-message'); await window.d1.idle();
        const f = window.d1.doc('chat').querySelector('iframe[data-d1-frame="f98"]');
        return { there: !!f, text: f && f.contentDocument && f.contentDocument.body ? f.contentDocument.body.innerText : null, errors: window.d1.errors };
      });
      check('replica: a frame a move puts in has loaded when the move is done', slow.there && slow.text === 'slow frame' && !slow.errors.length, JSON.stringify(slow));
      // A focus line that ends in a bold name, as Copilot writes them: found as one sentence.
      const bold = await p3.evaluate(() => {
        window.d1.doc('chat').body.insertAdjacentHTML('beforeend', '<p>A saved skill called <strong>zz-triage</strong>. It scored 96.</p>');
        return window.d1.focus.locatePoint({ app: 'chat', states: ['chat-01-message'], find: 'A saved skill called zz-triage.' });
      });
      check('focus: a line ending in a bold name is found', !!bold, JSON.stringify(bold));
      // The same words twice, one drawn over (the admin center's nav "Users" under a panel with its own "Users" tab).
      const twice = await p3.evaluate(() => {
        window.d1.doc('chat').body.insertAdjacentHTML('beforeend', '<p style="position:fixed;left:10px;top:200px;margin:0">zz-Users</p><div style="position:fixed;left:0;top:190px;width:300px;height:60px;background:#fff;z-index:9"></div><p style="position:fixed;left:400px;top:200px;margin:0">zz-Users</p>');
        const l = window.d1.focus.locatePoint({ app: 'chat', states: ['chat-01-message'], find: 'zz-Users' });
        return l && l.box;
      });
      check('focus: words shown twice land on the copy nothing covers', !!twice && twice[0] > 300, JSON.stringify(twice));
      await p3.close();
    }
    await b2.close();
  }
  // 6 · Release: the full checklist (two identical runs included), a secret scan, a commit.
  t1 = Date.now();
  r = await run(['release'], { ...at, echo: true });
  times.release = Math.round((Date.now() - t1) / 1000);
  let fid = JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8'));
  for (const item of fid.items) check(`fidelity: ${item.id}`, item.status !== 'fail', item.detail);
  check('release passes and commits', r.code === 0 && /saved [0-9a-f]+ release/.test(r.out), r.out.slice(-600));
  const two = fid.items.find(i => i.id === 'two-run');
  check('two runs identical', two && two.status === 'pass', two && two.detail);
  const it = id => fid.items.find(i => i.id === id) || {};
  check('focus points: each lands on screen with its mark, the same twice; beat keys, ↑/↓, Esc and ⌥0', it('focus').status === 'pass' && /4 points/.test(it('focus').detail), JSON.stringify(it('focus')));
  check('cold start: three fresh clones, each first run identical to the warm runs', it('cold-start').status === 'pass' && /^3 clones/.test(it('cold-start').detail), JSON.stringify(it('cold-start')));
  times.focus = it('focus').secs; times.coldStart = it('cold-start').secs;
  // The hover check reads the player, not the clock: with every page timer 300 ms late (a loaded runner; on Windows
  // CI a 32 ms hover delay once fired 277 ms after the pointer arrived), every hover still shows.
  {
    const hc = spawnSync(process.execPath, [join(KIT, 'checks', 'hover-check.mjs'), '--demo', DEMO, '--url', `http://127.0.0.1:${REPLICA_PORT}/`, '--speed', '10', '--no-sheet'], { env: { ...process.env, SCENECAST_LATE_TIMERS: '300' }, encoding: 'utf8' });
    let rep = null; try { rep = JSON.parse(readFileSync(join(DEMO, '.out', 'hovers', 'report.json'), 'utf8')); } catch (e) {}
    check('hovers: every one shows with the page\'s timers running late', rep && rep.total > 0 && rep.shown === rep.total, rep ? JSON.stringify(rep.failed).slice(0, 1500) : (hc.stdout + hc.stderr).slice(-600));
  }
  {
    const output = join(tmp, 'static-export');
    const exported = await run(['export-html', DEMO, output], at);
    check('static export: created', exported.code === 0, exported.out);
    if (exported.code === 0) {
      const validated = await run(['validate', output], at);
      check('static export: bundle references resolve', validated.code === 0, validated.out);
      const failures = [];
      const server = createHttpServer((req, res) => {
        const path = new URL(req.url, 'http://localhost').pathname;
        const rel = path.startsWith('/nested/') ? decodeURIComponent(path.slice('/nested/'.length)) || 'index.html' : '';
        if (!rel || rel.split('/').some(part => part === '..' || part === '.')) { res.writeHead(404); return res.end(); }
        const file = join(output, rel);
        if (!existsSync(file) || !statSync(file).isFile()) { failures.push(path); res.writeHead(404); return res.end(); }
        const type = rel.endsWith('.html') ? 'text/html' : rel.endsWith('.js') ? 'text/javascript' : rel.endsWith('.css') ? 'text/css' : rel.endsWith('.json') ? 'application/json' : 'application/octet-stream';
        res.writeHead(200, { 'content-type': type }); res.end(readFileSync(file));
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${server.address().port}/nested/`, hashes = [];
      try {
        for (let i = 0; i < 3; i++) {
          const browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
          const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
          await page.goto(url); await page.waitForFunction(() => window.d1 && window.d1.state.active);
          await page.evaluate(() => window.d1.idle());
          hashes.push(createHash('sha256').update(await page.screenshot()).digest('hex'));
          await browser.close();
        }
        check('static export: three identical cold starts', new Set(hashes).size === 1 && !failures.length, JSON.stringify({ hashes, failures }));
        const fidelity = await run(['check', '--url', url, '--only', 'two-run,keys,focus,clicks,hovers,drags,zoom'], at);
        check('static export: interaction and two-run checks', fidelity.code === 0, fidelity.out.slice(-1000));
        const fileUrl = pathToFileURL(join(output, 'index.html')).href, fileHashes = [], fileErrors = [];
        for (let i = 0; i < 3; i++) {
          const browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
          const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
          page.on('request', request => { if (/^https?:/.test(request.url())) fileErrors.push(request.url()); });
          page.on('pageerror', error => fileErrors.push(error.message));
          await page.goto(fileUrl); await page.waitForFunction(() => window.d1 && window.d1.state.active);
          await page.evaluate(() => window.d1.idle());
          fileErrors.push(...await page.evaluate(() => window.d1.errors));
          fileHashes.push(createHash('sha256').update(await page.screenshot()).digest('hex'));
          await browser.close();
        }
        check('folder export: three identical offline cold starts', new Set(fileHashes).size === 1 && !fileErrors.length, JSON.stringify({ fileHashes, fileErrors }));
        // The checks read the export's own bundle: the demo's authoring flow.json is moved away while they run.
        const flowFile = join(DEMO, 'flow.json'), flowAside = join(tmp, 'flow.json.aside');
        renameSync(flowFile, flowAside);
        let offline;
        try { offline = await run(['check', '--url', fileUrl, '--only', 'two-run,composer,keys,focus,clicks,hovers,drags,zoom'], at); }
        finally { renameSync(flowAside, flowFile); }
        check('folder export: offline interaction and two-run checks, from the export\'s bundle alone', offline.code === 0, offline.out.slice(-1000));
        if (await edgeHere(check)) {
          const edge = await run(['check', '--url', fileUrl, '--only', 'composer,keys,focus'], { ...at, env: { REPLICA_CHROME_CHANNEL: 'msedge' } });
          const result = JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8'));
          check('folder export: Edge presenter keys and focus',
            edge.code === 0 && ['composer', 'keys', 'focus'].every(id => result.items.some(item => item.id === id && item.status === 'pass')), edge.out.slice(-1000));
        }
        const dataFile = join(output, 'offline-data.js');
        const data = JSON.parse(readFileSync(dataFile, 'utf8').replace(/^globalThis\.__scenecastFiles=/, '').replace(/;\s*$/, ''));
        for (const [id, text] of [['chat-start', 'first frame'], ['chat-01-message', 'second frame']]) {
          const html = data[`snaps/${id}.html`], meta = data[`snaps/${id}.json`];
          html.text = html.text.replace('</body>', `<iframe data-d1-frame="f99" src="../snaps/${id}.f99.html"></iframe></body>`);
          const info = JSON.parse(meta.text); info.frames.push({ key: 'f99' }); meta.text = JSON.stringify(info);
          data[`snaps/${id}.f99.html`] = { text: `<!doctype html><html><body><p>${text}</p></body></html>` };
        }
        writeFileSync(dataFile, `globalThis.__scenecastFiles=${JSON.stringify(data)};\n`);
        const browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
        const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
        await page.goto(fileUrl); await page.waitForFunction(() => window.d1 && window.d1.state.active);
        await page.waitForFunction(() => window.d1.doc('chat').querySelector('iframe[data-d1-frame="f99"]')?.contentDocument?.body?.innerText === 'first frame');
        const frame = await page.evaluate(async () => {
          const before = window.d1.doc('chat').querySelector('iframe[data-d1-frame="f99"]');
          await window.d1.morph('chat', 'chat-01-message'); await window.d1.idle();
          return { same: before === window.d1.doc('chat').querySelector('iframe[data-d1-frame="f99"]'), text: before.contentDocument?.body?.innerText, errors: window.d1.errors };
        });
        check('folder export: captured frames morph in place', frame.same && frame.text === 'second frame' && !frame.errors.length, JSON.stringify(frame));
        await browser.close();
      } finally { await new Promise(resolve => server.close(resolve)); }
    }
  }
  if (await edgeHere(check)) {
    const edge = await run(['check', '--only', 'composer,keys,focus'], { ...at, env: { REPLICA_CHROME_CHANNEL: 'msedge' } });
    const result = JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8'));
    check('Edge: presenter keys and focus', edge.code === 0 && ['composer', 'keys', 'focus'].every(id => result.items.some(item => item.id === id && item.status === 'pass')), edge.out.slice(-800));
  }
  // 7 · A tweak: one line, shown on reload with no build; the quick check covers only the screens it touched.
  t1 = Date.now();
  r = await run(['text', 'by six days', 'by a week'], at);
  const page = await (await fetch(`http://127.0.0.1:${REPLICA_PORT}/snaps/chat-01-message.html`)).text();
  times.tweakVisible = +((Date.now() - t1) / 1000).toFixed(1);
  check('tweak: shows on reload, without a build', /by a week/.test(page) && !/by six days/.test(page), page.slice(0, 200));
  t1 = Date.now();
  r = await run(['quick'], at);
  times.quick = Math.round((Date.now() - t1) / 1000);
  const q = JSON.parse(readFileSync(join(DEMO, '.out', 'quick.json'), 'utf8'));
  check('quick: under 3 minutes', times.quick < 180, `${times.quick} s`);
  check('quick: only the screens the tweak touched, and they pass', q.pass && q.scope.includes('chat-01-message') && !q.scope.some(x => x.startsWith('admin')) && q.scope.length < Object.keys(flow.states).length, JSON.stringify([q.scope, q.items.filter(i => i.status === 'fail')]));
  // 8 · Release again: the tweak baked in, the full checklist, a commit; then nothing pending.
  t1 = Date.now();
  r = await run(['release'], at);
  times.release2 = Math.round((Date.now() - t1) / 1000);
  fid = JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8'));
  const built = readFileSync(join(DEMO, 'data', 'snaps', 'chat-01-message.html'), 'utf8');
  check('release: the tweak baked in, checklist passes', r.code === 0 && fid.pass && /by a week/.test(built), fid.items.filter(i => i.status === 'fail').map(i => `${i.id}: ${i.detail}`).join('\n') || r.out.slice(-600));
  // A file only on this machine (kept out of git): the warm runs still pass, a fresh clone doesn't.
  {
    const img = (readFileSync(join(DEMO, 'data', 'snaps', 'chat-start.html'), 'utf8').match(/<img[^>]*src="\/assets\/([^"]+)"/) || [])[1];
    const gi = readFileSync(join(DEMO, '.gitignore'), 'utf8');
    const git = (...a) => spawnSync('git', ['-C', DEMO, ...a], { encoding: 'utf8' });
    git('rm', '--cached', '-q', `data/assets/${img}`); writeFileSync(join(DEMO, '.gitignore'), gi + `data/assets/${img}\n`);
    r = await run(['check', '--only', 'two-run,cold-start'], at);
    const f2 = JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8')), c2 = f2.items.find(i => i.id === 'cold-start') || {};
    check('cold start: catches a file that isn\'t in the repository', !!img && c2.status === 'fail' && /clone 1: .*(404|failed|differ)/.test(c2.detail) && (f2.items.find(i => i.id === 'two-run') || {}).status === 'pass', JSON.stringify([img, c2]));
    writeFileSync(join(DEMO, '.gitignore'), gi); git('reset', '-q');
  }
  r = await run(['status'], at);
  check('status: nothing pending', /build +up to date/.test(r.out) && /all committed/.test(r.out), r.out);
  // 9 · Script to focus points, and the editor in Chrome and Edge (script-focus.mjs). Scenecast's own packages: the
  // engine on its own (jldeen/stuntdouble) doesn't have them.
  if (has('script') && has('editor')) await scriptAndEditor({ DEMO, BIN, check, times });
  else console.log('SKIP script to focus points and the editor: @scenecast/script and @scenecast/editor aren\'t installed');
  // 10 · The presenter guide (presenter-walk.mjs): notes, pictures, and the walk as a Mac and as Edge on Windows.
  Object.assign(times, Object.fromEntries(Object.entries(await presenterWalk({ DEMO, BIN, check })).map(([k, v]) => [k === 'secs' ? 'presenter' : 'presenter' + k[0].toUpperCase() + k.slice(1), v])));
  // 11 · Who's presenting (presenter-swap.mjs): found at build, swapped by ?presenter= and `presenter`, no rebuild.
  times.presenterSwap = (await presenterSwapTest({ DEMO, BIN, check })).secs;
  console.log('TIMES ' + JSON.stringify(times));
  writeFileSync(join(tmp, 'times.json'), JSON.stringify(times));
} catch (e) {
  if (e !== RECORD_ONLY) check('selftest ran to the end', false, String(e.stack || e));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (ctx && MODE === 'extension') await ctx.close().catch(() => {});
  if (MODE === 'capture') spawnSync(BIN, ['capture', 'stop', '--demo', join(tmp, 'fixture-demo')], { stdio: 'ignore', timeout: 30000 });
  // On Windows the scenecast binary waits on Node rather than becoming it: stop the whole tree.
  for (const p of procs) { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); else p.kill(); }
  fx.close();
  if (keep || fails.length) console.log('demo folder: ' + tmp); else rmSync(tmp, { recursive: true, force: true });
  if (process.env.SCENECAST_SELFTEST_KEEP) writeFileSync(process.env.SCENECAST_SELFTEST_KEEP, tmp);
}
console.log(fails.length ? `${fails.length} FAILED` : 'ALL PASS');
process.exit(fails.length ? 1 : 0);
