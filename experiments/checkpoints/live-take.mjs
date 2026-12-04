// A live checkpoint take of a real demo, read-only, the way she'd record it (the scenecast CLI: receiver, preflight,
// record start, her steps, record stop), then the build and the walk. Not run until the capture-time secret
// redactor is in the receiver: it refuses to start before.
//   node experiments/checkpoints/live-take.mjs --track <demo dir> --steps <steps.json> --out <scratch dir>
//        [--compare <experiment replica dir>] [--port 47890] [--check]
// --check: everything but the take (the redactor, ports, folders, the profile, the steps), then exit.
// Guards, all hard:
//   - the receiver scrubs secrets before it writes (scrubSecrets from @stuntdouble/core/lib/scrub-secrets.mjs);
//   - never ports 4720–4728 or 4775–4777, never a folder in ~/git/frontier-ch2 or a repository;
//   - a copy of the signed-in capture profile, never the profile (removed at the end, whatever happens);
//   - the capture host's guard on from the first request (hold: every web host, the apps' packs' reads allowed);
//   - each step's screen against the existing recording's (--compare): one that reads differently stops the take
//     (someone may be working in the tenant) and says where, before anything else is recorded.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { profileDir } from '@stuntdouble/capture/browser.mjs';
import { scan } from '@stuntdouble/checks/secrets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const CHECK = process.argv.includes('--check');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const say = s => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`);
const stop = (why, code = 2) => { say(`stopped: ${why}`); process.exit(code); };

// 1 · The guards that need nothing started.
const receiverSrc = readFileSync(join(ROOT, 'packages', 'capture', 'receiver.mjs'), 'utf8');
if (!existsSync(join(ROOT, 'packages', 'core', 'lib', 'scrub-secrets.mjs')) || !/scrubSecrets\s*\(/.test(receiverSrc)) stop("the capture-time secret redactor isn't in the receiver yet (scrubSecrets in packages/capture/receiver.mjs): no live take before it is");
if (!arg('track') || !arg('steps') || !arg('out')) stop('--track, --steps and --out are all needed');
const TRACK = resolve(arg('track')), STEPS = resolve(arg('steps')), OUT = resolve(arg('out'));
if (!existsSync(join(TRACK, 'demo.json'))) stop(`no demo.json in ${TRACK}`);
if (!existsSync(STEPS)) stop(`no steps file ${STEPS}`);
const FRONTIER = join(homedir(), 'git', 'frontier-ch2');
// The take's folder is emptied first: only a new one, or one this harness made (its marker), and never one that
// is, holds or sits in anything that matters.
const within = (a, b) => { const r = relative(b, a); return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r)); };
const MARK = '.live-take';
const inRepo = d => { for (let x = d; ; x = dirname(x)) { if (existsSync(join(x, '.git'))) return x; if (dirname(x) === x) return null; } };
if (inRepo(OUT)) stop(`${OUT} is in a repository (${inRepo(OUT)}): a scratch folder only`);
for (const [name, p] of [['the home folder', homedir()], ['this repository', ROOT], ['~/git/frontier-ch2', FRONTIER], ['the demo', TRACK], ['the steps', STEPS]]) if (within(p, OUT) || within(OUT, p) && name !== 'the home folder') stop(`${OUT} is or holds ${name}: a scratch folder only`);
if (existsSync(OUT) && readdirSync(OUT).length && !existsSync(join(OUT, MARK))) stop(`${OUT} has files this harness didn't make: an empty or new folder only`);
const PORT = +arg('port', 47890), RX = PORT + 1;
for (const p of [PORT, RX]) if ((p >= 4720 && p <= 4728) || (p >= 4775 && p <= 4777) || (p >= 47621 && p <= 47630)) stop(`port ${p} is someone else's`);
const track = JSON.parse(readFileSync(join(TRACK, 'demo.json'), 'utf8'));
const steps = JSON.parse(readFileSync(STEPS, 'utf8'));
const cap = track.capture || {};
const src = /^[\w.-]+$/.test(cap.profile || 'default') ? profileDir(cap.profile || 'default') : resolve((cap.profile || '').replace(/^~/, homedir()));
if (!existsSync(src)) stop(`no capture profile at ${src} (sign in first: scenecast capture sign-in)`);
if (within(src, OUT) || within(OUT, src)) stop(`${OUT} is or holds the capture profile: a scratch folder only`);
// Steps it plays as she would: a click, typing, a key, Enter, a wait. Anything else isn't skipped quietly.
const odd = steps.map((s, i) => [i + 1, Object.keys(s).filter(k => !['app', 'click', 'type', 'press', 'enter', 'waitFor', 'note'].includes(k))]).filter(([, k]) => k.length);
if (odd.length) stop(`steps it can't play: ${odd.map(([i, k]) => `${i} (${k.join(', ')})`).join('; ')}`);
// The existing recording each step's screen is held to: the experiment replica's path, screen by screen.
let ref = null;
if (arg('compare')) {
  const f = JSON.parse(readFileSync(join(resolve(arg('compare')), 'flow.json'), 'utf8'));
  // Step i's screen there: the last path entry its step made (record.mjs keeps p.step); a step that changed nothing
  // made none, and keeps the screen of the step before.
  const at = i => { for (let k = f.path.length - 1; k >= 0; k--) if (f.path[k].step === i) return f.path[k]; return i > 0 ? at(i - 1) : f.path[0]; };
  ref = steps.map((s, i) => { const p = at(i), st = p && f.states[p.state]; return st ? words(readFileSync(join(resolve(arg('compare')), st.file), 'utf8')) : null; });
}
function words(html) {
  const t = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
  return new Set(t.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) || []);
}
const alike = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.max(1, Math.max(a.size, b.size)); };
say(`${steps.length} steps on ${track.apps.map(a => a.id).join(', ')}; profile ${src}; ports ${PORT}/${RX}${ref ? `; held to ${arg('compare')}` : ''}`);
if (CHECK) { say('check: all guards pass; nothing started'); process.exit(0); }

// 2 · The take's folder, its demo, and a copy of the profile.
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, MARK), '');
const PROFILE = join(OUT, 'profile'), DEMO = join(OUT, 'demo'), RAW = join(OUT, 'raw');
const procs = [];
let browser = null;
const cleanup = async () => {
  try { if (browser) await browser.close(); } catch (e) {}
  spawnSync(BIN, ['capture', 'stop'], { cwd: DEMO, env: ENV, stdio: 'ignore' });
  for (const p of procs) try { p.kill(); } catch (e) {}
  rmSync(PROFILE, { recursive: true, force: true });
};
const BIN = process.env.SCENECAST_BIN ? resolve(process.env.SCENECAST_BIN) : join(ROOT, 'target', 'debug', 'scenecast');
const ENV = { ...process.env, REPLICA_RX_PORT: String(RX), REPLICA_NO_OPEN: '1' };
process.on('exit', () => rmSync(PROFILE, { recursive: true, force: true }));
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(sig, async () => { await cleanup(); process.exit(code); });
const r0 = spawnSync('rsync', ['-a', ...['Singleton*', '*Cache*', 'Code Cache', 'GPUCache', 'Service Worker/CacheStorage', 'DevToolsActivePort'].flatMap(x => ['--exclude', x]), src + '/', PROFILE + '/']);
if (r0.status !== 0) { await cleanup(); stop('the profile copy failed'); }
mkdirSync(DEMO, { recursive: true });
const demo = { ...track, name: 'live-' + (track.name || 'take'), port: PORT, receiverPort: RX, raw: RAW, recorder: 'checkpoints',
  capture: { ...cap, profile: PROFILE, quick: false }, record: { ...(track.record || {}) } };
delete demo.out;
writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(demo, null, 2));
for (const f of ['flow.overrides.mjs', 'redact.json']) if (existsSync(join(TRACK, f))) cpSync(join(TRACK, f), join(DEMO, f));

// 3 · Receiver, capture browser, the take.
const run = (args, limitS = 600) => new Promise(res => {
  const p = spawn(BIN, args, { cwd: DEMO, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => { out += `\n(timed out after ${limitS} s)`; p.kill(); }, limitS * 1000);
  p.on('close', code => { clearTimeout(t); res({ code, out }); });
});
const json = s => { try { return JSON.parse(s.slice(s.indexOf('{'))); } catch (e) { return { raw: s.slice(-600) }; } };
const cmd = async (...a) => json((await run(a)).out);
const report = { track: TRACK, steps: [], at: new Date().toISOString() };
try {
  procs.push(spawn(BIN, ['receiver', '--demo', DEMO], { cwd: DEMO, env: ENV, stdio: 'ignore' }));
  await sleep(800);
  const pf = await cmd('preflight', '--json');
  if (pf.ready !== true) throw new Error(`preflight: ${JSON.stringify(pf).slice(0, 600)}`);
  const hs = JSON.parse(readFileSync(join(DEMO, '.out', 'capture.json'), 'utf8'));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${hs.cdp}`);
  const ctx = browser.contexts()[0];
  const pageOf = id => { const a = demo.apps.find(x => x.id === id); return ctx.pages().find(p => p.url().includes(a.match)); };
  for (const p of ctx.pages()) p.bringToFront = async () => {};
  const settled = async () => { await sleep(300); for (let i = 0, ok = 0; i < 1200; i++) { const s = await cmd('record', 'status'); if (!s.busy && !(s.typing || []).length) { if (++ok >= 2) return s; } else ok = 0; await sleep(200); } throw new Error('the recorder never settled'); };
  const target = (p, c) => (typeof c === 'string' ? p.getByText(c, { exact: false })
    : c.sel ? p.locator(c.sel) : p.getByRole(c.role, { name: /^\/.*\/$/.test(c.name) ? new RegExp(c.name.slice(1, -1), 'i') : c.name, exact: !!c.exact })).filter({ visible: true }).nth(c.nth || 0);
  const t0 = Date.now();
  const s0 = await cmd('record', 'start');
  if (s0.recording !== true || s0.mode !== 'checkpoints') throw new Error(`record start: ${JSON.stringify(s0).slice(0, 400)}`);
  await settled();
  for (const [i, s] of steps.entries()) {
    const page = pageOf(s.app || demo.apps[0].id);
    if (!page) throw new Error(`step ${i + 1}: no tab for ${s.app}`);
    const a0 = Date.now();
    if (s.click) { const t = target(page, s.click); await t.waitFor({ state: 'visible', timeout: 30000 }); const b = await t.boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); }
    if (s.type) await page.keyboard.type(s.type, { delay: 25 });
    if (s.press) await page.keyboard.press(s.press);
    if (s.enter) await page.keyboard.press('Enter');
    if (s.waitFor) await target(page, s.waitFor).waitFor({ state: 'visible', timeout: 30000 });
    await settled();
    const row = { i: i + 1, note: s.note, ms: Date.now() - a0 };
    // As the existing recording has it? A screen that reads differently stops the take here.
    if (ref && ref[i]) {
      const now = words(await page.evaluate(() => document.documentElement.outerHTML));
      row.alike = Math.round(alike(now, ref[i]) * 100) / 100;
      if (row.alike < 0.8) { report.steps.push(row); await cmd('record', 'stop'); throw new Error(`step ${i + 1} (${s.note || ''}): live reads ${Math.round(row.alike * 100)} % like the existing recording; stopped, nothing built`); }
    }
    report.steps.push(row);
    say(`step ${i + 1}: ${s.note || ''} (${row.ms} ms${row.alike !== undefined ? `, ${Math.round(row.alike * 100)} % alike` : ''})`);
  }
  const st = await cmd('record', 'stop');
  report.take = { secs: Math.round((Date.now() - t0) / 1000), timing: st.timing, notes: st.notes };
  await browser.close(); browser = null;
  await cmd('capture', 'stop');
  // 4 · Nothing secret in raw, the build, the walk.
  const leaks = scan([RAW]);
  report.rawScan = leaks.map(f => `${f.file}:${f.line} ${f.rule}`);
  if (leaks.length) throw new Error(`the raw take has ${leaks.length} secret finding(s) after the redactor: ${report.rawScan.slice(0, 5).join('; ')}`);
  const b = await run(['build', '--demo', DEMO], 1800);
  report.build = { code: b.code, tail: b.out.split('\n').slice(-4) };
  if (b.code !== 0) throw new Error('the build stopped: ' + b.out.slice(-600));
  const w = spawnSync(process.execPath, [join(ROOT, 'packages', 'checks', 'readiness.mjs'), '--demo', DEMO], { encoding: 'utf8', timeout: 3600000 });
  report.walk = w.stdout.split('\n').filter(l => /^(next|mouse|arrival|sizes|stage|density|ready|FAIL)/.test(l));
  say(report.walk.join('\n'));
} catch (e) {
  report.error = e.message.split('\n')[0];
  say('stopped: ' + report.error);
} finally {
  await cleanup();
  writeFileSync(join(OUT, 'live-take.json'), JSON.stringify(report, null, 1));
  say(`report: ${join(OUT, 'live-take.json')}`);
}
process.exit(report.error ? 1 : 0);
