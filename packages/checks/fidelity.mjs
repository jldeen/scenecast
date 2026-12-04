// The fidelity checklist (docs/checklist.md), run on a built replica in headless Chrome. Every item passes, fails,
// warns, or is left to a person (manual). Writes .out/fidelity.json and .out/fidelity.md; exits 1 on any failure.
//   node checks/fidelity.mjs --demo <dir> [--quick] [--states id,id] [--url …] [--skip id,id] [--only id,id]
//                            [--speed 10] [--jobs N]
// Items: secrets, redact, presenter (nothing of the recorded presenter left after the swap), render, two-run, light, transitions, composer, keys, ready, walk, lists, zoom, clicks, drags, pan-zoom, groups, chips,
// reset, hovers, notes (the presenter guide), contact-sheet, then the manual ones. The replica server is started for the
// run on a free port if the demo's isn't up.
// Fast: the items run at the same time (--jobs pages at once), on a clock --speed times faster (the replica's
// ?speed=; every screen comes out the same as at speed 1).
// --quick checks only what changed since the last passing check (.out/check-base.json): the screens whose served
// page, frames or definition changed (tweaks included, as the server applies them), with their controls, groups,
// panes and chips; the presenter keys if the beats changed; hovers if an app's hover data changed. No two-run, zoom,
// drags, pan-zoom, reset or contact sheet: those are for a release (scenecast fidelity, no --quick).
import { at as __at } from '@stuntdouble/core/lib/at.mjs';
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, rmSync, statSync, copyFileSync, mkdtempSync, constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { cpus } from 'node:os';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { scratchDir } from '@stuntdouble/core/lib/test-fence.mjs';
import { scan } from './secrets.mjs';
import { readRedact, originals as redactOriginals, findLeaks } from '@stuntdouble/core/lib/redact.mjs';
import { presenterCheck } from './presenter-check.mjs';
import { readPresenter } from '@stuntdouble/core/lib/presenter.mjs';
import { comparePngs, luminance } from './compare.mjs';
import { textOverlaps } from './overlap.mjs';
import { renamedNames, listDupes, listsOn } from './list-dupes.mjs';
import { staleOn } from '@stuntdouble/core/lib/stale.mjs';
import { focusLands } from './lands.mjs';
import { offBoxes, describeOff } from './popover-place.mjs';
import { MOD, idle, stateOf, locate, clickOn, focusIn } from './drive.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const demo = loadDemo(args);
let URL = arg(args, '--url', demo.url);
const fileBase = new globalThis.URL(URL).protocol === 'file:' ? new globalThis.URL('.', URL).href : null;
const QUICK = args.includes('--quick');
const SPEED = +arg(args, '--speed', 10);
const JOBS = +arg(args, '--jobs', Math.max(2, Math.min(6, cpus().length - 2)));
const T_START = Date.now();
const skip = new Set((arg(args, '--skip', '') || '').split(',').filter(Boolean));
const only = new Set((arg(args, '--only', '') || '').split(',').filter(Boolean));
const want = id => !skip.has(id) && (!only.size || only.has(id));
const VP = demo.cfg.viewport;
// --sizes, --zooms, --matrix (matrix.mjs): the walk, the hovers and the flash check again at each window size and
// zoom, failing if any size fails. The layout check always runs at them (--matrix stage without).
const MX = ['--sizes', '--zooms', '--matrix'].flatMap(k => arg(args, k, null) ? [k, arg(args, k, null)] : []);
const SKIP_APPS = arg(args, '--skip-apps', null);
// The recorded size and a presenter's narrower stage windows (62.5% and half): a narrower window plays other captures.
const SIZES = [[VP.width, VP.height], [Math.round(VP.width * 0.625), Math.round(VP.height * 0.8)], [Math.round(VP.width * 0.5), Math.round(VP.height * 0.75)]];
const items = [];
const add = (id, title, status, detail = '') => { items.push({ id, title, status, detail: String(detail).slice(0, 4000), secs: taskSecs(id) }); console.log(`${status.toUpperCase().padEnd(6)} ${id}: ${String(detail).split('\n')[0].slice(0, 160)}`); };
const started = {};
const taskSecs = id => started[id] ? Math.round((Date.now() - started[id]) / 100) / 10 : undefined;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const node = (script, a) => new Promise(res => { const p = spawn(process.execPath, [__at(script), ...a], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', code => res({ code, out: o })); });
mkdirSync(demo.out, { recursive: true });
// A run that stops part way (a browser or server gone) still leaves its report, saying why, with what it found so
// far: without one the app could only say the checks didn't run.
const stoppedEarly = e => {
  const why = String(e && e.stack || e).slice(0, 1500);
  console.log(`FAIL   run: the checks stopped: ${why.split('\n')[0]}`);
  try { writeFileSync(join(demo.out, QUICK ? 'quick.json' : 'fidelity.json'), JSON.stringify({ demo: demo.name, at: new Date().toISOString(), quick: QUICK, pass: false, items: [...items, { id: 'run', title: 'The checks ran to the end', status: 'fail', detail: 'the checks stopped: ' + why }] }, null, 1)); } catch (x) { /* the folder's gone */ }
  try { server?.kill(); } catch (x) { /* gone */ }
  process.exit(2);
};
process.on('uncaughtException', stoppedEarly);
process.on('unhandledRejection', stoppedEarly);

// The replica server: started here if it isn't running.
let server = null;
const up = async () => { if (fileBase) return true; try { return (await fetch(new globalThis.URL('__replica/status', URL))).ok; } catch (e) { return false; } };
if (!(await up())) {
  // Not on the demo's own port unless asked for (--url): the editor or the stage may start there while this runs.
  if (!arg(args, '--url')) URL = `http://127.0.0.1:${await new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); })}/`;
  server = spawn(process.execPath, [__at('player/serve.mjs'), '--demo', demo.dir, '--port', String(new globalThis.URL(URL).port)], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1' } });
  for (let i = 0, n = arg(args, '--url') ? 50 : 150; i < n && !(await up()); i++) await sleep(100);
  // (At --url a static export's own server answers pages, not the status: there, the pages are checked as they are.)
  if (!arg(args, '--url') && !(await up())) throw new Error(`the replica server didn't start in 15 s (${URL})`);
}
// The flow the replica plays: its bundle, with the server's live overrides (tweaks in flow.overrides.mjs).
const flow = await bundleFlow(URL);
const S = flow.states;
const browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
// Pages open at most JOBS at a time; a page's slot frees when its context closes.
let slots = JOBS; const waiting = [];
const acquire = () => slots > 0 ? (slots--, Promise.resolve()) : new Promise(r => waiting.push(r));
const release = () => { const w = waiting.shift(); if (w) w(); else slots++; };
// Rests before a click (a hover showing, as when a presenter clicks) and after it, scaled with the clock.
const REST = SPEED > 1 ? 250 : 900, AFTER = SPEED > 1 ? 180 : 400;
// demo.json checks.known: differences from the real product the demo has accepted (text each one starts with); they
// show as warnings, not failures.
// replica-kit's wording is accepted too, so a demo from it keeps its list ("replica screen is dark").
const known = msg => { const alt = msg.replace(/: replica screen reads (dark|light) /, ': replica screen is $1 '); return ((demo.cfg.checks || {}).known || []).some(k => msg.startsWith(k) || alt.startsWith(k)); };
const withSpeed = (u, sp) => { const x = new globalThis.URL(u); if (sp > 1) x.searchParams.set('speed', String(sp)); return x.href; };
// A fresh replica page at a zoom (1 = the demo's viewport), with errors and off-site requests collected.
async function open(z = 1, speed = SPEED) {
  await acquire();
  const ctx = await browser.newContext({ viewport: { width: Math.round(VP.width / z), height: Math.round(VP.height / z) }, deviceScaleFactor: VP.dpr * z });
  const close = ctx.close.bind(ctx); let closed = false;
  ctx.close = async () => { if (closed) return; closed = true; try { await close(); } finally { release(); } };
  const page = await ctx.newPage();
  page.noise = [];
  page.on('pageerror', e => page.noise.push('pageerror: ' + e.message.slice(0, 160)));
  // Not Chrome's own notice about the captured page's aria-hidden (the product says the same live).
  page.on('console', m => { if (!/^Blocked aria-hidden on an element because its descendant retained focus/.test(m.text())) page.noise.push(m.type() + ': ' + m.text().slice(0, 160)); });
  page.on('request', r => { if (!/^(http:\/\/(127\.0\.0\.1|localhost)[:/]|data:|blob:|about:)/.test(r.url()) && !(fileBase && r.url().startsWith(fileBase))) page.noise.push('offsite: ' + r.url().slice(0, 100)); });
  await page.goto(withSpeed(URL, speed));
  await page.waitForFunction(() => window.d1 && window.d1.state.active);
  return page;
}
// Splits a list into n parts (for checking a long list on several pages at once).
// The demo's files as a fresh clone has them: what git keeps (committed or not yet), or without a repository yet,
// everything .gitignore doesn't keep out.
function cloneFiles(dir) {
  const g = spawnSync('git', ['-C', dir, 'ls-files', '-z', '-co', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const isFile = f => { try { return statSync(join(dir, f)).isFile(); } catch (e) { return false; } };
  if (!g.status && spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).status === 0) return g.stdout.split('\0').filter(f => f && isFile(f));
  const ign = (existsSync(join(dir, '.gitignore')) ? readFileSync(join(dir, '.gitignore'), 'utf8').split('\n') : ['node_modules/', '.out/']).map(l => l.trim().replace(/^\/|\/$/g, '')).filter(l => l && !l.startsWith('#'));
  const out = [];
  const walk = rel => { for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) { const f = rel ? rel + '/' + e.name : e.name; if (e.name === '.git' || ign.some(p => p === f || p === e.name)) continue; if (e.isDirectory()) walk(f); else if (e.isFile()) out.push(f); } };
  walk('');
  return out;
}
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const shards = (list, n) => { const k = Math.max(1, Math.min(n, list.length)); return Array.from({ length: k }, (_, i) => list.filter((_, j) => j % k === i)); };
const go = async (page, st) => { await page.evaluate(([a, s]) => window.d1.go(a, s), [S[st].app, st]); await idle(page); await sleep(150); };
const streamTo = t => t.stream ? (flow.streams[t.stream] || {}).to : t.to;
// The page's markup in short (an app, or one of its frames), to see it's back as it was. A style attribute is
// read without its spaces: Playwright's screenshot hides the caret in the focused field's inline style and puts
// the rest back written its own way ("overflow:hidden;" comes back "overflow: hidden;"), the same style.
const bodySig = (page, app, frame) => page.evaluate(([a, f]) => { const d = window.d1.doc(a); const doc = f ? [...d.querySelectorAll('iframe')].map(x => { try { return x.contentDocument; } catch (e) { return null; } }).find(x => x && x.defaultView.frameElement.getAttribute('data-d1-frame') === f) : d; return doc.body.innerHTML.replace(/\sstyle="[^"]*anchor-name[^"]*"/g, '').replace(/\sstyle="([^"]*)"/g, (m, v) => v.trim() ? ` style="${v.replace(/\s+/g, '')}"` : '').length + ':' + doc.body.querySelectorAll('*').length + ':' + doc.body.innerText.length; }, [app, frame]);
// Where everything on the page is (an app, or one of its frames), leaving out open popups: a click's CSS that stays
// on the page after it closes (Fela's `.dg` from another page load) moves boxes without changing the markup. Where
// they are in their scrolled panes: a sticky pane's morph puts a list back at its captured scroll, which is fine (its sticky headers stay put; screen-reader-only text, 1 px, isn't counted).
const layoutSig = (page, app, frame) => page.evaluate(([a, f]) => { const d = window.d1.doc(a); const doc = f ? [...d.querySelectorAll('iframe')].map(x => { try { return x.contentDocument; } catch (e) { return null; } }).find(x => x && x.defaultView.frameElement.getAttribute('data-d1-frame') === f) : d; const all = [...doc.body.querySelectorAll('*')], scrolled = all.filter(e => e.scrollTop || e.scrollLeft).map(s => ({ s, pinned: [...s.querySelectorAll('*')].filter(e => /sticky|fixed/.test(getComputedStyle(e).position)) })); return all.filter(e => !e.closest('[data-d1-clk],[data-d1-hv]')).map(e => { const r = e.getBoundingClientRect(); if (r.width * r.height <= 1) return '-'; let x = r.x, y = r.y; for (const { s, pinned } of scrolled) if (s !== e && s.contains(e) && !pinned.some(q => q.contains(e))) { x += s.scrollLeft; y += s.scrollTop; } return Math.round(x) + ',' + Math.round(y) + ',' + Math.round(r.width) + ',' + Math.round(r.height); }); }, [app, frame]);
const hoversOf = app => { const f = join(demo.data, 'snaps', `hovers-${app}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; };
const grpApps = flow.apps.map(a => a.id).filter(a => hoversOf(a).groups);
// What changed since the last passing check: each state's fingerprint is its definition, its page and frames as
// served (tweaks applied), and the answers that end on it; an app's, its layout; hovers, the app's hover data.
const sha = t => createHash('sha256').update(t).digest('hex').slice(0, 16);
const served = async p => { try { const r = await fetch(URL + p.replace(/^\//, '')); return r.ok ? await r.text() : ''; } catch (e) { return ''; } };
// The presenter guide's inputs: its notes, the script they came from, and its pictures (names and sizes).
function notesPrint() {
  const nf = join(demo.dir, 'presenter', 'notes.json');
  if (!existsSync(nf)) return null;
  const text = readFileSync(nf, 'utf8');
  let script = ''; try { script = readFileSync(join(demo.dir, JSON.parse(text).script || 'script.md'), 'utf8'); } catch (e) {}
  const shots = join(demo.dir, 'presenter', 'shots');
  const pics = existsSync(shots) ? readdirSync(shots).sort().map(f => f + ':' + statSync(join(shots, f)).size).join() : '';
  return sha(text + '\u0000' + script + '\u0000' + pics);
}
async function fingerprints() {
  const fp = { states: {}, apps: {}, hovers: {}, beats: sha(JSON.stringify([flow.beats, flow.apps.map(a => a.key)])), focus: sha(JSON.stringify([flow.focus || [], flow.focusOptions || {}])), notes: notesPrint() };
  const snapFp = {};
  const snapOf = async snap => {
    if (snapFp[snap]) return snapFp[snap];
    const meta = await served(`/snaps/${snap}.json`);
    let frames = []; try { frames = JSON.parse(meta).frames || []; } catch (e) {}
    const parts = [await served(`/snaps/${snap}.html`), ...await Promise.all(frames.map(f => served(`/snaps/${snap}.${f.key}.html`)))];
    return (snapFp[snap] = sha(parts.join('\u0000')));
  };
  const streamFp = {};
  const streamOf = async name => {
    if (streamFp[name]) return streamFp[name];
    const ix = await served(`/streams/${name}.json`);
    let frames = []; try { frames = JSON.parse(ix).frames || []; } catch (e) {}
    const parts = [ix, ...await Promise.all(frames.map(f => served(`/streams/${name}/${f.file}`)))];
    return (streamFp[name] = sha(parts.join('\u0000')));
  };
  for (const a of flow.apps) { fp.apps[a.id] = sha(JSON.stringify([a.layout, a.on])); fp.hovers[a.id] = sha(await served(`/snaps/hovers-${a.id}.json`)); }
  await Promise.all(Object.entries(S).map(async ([id, st]) => {
    const streams = Object.entries(flow.streams || {}).filter(([, x]) => x.to === id);
    fp.states[id] = sha(JSON.stringify(st) + (await snapOf(st.snap)) + (await Promise.all(streams.map(async ([n, x]) => JSON.stringify(x) + await streamOf(n)))).join(''));
  }));
  return fp;
}
const BASE = join(demo.out, 'check-base.json');
const FP = await fingerprints();
const base = existsSync(BASE) ? JSON.parse(readFileSync(BASE, 'utf8')) : null;
const statesArg = (arg(args, '--states', '') || '').split(',').filter(Boolean);
let SCOPE = statesArg.length ? new Set(statesArg) : null;
const changedApps = new Set(), changedHovers = new Set();
let beatsChanged = true, focusChanged = true, notesChanged = true;
if (QUICK && !SCOPE) {
  SCOPE = new Set();
  for (const a of flow.apps) { if (!base || base.apps[a.id] !== FP.apps[a.id]) changedApps.add(a.id); if (!base || base.hovers[a.id] !== FP.hovers[a.id]) changedHovers.add(a.id); }
  for (const [id, st] of Object.entries(S)) if (!base || base.states[id] !== FP.states[id] || changedApps.has(st.app)) SCOPE.add(id);
  beatsChanged = !base || base.beats !== FP.beats;
  focusChanged = !base || base.focus !== FP.focus;
  notesChanged = !base || base.notes !== FP.notes || beatsChanged || focusChanged;
}
const inScope = id => !SCOPE || SCOPE.has(id);
const pathStates = [...new Set((flow.path || []).map(s => s.checkpoint).filter(Boolean))].filter(s => S[s]);
// A step group's button, by its region's id: brought on screen, rested on, clicked. Returns the group afterwards.
async function pressGroup(page, app, id, wait = true) {
  // Scrolled into view only when it's off screen: while an answer plays, each frame puts the chat back at its
  // captured scroll, so a scroll here would move the button away again before the click.
  const moved = await page.evaluate(([a, id]) => { const b = window.d1.doc(a).querySelector(`[aria-controls="${CSS.escape(id)}"]`); if (!b) return false; const r = b.getBoundingClientRect(); if (r.top >= 0 && r.bottom <= b.ownerDocument.defaultView.innerHeight) return false; b.scrollIntoView({ block: 'center' }); return true; }, [app, id]); if (moved) await sleep(150);
  const b = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.id === id);
  if (!b) return null;
  const vp = page.viewportSize();
  await page.mouse.move(b.x, b.y, { steps: 3 }); await sleep(wait ? Math.min(500, REST) : 60); await page.mouse.click(b.x, b.y); await page.mouse.move(vp.width - 1, vp.height / 2, { steps: 2 });
  if (wait) { await sleep(Math.max(220, AFTER)); await idle(page); }
  return (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.id === id);
}
// Narrows the window until a chips rule shows its "+N" (it only shows when the chips don't fit). Returns the width.
async function narrowToPlus(page, app, ri) {
  const vp0 = page.viewportSize();
  for (const w of [vp0.width, 1366, 1280, 1180, 1100, 1024, 960, 900, 800, 700, 600].filter((w, i) => i === 0 || w < vp0.width)) {
    if (w !== page.viewportSize().width) { await page.setViewportSize({ width: w, height: vp0.height }); await sleep(350); await idle(page); }
    if (await page.evaluate(([a, ri]) => !!window.d1.doc(a).querySelector(`[data-d1-plus="${ri}"]`), [app, ri])) return w;
  }
  return null;
}
const plusInfo = (page, app, ri, list) => page.evaluate(([a, ri, list]) => {
  const d = window.d1.doc(a), pl = d.querySelector(`[data-d1-plus="${ri}"]`), ul = pl ? pl.parentElement : d.querySelector(list);
  const b = pl && (pl.querySelector('button,[role=button]') || pl), r = b && b.getBoundingClientRect();
  const items = ul ? [...ul.children].filter(e => e !== pl && !e.hasAttribute('data-d1-plusmark') && !/^\+\d+$/.test((e.textContent || '').trim())) : [];
  return { text: b ? b.textContent.replace(/\s+/g, ' ').trim() : null, label: b && b.getAttribute('aria-label'), x: r && r.x + r.width / 2, y: r && r.y + r.height / 2, total: items.length, shown: items.filter(e => getComputedStyle(e).display !== 'none').length };
}, [app, ri, list]);
async function pressPlus(page, app, ri, list) {
  const i = await plusInfo(page, app, ri, list); if (!i.text) return null;
  await page.mouse.move(i.x, i.y, { steps: 3 }); await sleep(Math.min(500, REST)); await page.mouse.click(i.x, i.y); await page.mouse.move(2, page.viewportSize().height / 2, { steps: 2 }); await sleep(AFTER); await idle(page);
  return plusInfo(page, app, ri, list);
}

const tasks = [];
let check = null;
try {
  tasks.push({ id: 'secrets', deps: [], run: async () => {
    // ---- secrets: nothing in the demo folder that looks like a token, key, signed URL, or a script in a capture.
    if (want('secrets')) { const f = scan([demo.dir]); add('secrets', 'Secret scan', f.length ? 'fail' : 'pass', f.length ? f.slice(0, 30).map(x => `${x.file}:${x.line} ${x.rule}`).join('\n') : 'clean'); }
  } });

  tasks.push({ id: 'redact', deps: [], run: async () => {
    // ---- redact: nothing the presenter marked as sensitive (redact.json) in any form, and no marker such as
    // "[REDACTED]" (a hover shows an href in the status bar), in anything the build wrote.
    if (!want('redact')) return;
    const list = redactOriginals(readRedact(demo.dir));
    const leaks = findLeaks([demo.data, join(demo.dir, 'manifest.json')], list);
    add('redact', 'Redacted for good', leaks.length ? 'fail' : 'pass', leaks.length ? leaks.slice(0, 30).map(l => `${l.file}:${l.offset} ${l.mark} (${l.form})`).join('\n') + (leaks.length > 30 ? `\n… and ${leaks.length - 30} more` : '') : `${list.length} mark(s): none of them in the build, in any form; no redaction marker`);
  } });

  tasks.push({ id: 'presenter', deps: [], run: async () => {
    // ---- presenter: every built page, frame and part through the presenter swap; no recorded name, email, avatar
    // initials or photo left (checks/presenter-check.mjs). Quick: only when someone else presents now.
    if (!want('presenter') || (QUICK && !(readPresenter(demo.dir).now || {}).name)) return;
    const r = presenterCheck(demo.dir);
    if (r.status !== 'skip' || !QUICK) add('presenter', "Who's presenting: nothing of the recorded presenter left", r.status, r.detail);
  } });

  tasks.push({ id: 'two-run', deps: [], run: async () => {
    // ---- two-run: the recorded path twice, identical, each step on the recorded state, no errors or network.
    if (!QUICK && (want('two-run') || want('light') || want('contact-sheet'))) {
      rmSync(join(demo.out, 'check', 'report.json'), { force: true });
      const r = await node('checks/check.mjs', ['--demo', demo.dir, '--runs', '2', '--url', URL, '--speed', String(SPEED)]);
      try { check = JSON.parse(readFileSync(join(demo.out, 'check', 'report.json'), 'utf8')); } catch (e) {}
      if (want('two-run')) {
        if (!check) add('two-run', 'Two runs, identical', 'fail', r.out.slice(-1500));
        else {
          const bad = [...check.runs.flatMap(x => [...x.errors, ...x.noise, ...x.mismatches].map(e => `run ${x.run}: ${e}`)), ...check.differ.map(d => 'differs: ' + d)];
          add('two-run', 'Two runs, identical', check.pass ? 'pass' : 'fail', check.pass ? `${check.steps} screens, same DOM ${check.sameDom}, ${check.runs.map(x => x.secs + ' s').join(' / ')}` : bad.join('\n') || r.out.slice(-800));
        }
      }
    }
  } });

  tasks.push({ id: 'cold-start', deps: ['two-run'], run: async () => {
    // ---- cold-start: three fresh copies of the demo as a clone gets it (the files git keeps), each with a server of
    // its own and a browser that has never seen it: each one's first run is identical to the warm runs (same DOM,
    // pixels within 0.01%), with no errors or failed requests. Catches what only a first start does: fonts not in
    // memory yet, styles that depended on the pointer's timing, a file that's only on this machine.
    if (QUICK || !want('cold-start')) return;
    if (!check || !check.shots || !check.shots[0]) return add('cold-start', 'Cold start, three fresh clones', 'fail', 'no two-run result to compare with');
    const N = +arg(args, '--cold', 3), files = cloneFiles(demo.dir);
    const root = mkdtempSync(join(scratchDir(), 'replica-cold-'));
    const bad = [], secs = [];
    try {
      const reps = await Promise.all(Array.from({ length: N }, async (_, i) => {
        const dir = join(root, `clone${i + 1}`), out = join(demo.out, 'cold', `clone${i + 1}`);
        for (const f of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); copyFileSync(join(demo.dir, f), join(dir, f), constants.COPYFILE_FICLONE); }
        const port = await freePort();
        const srv = spawn(process.execPath, [__at('player/serve.mjs'), '--demo', dir, '--port', String(port)], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1' } });
        try {
          for (let k = 0; k < 150; k++) { try { if ((await fetch(`http://127.0.0.1:${port}/__replica/status`)).ok) break; } catch (e) {} await sleep(100); }
          rmSync(out, { recursive: true, force: true });
          const r = await node('checks/check.mjs', ['--demo', dir, '--runs', '1', '--url', `http://127.0.0.1:${port}/`, '--speed', String(SPEED), '--out', out]);
          try { return JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')); } catch (e) { bad.push(`clone ${i + 1}: ${r.out.slice(-400)}`); return null; }
        } finally { srv.kill(); }
      }));
      const cp = await browser.newPage();
      for (const [i, rep] of reps.entries()) {
        if (!rep) continue;
        const run = rep.runs[0], shots = rep.shots[0], ref = check.shots[0];
        secs.push(run.secs);
        for (const e of [...run.errors, ...run.noise, ...run.mismatches]) bad.push(`clone ${i + 1}: ${e}`);
        for (const [nm, a] of Object.entries(ref)) {
          const b = shots[nm];
          if (!b) { bad.push(`clone ${i + 1}: ${nm}: not reached`); continue; }
          if (a.dom !== b.dom) { bad.push(`clone ${i + 1}: ${nm}: the DOM differs from a warm run`); continue; }
          if (a.sha === b.sha) continue;
          const [d] = await comparePngs(cp, [[readFileSync(join(demo.out, 'check', 'run1', a.file)).toString('base64'), readFileSync(join(demo.out, 'cold', `clone${i + 1}`, 'run1', b.file)).toString('base64')]]);
          if (d.pct >= 0.01) bad.push(`clone ${i + 1}: ${nm}: ${d.pct}% of pixels differ from a warm run`);
        }
      }
      await cp.close();
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    add('cold-start', 'Cold start, three fresh clones', bad.length ? 'fail' : 'pass', bad.length ? [...new Set(bad)].slice(0, 30).join('\n') : `${N} clones (${files.length} files each), first runs identical to the warm runs, ${secs.map(x => x + ' s').join(' / ')}`);
  } });

  tasks.push({ id: 'light', deps: ['two-run'], run: async () => {
    // ---- light (theme): the replica keeps the theme each screen was recorded in, light or dark. demo.json "theme"
    // (light|dark) names the one the demo should be in; a capture in the other is listed.
    if (want('light') && !QUICK) {
      const off = [], themes = new Set();
      for (const f of readdirSync(join(demo.data, 'snaps')).filter(f => f.endsWith('.json') && !f.startsWith('hovers-'))) {
        const m = JSON.parse(readFileSync(join(demo.data, 'snaps', f), 'utf8'));
        const t = m.theme || 'light'; // before 0.3.2 only light pages recorded
        themes.add(t);
        if (demo.cfg.theme && t !== demo.cfg.theme) off.push(`${m.id}: captured ${t}, the demo's theme is ${demo.cfg.theme}`);
      }
      const want1 = demo.cfg.theme || (themes.size === 1 ? [...themes][0] : null);
      if (want1 && check && check.shots && check.shots[0]) {
        const page = await browser.newPage();
        const run1 = join(demo.out, 'check', 'run1');
        const shots = Object.entries(check.shots[0]);
        const lum = await luminance(page, shots.map(([, s]) => readFileSync(join(run1, s.file)).toString('base64')));
        shots.forEach(([n], i) => { if (want1 === 'light' ? lum[i] < 0.55 : lum[i] > 0.45) off.push(`${n}: replica screen reads ${want1 === 'light' ? 'dark' : 'light'} (luminance ${lum[i]}), recorded ${want1}`); });
        await page.close();
      }
      // A screen the demo accepts in the other theme (demo.json checks.known: a dark title slide) is a warning.
      const offKnown = off.filter(known), offBad = off.filter(m => !known(m));
      add('light', 'Theme', offBad.length ? 'fail' : offKnown.length ? 'warn' : 'pass', offBad.length ? offBad.join('\n') : offKnown.length ? offKnown.map(m => m + ' (known: demo.json checks.known)').join('\n') : `every screen as recorded (${[...themes].join(' and ') || 'light'})`);
    }
  } });

  tasks.push({ id: 'overlap', deps: [], run: async () => {
    // ---- overlap: no text drawn over other text, on any screen, at the recorded width and at narrower windows (a
    // presenter's stage window: 62.5% and half of it), scrolled through its main list. A row placed where the recording
    // measured it, under one whose text got longer or wraps more, shows up here.
    if (!want('overlap')) return;
    const list = Object.keys(S).filter(inScope);
    if (!list.length) return add('overlap', 'No text over text', 'skip', 'no screen changed');
    const sizes = SIZES;
    const bad = new Map();
    await Promise.all(shards(list, JOBS).map(async part => {
      const page = await open();
      try {
        for (const [w, h] of sizes) {
          await page.setViewportSize({ width: w, height: h });
          for (const id of part) {
            await go(page, id); await page.evaluate(a => window.d1.activate(a), S[id].app); await sleep(250);
            // The app's main scrolling list, read from the top to the end, a screen at a time (at most 8).
            const n = await page.evaluate(a => { const d = document.querySelector(`iframe[data-app="${a}"]`).contentDocument; const sc = [...d.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).sort((x, y) => y.clientHeight * y.clientWidth - x.clientHeight * x.clientWidth)[0]; if (!sc) return 1; sc.setAttribute('data-d1-overlap-scroll', ''); return Math.min(8, Math.ceil((sc.scrollHeight - sc.clientHeight) / (sc.clientHeight * 0.8)) + 1); }, S[id].app);
            for (let k = 0; k < n; k++) {
              if (n > 1) { await page.evaluate(([a, k, n]) => { const sc = document.querySelector(`iframe[data-app="${a}"]`).contentDocument.querySelector('[data-d1-overlap-scroll]'); if (sc) sc.scrollTop = (sc.scrollHeight - sc.clientHeight) * k / (n - 1); }, [S[id].app, k, n]); await sleep(120); }
              for (const o of await page.evaluate(textOverlaps, S[id].app)) {
                const msg = `${id} at ${w} px: "${o.a}" over "${o.b}" (${o.x}, ${o.y})`, key = `${id}|${o.a}|${o.b}`;
                if (!bad.has(key)) bad.set(key, msg);
              }
            }
          }
        }
      } finally { await page.context().close(); }
    }));
    const all = [...bad.values()], hard = all.filter(m => !known(m));
    add('overlap', 'No text over text', hard.length ? 'fail' : all.length ? 'warn' : 'pass', hard.length ? hard.join('\n') : all.length ? all.map(m => m + ' (known: demo.json checks.known)').join('\n') : `${list.length} screens at ${sizes.map(([w]) => w).join(' and ')} px, scrolled through`);
  } });

  tasks.push({ id: 'renames', deps: [], run: async () => {
    // ---- renames: a name a rename produced (flow.edits replace) is on one item of any list or table on a screen, not
    // two (renamed onto an older, real item of the same name: drop that one's rows with { dropRow }).
    if (!want('renames')) return;
    const names = renamedNames(flow.edits);
    if (!names.length) return add('renames', 'Renamed names once per list', 'skip', 'no renames (flow.edits replace)');
    const list = Object.keys(S).filter(inScope);
    if (!list.length) return add('renames', 'Renamed names once per list', 'skip', 'no screen changed');
    const bad = [];
    const page = await open();
    try {
      for (const id of list) {
        await go(page, id);
        const lists = await page.evaluate(([a, fn]) => (0, eval)('(' + fn + ')')(window.d1.doc(a)), [S[id].app, listsOn.toString()]);
        for (const m of listDupes(lists, names)) bad.push(`${id}: ${m}`);
      }
    } finally { await page.context().close(); }
    add('renames', 'Renamed names once per list', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : `${list.length} screens: ${names.join(', ')} once per list`);
  } });

  tasks.push({ id: 'stale', deps: [], run: async () => {
    // ---- stale: no screen shows the product not done or failed: an error banner ("Network Error", "couldn't be
    // loaded", "Something went wrong") or a spinner or progress bar still turning (a fail), or an empty state ("No
    // results") where the screen should have data (a warning: a person says which). One the demo means is accepted in
    // demo.json checks.known.
    if (!want('stale')) return;
    const list = Object.keys(S).filter(inScope);
    if (!list.length) return add('stale', 'No error banners, spinners or empty screens', 'skip', 'no screen changed');
    const bad = [], warn = [];
    const page = await open();
    try {
      for (const id of list) {
        await go(page, id);
        const found = await page.evaluate(([a, fn]) => { const f = (0, eval)('(' + fn + ')'); const out = []; const docs = [window.d1.doc(a)]; for (let i = 0; i < docs.length; i++) for (const fr of docs[i].querySelectorAll('iframe')) { try { if (fr.contentDocument) docs.push(fr.contentDocument); } catch (e) {} } for (const d of docs) { const r = f(d); if (r) out.push(r); } return out; }, [S[id].app, staleOn.toString()]);
        for (const r of found) {
          const msgs = [r.error && `${id}: an error banner ("${r.error}")`, r.spinner && `${id}: a spinner still turning (${r.spinner})`].filter(Boolean);
          for (const m of msgs) (known(m) ? warn : bad).push(m + (known(m) ? ' (known: demo.json checks.known)' : ''));
          if (r.empty) warn.push(`${id}: an empty state ("${r.empty}"): check the real screen had nothing here`);
        }
      }
    } finally { await page.context().close(); }
    add('stale', 'No error banners, spinners or empty screens', bad.length ? 'fail' : warn.length ? 'warn' : 'pass', [...bad, ...warn].join('\n') || `${list.length} screens`);
  } });

  tasks.push({ id: 'render', deps: [], run: async () => {
    // ---- render: every screen (in --quick, each one that changed) loads with no error, console message or request
    // off the machine, and reads in the theme it was recorded in. Pictures: .out/render/<state>.png, to look at.
    if (!want('render')) return;
    const list = Object.keys(S).filter(inScope);
    if (!list.length) return add('render', 'Every screen renders', 'skip', 'no screen changed');
    const dir = join(demo.out, 'render'); if (!QUICK) rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    const bad = [], shots = [];
    await Promise.all(shards(list, JOBS).map(async part => {
      const page = await open();
      try {
        for (const id of part) {
          const n0 = page.noise.length;
          await go(page, id); await page.evaluate(a => window.d1.activate(a), S[id].app); await page.mouse.move(VP.width - 1, 2); await sleep(60);
          const errs = [...(await page.evaluate(() => window.d1.errors.splice(0))), ...page.noise.slice(n0)];
          if (errs.length) bad.push(`${id}: ${errs.slice(0, 3).join(' | ')}`);
          const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
          writeFileSync(join(dir, id + '.png'), png); shots.push([id, png.toString('base64')]);
        }
      } finally { await page.context().close(); }
    }));
    const cp = await browser.newPage();
    const lum = await luminance(cp, shots.map(x => x[1])); await cp.close();
    // Each screen reads as it was recorded: light, or dark when it was captured dark.
    const themeOf = id => { try { return JSON.parse(readFileSync(join(demo.data, 'snaps', (S[id].snap || id) + '.json'), 'utf8')).theme || 'light'; } catch (e) { return 'light'; } };
    shots.forEach(([id], i) => { const t = themeOf(id); if (t === 'light' ? lum[i] < 0.55 : lum[i] > 0.45) bad.push(`${id}: reads ${t === 'light' ? 'dark' : 'light'} (luminance ${lum[i]}), recorded ${t}`); });
    const badKnown = bad.filter(known), badReal = bad.filter(m => !known(m));
    add('render', 'Every screen renders', badReal.length ? 'fail' : badKnown.length ? 'warn' : 'pass', badReal.length ? badReal.join('\n') : `${list.length} screens${QUICK ? ' (changed)' : ''}, no errors, each in its recorded theme (render/*.png)${badKnown.length ? '; known: ' + badKnown.join('; ') : ''}`);
  } });

  tasks.push({ id: 'transitions', deps: [], run: async () => {
    // ---- transitions: every click, Enter, typing and Escape a state has, from that state, lands where the
    // recording did. Panes closing and opening, the composer and send arrow, menus: all of them are transitions.
    if (want('transitions')) {
      const bad = [], errs = []; let n = 0;
      await Promise.all(shards(Object.entries(S).filter(([id]) => inScope(id)), JOBS).map(async part => {
      const page = await open();
      for (const [id, st] of part) {
        const ts = [...(st.on || []), ...((flow.apps.find(a => a.id === st.app) || {}).on || []).filter(t => !t.when || t.when.includes(id))];
        for (const t of ts) {
          if (t.hover || t.query) continue;
          await go(page, id);
          const app = st.app;
          let expect = streamTo(t), what = '';
          try {
            if (t.click) {
              what = 'click ' + JSON.stringify(t.click);
              if (!(await clickOn(page, t.click, app))) {
                // A section's second control (Show less) shows only once its first (Show more) has been clicked.
                const first = t.scope && ts.find(o => o !== t && o.click && o.scope);
                const ok = first && await clickOn(page, first.click, app) && (await sleep(300), await clickOn(page, t.click, app));
                // A paired Close or reversed toggle (compile/controls.mjs) is there only when the page has that control.
                if (!ok) { if (!t.paired) bad.push(`${id}: ${what}: not on screen`); continue; }
              }
              if (t.scope) expect = null;
            } else if (t.enter) {
              what = 'Enter in ' + JSON.stringify(t.enter);
              if (!(await focusIn(page, t.enter, app))) { bad.push(`${id}: ${what}: field not on screen`); continue; }
              await page.keyboard.press('End'); await page.keyboard.press('Enter');
            } else if (t.type && t.to) {
              what = 'typing in ' + JSON.stringify(t.type);
              if (!(await focusIn(page, t.type, app))) { bad.push(`${id}: ${what}: field not on screen`); continue; }
              await page.keyboard.type('x', { delay: 20 });
            } else if (t.type && t.empty) {
              what = 'emptying ' + JSON.stringify(t.type); expect = t.empty;
              if (!(await focusIn(page, t.type, app))) { bad.push(`${id}: ${what}: field not on screen`); continue; }
              await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace');
            } else continue;
            await sleep(200); await idle(page); await sleep(150);
            n++;
            if (expect) { const now = await stateOf(page, app); if (now !== expect) bad.push(`${id}: ${what} → ${now}, recorded ${expect}`); }
            if (t.app) { const a = (await page.evaluate(() => window.d1.state)).active; if (a !== t.app) bad.push(`${id}: ${what} should switch to ${t.app}`); }
          } catch (e) { bad.push(`${id}: ${what}: ${String(e.message || e).slice(0, 120)}`); }
        }
        if (st.esc) {
          await go(page, id); await page.keyboard.press('Escape'); await sleep(200); await idle(page); n++;
          const now = await stateOf(page, st.app); if (now !== st.esc) bad.push(`${id}: Escape → ${now}, recorded ${st.esc}`);
        }
      }
      errs.push(...(await page.evaluate(() => window.d1.errors)), ...page.noise);
      await page.context().close();
      }));
      add('transitions', 'Every recorded control works (panes, menus, composer, send)', bad.length || errs.length ? 'fail' : n ? 'pass' : 'skip', bad.length || errs.length ? [...bad, ...errs].join('\n') : n ? `${n} transitions` : 'none on the changed screens');
    }
  } });

  tasks.push({ id: 'click-shift', deps: [], run: async () => {
    // ---- click-shift: on each click of the path, the control clicked stays where it is from the press until the next
    // screen (a link that jumped left in its cell on the click: a scroll the capture's automated click made). One the
    // real product moves too is accepted in demo.json checks.known.
    if (!want('click-shift')) return;
    const steps = []; let from = null;
    for (const s of flow.path || []) { if (s.click && from && S[from] && inScope(from)) steps.push({ from, click: s.click, app: S[from].app }); if (s.checkpoint) from = s.checkpoint; }
    if (!steps.length) return add('click-shift', 'Clicked controls stay put', 'skip', 'no path clicks on the changed screens');
    const bad = [], warn = []; let n = 0;
    const page = await open();
    try {
      for (const st of steps) {
        await go(page, st.from);
        // Brought into view only when it's off screen: scrolling it into view scrolls its cell too (a link wider than
        // its cell), which is the kind of move this looks for.
        const vp = page.viewportSize();
        let r = await locate(page, st.click, st.app);
        if (r && r.w && (r.y < 0 || r.y > vp.height || r.x < 0 || r.x > vp.width)) { await page.evaluate(([m, a]) => window.d1.reveal(m, a), [st.click, st.app]); await sleep(150); r = await locate(page, st.click, st.app); }
        if (!r || !r.w) continue;
        await page.evaluate(a => {
          const d = window.d1.doc(a), w = d.defaultView; window.__d1shift = null;
          d.addEventListener('mousedown', ev => {
            const el = ev.target.closest('a,button,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=row]') || ev.target, at = window.d1.state.states[a];
            // Within what holds it (its cell, row or item, else a box that clips it): the page around it may move as
            // the next screen comes in (the real product's frames); the control moving inside its own cell is the jump.
            const up = test => { for (let p = el.parentElement, i = 0; p && p !== d.body && i < 8; p = p.parentElement, i++) if (test(p)) return p; return null; };
            const box = up(p => /^(td|th|li)$/.test(p.localName) || /^(gridcell|cell|listitem|option|columnheader|rowheader)$/.test(p.getAttribute('role') || ''))
              || up(p => { const cs = w.getComputedStyle(p); return cs.overflowX !== 'visible' || cs.overflowY !== 'visible'; }) || el.parentElement;
            const rel = () => { const b = el.getBoundingClientRect(), c = box ? box.getBoundingClientRect() : { x: 0, y: 0 }; return { x: b.x - c.x, y: b.y - c.y }; };
            const b0 = rel(), s = window.__d1shift = { max: 0, dx: 0, dy: 0 };
            const tick = () => { if (!el.isConnected || (box && !box.isConnected) || window.d1.state.states[a] !== at) return; const b = rel(), dx = b.x - b0.x, dy = b.y - b0.y; if (Math.hypot(dx, dy) > s.max) Object.assign(s, { max: Math.hypot(dx, dy), dx: Math.round(dx), dy: Math.round(dy) }); w.requestAnimationFrame(tick); };
            w.requestAnimationFrame(tick);
          }, { capture: true, once: true });
        }, st.app);
        await page.mouse.move(r.x, r.y, { steps: 3 }); await sleep(REST); await page.mouse.click(r.x, r.y);
        await sleep(200); await idle(page);
        const sh = await page.evaluate(() => window.__d1shift);
        n++;
        if (sh && sh.max > 2) { const msg = `${st.from}: clicking ${JSON.stringify(st.click).slice(0, 80)}: it moved ${sh.dx}, ${sh.dy} px in its cell before the next screen`; (known(msg) ? warn : bad).push(msg + (known(msg) ? ' (known: demo.json checks.known)' : '')); }
      }
    } finally { await page.context().close(); }
    add('click-shift', 'Clicked controls stay put', bad.length ? 'fail' : warn.length ? 'warn' : n ? 'pass' : 'skip', [...bad, ...warn].join('\n') || (n ? `${n} path clicks` : 'no path click on screen'));
  } });

  tasks.push({ id: 'composer', deps: [], run: async () => {
    // ---- composer: the cursor is where the real app puts it, ⌥P types the scripted text, the send arrow does
    // nothing with an empty box.
    if (want('composer')) {
      const page = await open();
      const bad = []; let n = 0;
      for (const [id, st] of Object.entries(S).filter(([id]) => inScope(id))) {
        if (st.focus) {
          await go(page, id); await page.evaluate(a => window.d1.activate(a), st.app); await sleep(100); n++;
          if (!(await page.evaluate(([m, a]) => window.d1.focused(m, a), [st.focus, st.app]))) bad.push(`${id}: the cursor isn't in ${JSON.stringify(st.focus)} (the real page put it there)`);
        }
        if (st.fill && st.fill.length && (st.on || []).some(t => t.type && t.to)) {
          const want = st.fill[0].value.replace(/\s+/g, ' ').trim();
          for (const [w, h] of SIZES) {
            await page.setViewportSize({ width: w, height: h });
            await go(page, id); await page.evaluate(a => window.d1.activate(a), st.app);
            await focusIn(page, st.fill[0], st.app);
            await page.keyboard.press(MOD + 'KeyP'); await sleep(200);
            await page.waitForFunction(() => !window.d1.filling, null, { timeout: 120000 }); await idle(page); n++;
            const typedTo = (st.on.find(t => t.type && t.to) || {}).to;
            const now = await stateOf(page, st.app);
            if (now !== typedTo) bad.push(`${id} at ${w} px: ⌥P typed, but the replica is on ${now}, not ${typedTo}`);
            const got = await page.evaluate(([m, a]) => window.d1.text(m, a), [st.fill[0], st.app]);
            if (got !== want) bad.push(`${id} at ${w} px: ⌥P left ${JSON.stringify(got)} in the box, not the script's ${JSON.stringify(want)}`);
          }
          await page.setViewportSize({ width: VP.width, height: VP.height });
          // Typing is idempotent: ⌥P again on the typed screen, and coming back to it, leave exactly the script.
          const typedTo = (st.on.find(t => t.type && t.to) || {}).to, tst = S[typedTo];
          if (tst) {
            await page.keyboard.press(MOD + 'KeyP'); await sleep(200);
            await page.waitForFunction(() => !window.d1.filling, null, { timeout: 120000 }); await idle(page); n++;
            let got = await page.evaluate(([m, a]) => window.d1.text(m, a), [st.fill[0], st.app]);
            if (got !== want) bad.push(`${id}: ⌥P a second time left ${JSON.stringify(got)}, not the script's text`);
            await go(page, id); await go(page, typedTo); n++;
            const box = (tst.fill && tst.fill[0]) || st.fill[0];
            got = await page.evaluate(([m, a]) => window.d1.text(m, a), [box, tst.app]);
            if (got !== want) bad.push(`${typedTo}: coming back left ${JSON.stringify(got)} in the box, not the script's text`);
            // Sending with real input: the Send button clicked with the mouse, and Enter pressed in the box, each
            // reach the recorded next screen (a dead Send can't pass on the step runner alone).
            for (const t of tst.on || []) {
              const to = streamTo(t); if (!to || !(t.enter || (t.click && !t.type))) continue;
              await go(page, typedTo); await page.evaluate(a => window.d1.activate(a), tst.app); n++;
              const how = t.enter ? 'Enter' : 'clicking ' + JSON.stringify(t.click.sel || t.click.text);
              if (t.enter) { await focusIn(page, t.enter, tst.app); await page.keyboard.press('Enter'); }
              else if (!(await clickOn(page, t.click, tst.app))) { bad.push(`${typedTo}: ${how}: not on screen`); continue; }
              const ok = await page.waitForFunction(([a, s]) => window.d1.state.states[a] === s, [tst.app, to], { timeout: 120000, polling: 250 }).then(() => true, () => false);
              if (!ok) bad.push(`${typedTo}: ${how} left the replica on ${await stateOf(page, tst.app)}, not ${to}`);
            }
          }
        }
        for (const t of st.on || []) {
          if (!(t.click && t.typedFrom) || !st.typedOf && !Object.values(S).some(x => (x.on || []).some(y => y.type && y.to === id))) continue;
          const base = (st.on.find(y => y.type && y.empty) || {}).empty;
          if (!base) continue;
          await go(page, base); n++;
          if (await clickOn(page, t.click, st.app)) { await sleep(300); await idle(page); const now = await stateOf(page, st.app); if (now !== base) bad.push(`${base}: the send arrow sent an empty box (→ ${now})`); }
        }
      }
      add('composer', 'Composer: cursor, ⌥P, send', bad.length ? 'fail' : n ? 'pass' : 'skip', bad.length ? bad.join('\n') : n ? `${n} checks` : QUICK ? 'none on the changed screens' : 'no fields in this flow');
      await page.context().close();
    }
  } });

  // A checkpoint recording's readiness: walked as she presents it (checks/readiness.mjs), in the installed Chrome at her
  // window size and the stage's. Any other demo: with --only ready.
  const checkpointTake = (() => { try { return JSON.parse(readFileSync(join(demo.dir, 'recording.json'), 'utf8')).opts.mode === 'checkpoints'; } catch (e) { return false; } })();
  if (!QUICK && (checkpointTake || only.has('ready'))) tasks.push({ id: 'ready', deps: [], run: async () => {
    if (!want('ready')) return;
    const r = await node('checks/readiness.mjs', ['--demo', demo.dir, '--url', URL]);
    let w = null; try { w = JSON.parse(readFileSync(join(demo.out, 'ready', 'ready.json'), 'utf8')); } catch (e) {}
    const say = w ? Object.entries(w.parts).map(([k, v]) => `${k}: ${v.problems.length ? v.problems.slice(0, 6).join('; ') : 'ok'}`).join('\n') : r.out.split('\n').slice(-8).join('\n');
    add('ready', 'Ready as she presents it: ⌥N alone, the path by mouse and keys, each arrival, the stage sizes, offline', r.code === 0 ? 'pass' : 'fail', say);
  } });
  tasks.push({ id: 'keys', deps: [], run: async () => {
    // ---- keys: ⌥0 and ⌥1 … ⌥9 land on their beats; each app's ⌥ key switches to it.
    if (want('keys') && (!QUICK || beatsChanged)) {
      const page = await open();
      const bad = [];
      for (let i = 0; i < Math.min(10, (flow.beats || []).length); i++) {
        await page.keyboard.press(MOD + 'Digit' + i); await sleep(200); await idle(page);
        const st = await page.evaluate(() => window.d1.state);
        const b = flow.beats[i];
        if (st.active !== b.active) bad.push(`⌥${i}: active ${st.active}, beat says ${b.active}`);
        for (const [a, s] of Object.entries(b.states)) if (st.states[a] !== s) bad.push(`⌥${i}: ${a} on ${st.states[a]}, beat says ${s}`);
      }
      for (const a of flow.apps.filter(x => x.key)) {
        await page.keyboard.press(MOD + 'Key' + a.key.toUpperCase()); await sleep(150);
        if ((await page.evaluate(() => window.d1.state)).active !== a.id) bad.push(`⌥${a.key} doesn't switch to ${a.id}`);
      }
      if (flow.apps.length > 1) {
        const order = flow.apps.map(a => a.id);
        const before = (await page.evaluate(() => window.d1.state)).active;
        const index = order.indexOf(before);
        await page.keyboard.press(MOD + 'ArrowRight'); await sleep(150);
        if ((await page.evaluate(() => window.d1.state)).active !== order[(index + 1) % order.length]) bad.push('modifier+right did not switch apps');
        await page.keyboard.press(MOD + 'ArrowLeft'); await sleep(150);
        if ((await page.evaluate(() => window.d1.state)).active !== before) bad.push('modifier+left did not switch apps');
        const reset = flow.beats[0], target = order.find(id => id !== reset.active);
        const scene = reset.states[reset.active];
        if (fileBase) {
          await page.addInitScript(({ scene, target }) => {
            Object.defineProperty(globalThis, '__scenecastFiles', { configurable: true, set(files) {
              const bundle = JSON.parse(files['manifest.json'].text);
              bundle.playback ||= {}; bundle.playback.scenes ||= {};
              bundle.playback.scenes[scene] ||= {}; bundle.playback.scenes[scene].options ||= {};
              bundle.playback.scenes[scene].options.next = { app: target };
              while (bundle.beats.length < 10) bundle.beats.push(bundle.beats[0]);
              files['manifest.json'].text = JSON.stringify(bundle);
              Object.defineProperty(globalThis, '__scenecastFiles', { value: files, writable: true, configurable: true });
            } });
          }, { scene, target });
        } else {
          await page.route('**/manifest.json', async route => {
            const response = await route.fetch(), bundle = await response.json();
            bundle.playback ||= {}; bundle.playback.scenes ||= {};
            bundle.playback.scenes[scene] ||= {}; bundle.playback.scenes[scene].options ||= {};
            bundle.playback.scenes[scene].options.next = { app: target };
            while (bundle.beats.length < 10) bundle.beats.push(bundle.beats[0]);
            await route.fulfill({ response, json: bundle });
          });
        }
        await page.reload(); await page.waitForFunction(() => window.d1 && window.d1.state.active);
        await page.keyboard.press(MOD + 'KeyN'); await sleep(150);
        if ((await page.evaluate(() => window.d1.state)).active !== target) bad.push('modifier+N did not run the next step');
        for (let i = flow.beats.length; i < 10; i++) {
          await page.keyboard.press(MOD + 'Digit' + i); await sleep(150); await idle(page);
          if ((await page.evaluate(() => window.d1.state)).active !== reset.active) bad.push(`modifier+${i} did not reach its beat`);
        }
      }
      add('keys', 'Presenter keys (⌥0–9, app keys)', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : `${Math.min(10, flow.beats.length)} beats, ${flow.apps.filter(x => x.key).length} app keys`);
      await page.context().close();
    }
  } });

  tasks.push({ id: 'walk', deps: [], run: async () => {
    // ---- walk: the replica used as a presenter uses it, real mouse and keyboard only (walk.mjs): the path from a
    // cold start, every control on its screens, the ways out of what she opens, and the composer from every way in.
    // In --quick, controls and exits on the changed screens only (the path and the composer every time).
    if (!want('walk')) return;
    const a = ['--demo', demo.dir, '--url', URL, '--speed', String(SPEED), '--jobs', String(JOBS)];
    if (QUICK) a.push(...(SCOPE.size ? ['--states', [...SCOPE].join(',')] : ['--parts', 'walk,composer']));
    rmSync(join(demo.out, 'walk', 'report.json'), { force: true });
    const r = await node('checks/walk.mjs', [...a, ...MX]);
    let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'walk', 'report.json'), 'utf8')); } catch (e) {}
    if (!rep) return add('walk', 'Presenter walk (real mouse and keyboard)', 'fail', r.out.slice(-1500));
    add('walk', 'Presenter walk (real mouse and keyboard)', rep.pass ? 'pass' : 'fail', `${rep.summary} (walk/report.md)` + (rep.pass ? '' : '\n' + rep.failures.slice(0, 60).map(f => f.line).join('\n') + (rep.failures.length > 60 ? `\n… ${rep.failures.length - 60} more in walk/report.md` : '')));
  } });

  tasks.push({ id: 'focus', deps: [], run: async () => {
    // ---- focus: every focus point (focus.mjs) reached with ⌥F on its screen: zoomed and marked with the margin on every
    // side (or, where the page puts it against the screen's edge, at least on screen), never past the zoom factor, the
    // same on a second run; Esc zooms out. Then ⌥ beat keys start the beat's points, ↑/↓ nudge the zoom, ⌥0 clears it.
    if (!want('focus')) return;
    const all = flow.focus || [];
    if (!all.length) { if (!QUICK) add('focus', 'Focus points (⌥F)', 'skip', 'no focus points (focus.mjs)'); return; }
    const pts = all.filter(p => !QUICK || focusChanged || beatsChanged || p.states.some(inScope));
    if (!pts.length) return;
    const top = (flow.focusOptions || {}).zoom || 2, MARG = 0.08, bad = [], edge = [];
    const quiet = page => page.waitForFunction(() => !window.d1.focus.state().run, null, { timeout: 20000 });
    const state = page => page.evaluate(() => window.d1.focus.state());
    // As on stage: the page has settled (its target hasn't moved for a moment) before ⌥F.
    // A target that isn't there yet (a page still drawing it under the checklist's load, like a trace's snapshot) hasn't settled.
    const settle = (page, id) => page.waitForFunction(id => { const l = window.d1.focus.locate(id), b = String(l), w = window.__fs || (window.__fs = {}), t = performance.now(); if (w.id !== id || w.b !== b) { Object.assign(w, { id, b, t }); return false; } return l != null && t - w.t > 300; }, id, { timeout: 15000, polling: 50 }).catch(() => {});
    const land = async (page, p) => {
      await page.evaluate(([a, s]) => window.d1.go(a, s), [p.app, p.states[0]]); await idle(page);
      const vp = page.viewportSize(); await page.mouse.move(vp.width - 1, vp.height - 1);
      await settle(page, p.id);
      await page.evaluate(id => window.d1.focus.at(id), p.id);
      await page.keyboard.press(MOD + 'KeyF'); await sleep(50); await quiet(page);
      const st = await state(page);
      if (st.id !== p.id || st.z !== 2 || !st.draw || !st.marks.length) { bad.push(`${p.id}: not shown on ${p.states[0]} (${p.find ? JSON.stringify(p.find) : 'union'} not found?)`); return null; }
      const L = st.last, on = L.on, m = Math.min(on[0] / L.W, on[1] / L.H, (L.W - on[2]) / L.W, (L.H - on[3]) / L.H);
      if (L.Z < 1 || L.Z > top + 1e-6 || Math.abs(st.s - L.Z) > 1e-6) bad.push(`${p.id}: zoom ${L.Z} (view ${st.s})`);
      if (L.edge) { if (m < -0.001) bad.push(`${p.id}: the mark is off screen`); else edge.push(p.id); }
      else if (m < MARG - 0.001) bad.push(`${p.id}: ${Math.round(m * 1000) / 10}% margin at ${L.Z}×`);
      await page.keyboard.press('Escape'); await quiet(page);
      const out = await state(page);
      if (out.z !== 0 || out.s !== 1 || out.marks.length) bad.push(`${p.id}: Esc left it zoomed`);
      const later = all[all.indexOf(p) + 2];
      if (later) {
        await page.evaluate(id => window.d1.focus.at(id), later.id);
        await page.keyboard.press(MOD + 'Shift+KeyF'); await sleep(50); await quiet(page);
        const back = await state(page);
        if (back.id !== p.id || back.z !== 2) bad.push(`${p.id}: reverse focus did not return to this point`);
        await page.keyboard.press('Escape'); await quiet(page);
      }
      return { last: L, marks: st.marks, s: st.s, A: st.A };
    };
    const pass = async () => {
      const rec = {};
      await Promise.all(shards(pts, Math.min(3, JOBS)).map(async list => { const page = await open(); for (const p of list) rec[p.id] = await land(page, p); await page.context().close(); }));
      return rec;
    };
    const [r1, r2] = await Promise.all([pass(), pass()]);
    for (const p of pts) if (r1[p.id] && r2[p.id] && JSON.stringify(r1[p.id]) !== JSON.stringify(r2[p.id])) bad.push(`${p.id}: lands differently on a second run`);
    // Each mark is over its target as drawn, at every size, from the screen as loaded and with the target just past the
    // bottom of its list (where a chat can leave it after an answer streams in: in the window, but clipped by the list,
    // with the composer below): ⌥F, then Esc, and the target is drawn where the mark was. A box over empty space, or
    // over something drawn where the target is (the composer, another row, a card), fails.
    const over = new Map();
    await Promise.all(shards(pts, Math.min(3, JOBS)).map(async list => {
      const page = await open();
      for (const [w, h] of SIZES) {
        await page.setViewportSize({ width: w, height: h });
        for (const p of list) for (const low of [false, true]) {
          await page.evaluate(([a, s]) => window.d1.go(a, s), [p.app, p.states[0]]); await idle(page);
          await page.mouse.move(w - 1, h - 1);
          await settle(page, p.id);
          if (low) { const moved = await page.evaluate(id => { const el = window.d1.focus.target && window.d1.focus.target(id); let sc = el && el.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; if (!sc) return false; const before = sc.scrollTop; const er = el.getBoundingClientRect(), sr = sc.getBoundingClientRect(); if (sr.bottom + 4 + er.height > el.ownerDocument.defaultView.innerHeight) return false; sc.scrollTop += er.top - (sr.bottom + 4); return sc.scrollTop !== before; }, p.id); if (!moved) continue; await settle(page, p.id); }
          await page.evaluate(id => window.d1.focus.at(id), p.id);
          await page.keyboard.press(MOD + 'KeyF'); await sleep(50); await quiet(page);
          await page.keyboard.press('Escape'); await quiet(page);
          const on = await page.evaluate(focusLands, p.id);
          if (on && !on.hits && !over.has(p.id)) over.set(p.id, `${p.id} at ${w} px${low ? ', just past the bottom of its list' : ''}: the mark is over ${on.top ? JSON.stringify(on.top) : 'nothing'}, not ${JSON.stringify(p.find || p.label)} (covered or clipped)`);
        }
      }
      await page.context().close();
    }));
    bad.push(...over.values());
    if (!QUICK || focusChanged || beatsChanged) {
      const page = await open();
      const b = Math.max(1, Math.min(...all.map(p => p.beat)));
      if ((flow.beats || [])[b]) {
        await page.keyboard.press(MOD + 'Digit' + b); await sleep(200); await idle(page);
        const ready = await page.evaluate(() => window.d1.focus.ready());
        const first = all.slice(Math.max(0, all.findIndex(p => p.beat >= b))).find(p => ready.includes(p.id));
        if (first) await settle(page, first.id);
        await page.keyboard.press(MOD + 'KeyF'); await sleep(50); await quiet(page);
        const a = await state(page);
        if (first && (a.id !== first.id || a.z !== 2)) bad.push(`⌥${b} then ⌥F: ${a.id || 'nothing'}, expected ${first.id}`);
        if (a.z === 2) {
          await page.keyboard.press('ArrowUp'); const up = (await state(page)).s;
          for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown');
          const down = (await state(page)).s;
          if (!(up > a.s || Math.abs(a.s - a.limit) < 1e-3) || down !== 1) bad.push(`↑/↓: ${a.s} → ${up} → ${down}`);
          await page.keyboard.press(MOD + 'KeyF'); await sleep(50); await quiet(page);
          await page.keyboard.press(MOD + 'Digit0'); await sleep(100); await idle(page);
          const z = await state(page);
          if (z.z !== 0 || z.s !== 1 || z.marks.length) bad.push('⌥0 left it zoomed');
        }
      }
      await page.context().close();
    }
    add('focus', 'Focus points (⌥F)', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : `${pts.length} points, the same twice${edge.length ? `; against the screen's edge: ${[...new Set(edge)].join(', ')}` : ''}`);
  } });

  tasks.push({ id: 'lists', deps: [], run: async () => {
    // ---- lists: a virtualized list captured in full has every row in the replica, and scrolls to the last.
    if (want('lists')) {
      if (QUICK && !(flow.lists || []).some(l => inScope(l.state))) return;
      if (!(flow.lists || []).length) add('lists', 'Virtualized lists in full', 'skip', 'no list captures (scenecast record side list)');
      else {
        const page = await open();
        const bad = [];
        for (const l of flow.lists.filter(l => inScope(l.state))) {
          await go(page, l.state);
          const r = await page.evaluate(([app, l]) => {
            const d = window.d1.doc(app);
            const docs = [d, ...[...d.querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
            for (const doc of docs) {
              const g = doc.querySelector(l.list) || doc.querySelector('[role=grid],[role=list],[role=listbox],[role=table],[role=treegrid],[role=feed],[role=tree]');
              if (!g) continue;
              const rows = g.querySelectorAll('[aria-rowindex],[aria-posinset],[data-index],[data-item-index],[data-row-index]').length;
              let sc = g; while (sc && !(sc.scrollHeight > sc.clientHeight + 20)) sc = sc.parentElement;
              let lastVisible = null;
              if (sc) { sc.scrollTop = sc.scrollHeight; const last = [...g.querySelectorAll('[aria-rowindex],[aria-posinset],[data-index]')].pop(); const rr = last && last.getBoundingClientRect(), sr = sc.getBoundingClientRect(); lastVisible = !!rr && rr.bottom <= sr.bottom + 2 && rr.top >= sr.top - 2; sc.scrollTop = 0; }
              return { rows, lastVisible };
            }
            return null;
          }, [S[l.state].app, l]);
          if (!r) bad.push(`${l.state}: list ${l.list} not found`);
          else if (r.rows < l.seen) bad.push(`${l.state}: ${r.rows} rows in the replica, ${l.seen} captured`);
          else if (r.lastVisible === false) bad.push(`${l.state}: the last row doesn't scroll into view`);
        }
        add('lists', 'Virtualized lists in full', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : flow.lists.map(l => `${l.state}: ${l.seen} rows`).join(', '));
        await page.context().close();
      }
    }
  } });

  tasks.push({ id: 'zoom', deps: [], run: async () => {
    // ---- zoom: every screen at each zoom (50–200%): no errors, the cursor's field on screen, the same layout as the
    // real page where a zoom capture exists. Writes .out/zoom-sheet.png to look over.
    if (want('zoom') && !QUICK) {
      const zooms = [100, ...(demo.cfg.zooms || [])].filter((z, i, a) => a.indexOf(z) === i).sort((a, b) => a - b);
      const states = [...new Set((flow.path || []).map(s => s.checkpoint).filter(Boolean))].filter(s => S[s]);
      const bad = [], warn = [], cells = [];
      const cmp = await browser.newPage();
      await Promise.all(zooms.map(async z => {
        const page = await open(z / 100);
        for (const st of states) {
          await go(page, st);
          const app = S[st].app;
          const field = S[st].focus || (S[st].fill && S[st].fill[0]);
          if (field) { const r = await locate(page, field, app); const vp = page.viewportSize(); if (!r || r.y < 0 || r.y > vp.height || r.x < 0 || r.x > vp.width) { const msg = `${st} at ${z}%: the field ${JSON.stringify(field).slice(0, 80)} is off screen`; (known(msg) ? warn : bad).push(msg + (known(msg) ? ' (known: demo.json checks.known)' : '')); } }
          const over = await page.evaluate(app => { const d = window.d1.doc(app); const e = d.scrollingElement || d.documentElement; return e.scrollWidth - d.defaultView.innerWidth; }, app);
          if (over > 2) warn.push(`${st} at ${z}%: page scrolls sideways by ${over} px`);
          const png = await page.screenshot();
          const ref = (flow.zoomRefs || []).find(r => r.state === st && r.z === z);
          let pct = null;
          if (ref && existsSync(join(demo.raw, 'shots', ref.snap + '.png'))) {
            [{ pct }] = await comparePngs(cmp, [[readFileSync(join(demo.raw, 'shots', ref.snap + '.png')).toString('base64'), png.toString('base64')]]);
            if (pct > 3) warn.push(`${st} at ${z}%: ${pct}% of pixels differ from the real page at that zoom`);
          }
          // The sheet's pictures are files: inlined, every screen at every zoom is too much for one page.
          const cellFile = join(demo.out, 'zoom', `${st}-z${z}.png`); mkdirSync(join(demo.out, 'zoom'), { recursive: true }); writeFileSync(cellFile, png);
          cells.push({ z, st, file: cellFile, pct });
        }
        const errs = [...(await page.evaluate(() => window.d1.errors)), ...page.noise];
        if (errs.length) bad.push(`${z}%: ${errs.slice(0, 5).join(' | ')}`);
        await page.context().close();
      }));
      // The sheet: a row per screen, a column per zoom.
      const sheet = await (await browser.newContext({ viewport: { width: 320 * zooms.length + 40, height: 800 }, deviceScaleFactor: 1 })).newPage();
      const sheetFile = join(demo.out, 'zoom-sheet.html');
      writeFileSync(sheetFile, `<html><body style="margin:0;padding:16px;font:13px -apple-system,sans-serif;background:#fff"><div style="font:700 20px -apple-system;margin-bottom:8px">${demo.cfg.title || demo.name} replica · every screen at each zoom</div>` +
        states.map(st => `<div style="font-weight:600;margin:10px 0 4px">${st}</div><div style="display:flex;gap:8px">` + zooms.map(z => { const c = cells.find(x => x.z === z && x.st === st); return `<div><div>${z}%${c && c.pct !== null ? ` · ${c.pct}% vs real` : ''}</div>${c ? `<img src="${pathToFileURL(c.file).href}" style="width:312px;height:176px;object-fit:contain;border:1px solid #ddd">` : ''}</div>`; }).join('') + '</div>').join('') + '</body></html>');
      await sheet.goto(pathToFileURL(sheetFile).href); await sheet.waitForTimeout(300);
      writeFileSync(join(demo.out, 'zoom-sheet.png'), await sheet.screenshot({ fullPage: true }));
      await sheet.context().close();
      add('zoom', `Zoom ${zooms[0]}–${zooms[zooms.length - 1]}%`, bad.length ? 'fail' : warn.length ? 'warn' : 'pass', [...bad, ...warn].join('\n') || `${states.length} screens × ${zooms.length} zooms (zoom-sheet.png)`);
    }
  } });

  tasks.push({ id: 'clicks', deps: [], run: async () => {
    // ---- clicks: every control the click audit recorded (panes, sections, menus) opens in the replica on its screen
    // and closes back the real page's way, leaving the page exactly as before; sticky ones stay through a morph.
    // Writes .out/clicks/click-sheet-NN.png (real right after the click, left; replica, right).
    if (want('clicks')) {
      const defsOf = app => { const f = join(demo.data, 'snaps', `hovers-${app}.json`); return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')).clicks || []) : []; };
      const pages = flow.clickPages || [];
      if (QUICK && !pages.some(cp => inScope((Object.entries(S).find(([, x]) => x.snap === cp.base) || [cp.base])[0]))) return;
      if (!pages.length) add('clicks', 'Panes, sections and menus', 'warn', 'no click captures: run scenecast record side clicks on screens with panes that close, sections that collapse, or menus');
      else {
        const page = await open();
        const vp = page.viewportSize();
        const stateOfSnap = snap => (Object.entries(S).find(([, s]) => s.snap === snap) || [snap])[0];
        const sig = (app, frame) => bodySig(page, app, frame);
        const isOpen = async (app, d) => (await page.evaluate(a => window.d1.clicks(a), app)).some(c => c.id === d.id || c.name === d.name);
        const bad = [], rows = [], placed = []; let ok = 0, onPath = 0, ruled = 0;
        const outDir = join(demo.out, 'clicks'); mkdirSync(join(outDir, 'rows'), { recursive: true });
        for (const cp of pages) for (const d of defsOf(cp.app).filter(x => x.page === cp.page)) {
          const st = stateOfSnap(cp.base);
          if (!inScope(st)) continue;
          if (!S[st]) { bad.push(`${d.name}: no state for ${cp.base}`); continue; }
          await go(page, st); await page.mouse.move(vp.width - 1, vp.height / 2);
          const m = { ...d.ctl, frame: d.frame || undefined, near: d.ctlRect || undefined };
          await page.evaluate(([m, a]) => window.d1.reveal(m, a), [m, cp.app]); await sleep(200);
          const ctl = await locate(page, m, cp.app);
          // Recorded on another take of the screen (a citation in an answer that changed): its menu needs recording again.
          if (!ctl || !ctl.w) { bad.push(`${d.name}: not on ${st} as the replica shows it: record that screen's clicks again (scenecast record side clicks)`); continue; }
          // The path's own next step on this screen (Show more connections opens the next screen): the click follows it.
          const at = await page.evaluate(([x, y, a]) => window.d1.clickAt(x, y, a), [ctl.x, ctl.y, cp.app]);
          if (at && at.step) { onPath++; continue; }
          // A rule of its own on this control (a flag: Collapse sidebar; a scoped part) changes the page, not d1.clicks().
          if (at && at.transition) {
            const was = await sig(cp.app, d.frame);
            await page.mouse.click(ctl.x, ctl.y); await sleep(AFTER);
            if ((await sig(cp.app, d.frame)) !== was) ruled++; else bad.push(`${d.name} (${cp.page}): its rule changed nothing`);
            continue;
          }
          const before = await sig(cp.app, d.frame), boxes = await layoutSig(page, cp.app, d.frame);
          // Rest on the control first (its hover shows, as when a presenter clicks), then click.
          await page.mouse.move(ctl.x, ctl.y, { steps: 3 }); await sleep(REST); await page.mouse.click(ctl.x, ctl.y);
          // One that undoes itself (a Copy button's check mark) is looked for at once: on the fast clock it's gone soon.
          const openedNow = d.restore === 'auto' && await isOpen(cp.app, d);
          await page.mouse.move(vp.width - 1, vp.height / 2, { steps: 2 }); await sleep(AFTER);
          const opened = openedNow || await isOpen(cp.app, d);
          // A menu or flyout it opened: where and how big, against the real page's next to the same control.
          const off = opened ? offBoxes((await page.evaluate(a => window.d1.popovers(a), cp.app)).filter(x => x.id === d.id)) : [];
          placed.push(...off);
          const png = await page.screenshot();
          let stays = true;
          if (d.sticky && opened) { await page.evaluate(([a, s]) => window.d1.morph(a, s), [cp.app, st]); await sleep(300); stays = await isOpen(cp.app, d); }
          if (d.restore === 'escape') await page.keyboard.press('Escape');
          else if (d.restore === 'auto') await sleep((d.revertMs || 2000) + 300);
          else if (d.restore === 'reopen') { const r = await locate(page, d.reopen, cp.app); if (r) await page.mouse.click(r.x, r.y); }
          else { const at = (await page.evaluate(([n, a]) => window.d1.openAt(n, a), [d.name, cp.app])) || ctl; await page.mouse.move(at.x, at.y, { steps: 2 }); await page.mouse.click(at.x, at.y); }
          await page.mouse.move(vp.width - 1, vp.height / 2, { steps: 2 }); await sleep(400);
          const closed = !(await isOpen(cp.app, d));
          const same = (await sig(cp.app, d.frame)) === before;
          const after = await layoutSig(page, cp.app, d.frame), moved = after.length === boxes.length ? after.filter((x, i) => x !== boxes[i]).length : -1;
          if (opened && closed && same && !moved && stays) ok++; else bad.push(`${d.name} (${cp.page}): ${[!opened && "didn't open", !stays && "didn't stay through a morph", !closed && `didn't close by ${d.restore}`, opened && closed && !same && 'the page differs after closing', opened && closed && same && moved && `the page's layout differs after closing (${moved < 0 ? "elements added or removed" : moved + " boxes moved"})`].filter(Boolean).join(', ')}`);
          const file = join(outDir, 'rows', d.id + '.png'); writeFileSync(file, png);
          const real = join(demo.raw, 'hovers', d.shot || '');
          rows.push({ d, cp, file, real: d.shot && existsSync(real) ? real : null, ok: opened && closed && same && !moved && stays });
        }
        const errs = [...(await page.evaluate(() => window.d1.errors)), ...page.noise];
        bad.push(...placed.map(o => `${describeOff(o)}: not where or as the real page opened it (more than 4 px off)`));
        await page.context().close();
        if (rows.length) {
          const sp = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })).newPage();
          for (let i = 0; i < rows.length; i += 8) {
            const part = rows.slice(i, i + 8);
            const html = `<html><body style="margin:0;padding:16px;width:1568px;font-family:-apple-system,sans-serif;background:#fff"><div style="font:700 22px -apple-system,Helvetica,Arial,sans-serif">${demo.cfg.title || demo.name} replica · clicks ${i + 1}–${i + part.length} of ${rows.length}: the real page (left) and the replica (right) right after the click</div>` +
              part.map(r => `<div style="border-top:1px solid #ccc;margin-top:8px;padding-top:4px"><div style="font:600 13px -apple-system">${r.cp.page} · ${r.d.name.replace(/</g, '&lt;')} · closes by ${r.d.restore}${r.d.sticky ? ' · sticky' : ''} ${r.ok ? '' : '<span style="color:#c00">CHECK FAILED</span>'}</div><div style="display:flex;gap:16px">${r.real ? `<img src="${pathToFileURL(r.real).href}" style="width:760px;border:1px solid #ddd">` : '<div style="width:760px"></div>'}<img src="${pathToFileURL(r.file).href}" style="width:760px;border:1px solid #ddd"></div></div>`).join('') + '</body></html>';
            const f = join(outDir, 'rows', `sheet-${i / 8 + 1}.html`); writeFileSync(f, html);
            await sp.goto(pathToFileURL(f).href); await sp.waitForTimeout(300);
            writeFileSync(join(outDir, `click-sheet-${String(i / 8 + 1).padStart(2, '0')}.png`), await sp.screenshot({ fullPage: true }));
          }
          await sp.context().close();
        }
        add('clicks', 'Panes, sections and menus', bad.length || errs.length ? 'fail' : rows.length || ruled || onPath ? 'pass' : 'warn', bad.length || errs.length ? [...bad, ...errs].join('\n') : rows.length || ruled ? `${ok}/${rows.length} open and close back to the same page${onPath ? ` (${onPath} more go to the next screen of the path)` : ''}${ruled ? ` (${ruled} more change the page by their own rule)` : ''} (clicks/click-sheet-*.png)` : onPath ? `${onPath} recorded click(s), each the path's own next step: nothing more to check` : 'click pages, but no clicks recorded');
      }
    }
  } });

  tasks.push({ id: 'drags', deps: [], run: async () => {
    // ---- drags: every resize handle follows the pointer (live) or applies on release like the real one, stops at the
    // real limits, and keeps its size through a morph.
    if (want('drags') && !QUICK) {
      if (!(flow.drags || []).length) add('drags', 'Resizing panes', 'skip', 'no resize handles recorded (scenecast record side drags on screens with them)');
      else {
        const page = await open();
        const vp = page.viewportSize();
        const bad = [], done = [];
        const states = [...new Set((flow.path || []).map(s => s.checkpoint).filter(Boolean))];
        const sizes = app => page.evaluate(a => Object.values(window.d1.sizes(a)), app);
        for (const [i, r] of flow.drags.entries()) {
          const hm = { sel: r.handle, frame: r.frame };
          let st = null, h = null;
          for (const s of states.filter(s => S[s] && S[s].app === r.app)) { await go(page, s); h = await locate(page, hm, r.app); if (h && h.w) { st = s; break; } }
          if (!st) { bad.push(`${r.handle}: not on any screen of the path`); continue; }
          const drag = async (toX, peek) => { const at = await locate(page, hm, r.app); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(toX, at.y, { steps: 8 }); await sleep(120); const during = await sizes(r.app); await page.mouse.up(); await sleep(250); return { during, after: await sizes(r.app) }; };
          const a = await drag(h.x + (r.dir === -1 ? -40 : 40));
          if (!a.after.length) { bad.push(`${r.handle}: dragging it changed nothing`); continue; }
          if (r.mode === 'live' && !a.during.length) bad.push(`${r.handle}: should follow the pointer while dragging`);
          if (r.mode === 'release' && a.during.length) bad.push(`${r.handle}: should change only when let go`);
          if (r.min !== undefined) {
            const lo = (await drag(r.dir === -1 ? vp.width - 2 : 2)).after[0], hi = (await drag(r.dir === -1 ? 2 : vp.width - 2)).after[0];
            if (Math.abs(lo - r.min) > 1 || Math.abs(hi - r.max) > 1) bad.push(`${r.handle}: stops at ${lo}–${hi}, real ${r.min}–${r.max}`);
          }
          const kept = (await sizes(r.app))[0];
          await page.evaluate(([app, s]) => window.d1.morph(app, s), [r.app, st]); await sleep(300);
          if ((await sizes(r.app))[0] !== kept) bad.push(`${r.handle}: size lost after a morph`);
          done.push(`${r.handle} (${r.mode}${r.min !== undefined ? `, ${r.min}–${r.max}` : ''})`);
        }
        const errs = [...(await page.evaluate(() => window.d1.errors)), ...page.noise];
        add('drags', 'Resizing panes', bad.length || errs.length ? 'fail' : 'pass', bad.length || errs.length ? [...bad, ...errs].join('\n') : done.join(', '));
        await page.context().close();
      }
    }
  } });

  tasks.push({ id: 'pan-zoom', deps: [], run: async () => {
    // ---- pan-zoom: every captured map (flow.panZoom) zooms around the pointer on the wheel, up to its max and down to
    // its min, without scrolling the page; its rules show at max and go at min; a drag pans it by the pointer's move
    // and clicks nothing; a morph puts the captured view back.
    if (want('pan-zoom') && !QUICK) {
      if (!(flow.panZoom || []).length) add('pan-zoom', 'Maps pan and zoom', 'skip', 'no maps (flow.panZoom)');
      else {
        const page = await open();
        const bad = [], done = [];
        const states = [...new Set((flow.path || []).map(s => s.checkpoint).filter(Boolean))];
        const pzOf = async (app, i) => (await page.evaluate(a => window.d1.panZoom(a), app)).find(x => x.i === i && x.found);
        // In the map's document: each rule's elements, how many show a label, and the page's own scroll.
        const look = (app, e) => page.evaluate(([app, e]) => {
          const pane = [window.d1.doc(app), ...[...window.d1.doc(app).querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch (x) { return null; } })].filter(Boolean).map(d => d.querySelector(e.pane)).find(Boolean);
          if (!pane) return null;
          const el = pane.matches(e.sel) ? pane : pane.querySelector(e.sel);
          const shown = l => { const r = l.getBoundingClientRect(); return r.width > 0 && r.height > 0 && l.textContent.trim(); };
          return { transform: el && (el.getAttribute('transform') || el.style.transform), scroll: pane.ownerDocument.scrollingElement.scrollTop,
            rules: (e.rules || []).map(r => { const els = [...pane.querySelectorAll(r.sel)]; return { n: els.length, labels: els.filter(x => [...x.children].some(c => c.hasAttribute('data-d1-pz-label') && shown(c))).length }; }) };
        }, [app, e]);
        for (const [i, e] of flow.panZoom.entries()) {
          const pm = { sel: e.pane, frame: e.frame };
          let st = null;
          for (const s of states.filter(s => S[s] && S[s].app === e.app && (!e.states || e.states.includes(s)))) { await go(page, s); const r = await locate(page, pm, e.app); if (r && r.w) { st = s; break; } }
          if (!st) { bad.push(`${e.pane}: not on any screen of the path`); continue; }
          await page.evaluate(([m, a]) => window.d1.reveal(m, a), [pm, e.app]); await sleep(200);
          const p = await locate(page, pm, e.app), v0 = await pzOf(e.app, i), l0 = await look(e.app, e);
          if (!v0) { bad.push(`${e.pane}: ${e.sel} has no translate(x, y) scale(k) on ${st}`); continue; }
          const name = `${e.app} ${e.pane}`;
          // In: the map point under the pointer stays under it.
          await page.mouse.move(p.x, p.y);
          const pointOf = v => [(p.w / 2 - v.x) / v.k, (p.h / 2 - v.y) / v.k];
          for (let n = 0; n < 60; n++) { await page.mouse.wheel(0, -120); if (n % 10 === 9 && (await pzOf(e.app, i)).rel >= e.max - 1e-6) break; }
          await sleep(150);
          const vIn = await pzOf(e.app, i), lIn = await look(e.app, e);
          if (!(vIn.k > v0.k)) bad.push(`${name}: the wheel didn't zoom in (scale ${v0.k} → ${vIn.k})`);
          if (e.max !== undefined && Math.abs(vIn.rel - e.max) > 1e-3) bad.push(`${name}: zoomed in to ${vIn.rel.toFixed(3)}×, the app stops at ${e.max}×`);
          const [ax, ay] = pointOf(v0), [bx, by] = pointOf(vIn);
          if (Math.hypot((ax - bx) * vIn.k, (ay - by) * vIn.k) > 2) bad.push(`${name}: the zoom drifted from under the pointer`);
          if (!lIn.transform || !lIn.transform.includes(`scale(${Math.round(vIn.k * 1e4) / 1e4})`)) bad.push(`${name}: its transform doesn't show the zoom (${lIn.transform})`);
          if (lIn.scroll !== l0.scroll) bad.push(`${name}: the wheel scrolled the page`);
          (e.rules || []).forEach((r, j) => {
            if (!lIn.rules[j].n) bad.push(`${name}: rule ${j} (${r.sel}) finds nothing`);
            if (r.at !== undefined && vIn.ts[j] !== 1) bad.push(`${name}: rule ${j} (${r.sel}) isn't shown at ${e.max}×`);
            if (r.label && lIn.rules[j].labels !== lIn.rules[j].n) bad.push(`${name}: rule ${j} shows ${lIn.rules[j].labels} of ${lIn.rules[j].n} labels at ${e.max}×`);
          });
          // A drag pans by the pointer's move and clicks nothing on its way.
          await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 60, p.y + 40, { steps: 6 }); await page.mouse.up(); await sleep(250);
          const vDrag = await pzOf(e.app, i);
          if (Math.abs(vDrag.x - vIn.x - 60) > 1 || Math.abs(vDrag.y - vIn.y - 40) > 1) bad.push(`${name}: a drag by (60, 40) panned (${(vDrag.x - vIn.x).toFixed(1)}, ${(vDrag.y - vIn.y).toFixed(1)})`);
          if (await stateOf(page, e.app) !== st) bad.push(`${name}: the drag clicked through to ${await stateOf(page, e.app)}`);
          // Out: the rules go, held ones too, once she's below release.
          await page.mouse.move(p.x, p.y);
          for (let n = 0; n < 80; n++) { await page.mouse.wheel(0, 120); if (n % 10 === 9 && (await pzOf(e.app, i)).rel <= e.min + 1e-6) break; }
          await sleep(150);
          const vOut = await pzOf(e.app, i), lOut = await look(e.app, e);
          if (e.min !== undefined && Math.abs(vOut.rel - e.min) > 1e-3) bad.push(`${name}: zoomed out to ${vOut.rel.toFixed(3)}×, the app stops at ${e.min}×`);
          (e.rules || []).forEach((r, j) => {
            const below = r.at !== undefined && (Array.isArray(r.at) ? r.at[1] : r.at) > e.min;
            if (below && vOut.ts[j] !== 0) bad.push(`${name}: rule ${j} (${r.sel}) still shown at ${e.min}×`);
            if (below && r.label && lOut.rules[j].labels) bad.push(`${name}: rule ${j} still shows ${lOut.rules[j].labels} labels at ${e.min}×`);
          });
          // A morph puts the capture's view back.
          await page.evaluate(([a, s]) => window.d1.morph(a, s), [e.app, st]); await sleep(300);
          const vBack = await pzOf(e.app, i), lBack = await look(e.app, e);
          if (!vBack || vBack.engaged || Math.abs(vBack.k - v0.k) > 1e-6 || lBack.transform !== l0.transform) bad.push(`${name}: a morph to ${st} didn't put its view back (${lBack.transform})`);
          done.push(`${name} on ${st}: ${v0.rel.toFixed(2)}× → ${vIn.rel.toFixed(2)}× → ${vOut.rel.toFixed(2)}×, ${(e.rules || []).length} rules`);
        }
        const errs = [...(await page.evaluate(() => window.d1.errors)), ...page.noise];
        add('pan-zoom', 'Maps pan and zoom', bad.length || errs.length ? 'fail' : 'pass', bad.length || errs.length ? [...bad, ...errs].join('\n') : done.join(', '));
        await page.context().close();
      }
    }
  } });

  tasks.push({ id: 'groups', deps: [], run: async () => {
    // ---- groups: every collapsed step group on the path's screens opens (its list shows) and closes back to the same
    // page, resting on it first; and one opened while an answer is still coming in stays open to the end. Each screen
    // and each answer on its own page, all at once.
    if (!want('groups')) return;
    if (!grpApps.length) return add('groups', 'Step groups', 'skip', 'no step groups (scenecast record side groups on a screen with them)');
    const bad = [], errs = []; let n = 0, mid = 0;
    const screens = pathStates.filter(s => grpApps.includes(S[s].app) && inScope(s));
    const screenJob = async st => {
      const page = await open(), app = S[st].app;
      try {
        await go(page, st); await page.evaluate(a => window.d1.activate(a), app);
        for (const g of (await page.evaluate(a => window.d1.groupButtons(a), app)).filter(x => x.canOpen)) {
          const before = await bodySig(page, app);
          const o = await pressGroup(page, app, g.id), c = await pressGroup(page, app, g.id);
          const same = (await bodySig(page, app)) === before;
          n++;
          if (!(o && o.expanded && o.height > 0 && o.text && o.visible)) bad.push(`${st} · ${g.key}: didn't open with its list (${JSON.stringify(o && { expanded: o.expanded, height: o.height, text: (o.text || '').slice(0, 40) })})`);
          else if (!(c && !c.expanded && same)) bad.push(`${st} · ${g.key}: ${c && c.expanded ? "didn't close" : 'the page differs after closing'}`);
        }
        errs.push(...(await page.evaluate(() => window.d1.errors)), ...page.noise);
      } finally { await page.context().close(); }
    };
    // Mid-answer: start the answer, and open the first group that shows while it plays, at a clock that still leaves
    // the answer about 2 s to click in.
    const streamJob = async ([name, sdef]) => {
      const app = S[sdef.to].app;
      const from = Object.entries(S).find(([, x]) => (x.on || []).some(t => t.stream === name && (t.enter || t.click)));
      if (!from) return;
      const t = from[1].on.find(t => t.stream === name);
      const page = await open(1, Math.max(1, Math.floor((sdef.ms || 5000) * (flow.pace || 5) / 5 / 2000)));
      try {
        await go(page, from[0]); await page.evaluate(a => window.d1.activate(a), app);
        if (t.enter) { if (!(await focusIn(page, t.enter, app))) return; await page.keyboard.press('End'); await page.keyboard.press('Enter'); }
        else if (!(await clickOn(page, t.click, app))) return;
        let opened = null;
        for (let i = 0; i < 300 && !opened; i++) {
          const busyNow = (await page.evaluate(() => window.d1.state)).busy;
          if (!busyNow && i > 4) break;
          const g = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.canOpen && x.y > 0 && x.y < page.viewportSize().height);
          if (g && busyNow) {
            // While frames arrive the layout moves under the pointer (the answer starting, the chat following it), so
            // it's clicked where it is at that moment, and again if it moved before the click landed.
            let now = null;
            for (let k = 0; k < 4 && !(now && now.expanded); k++) {
              const at = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.id === g.id);
              if (!at) break;
              await page.mouse.click(at.x, at.y); await sleep(80);
              now = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.id === g.id);
            }
            await page.mouse.move(page.viewportSize().width - 1, page.viewportSize().height / 2);
            opened = { g, now, busy: busyNow };
          }
          else await sleep(40);
        }
        if (!opened) return bad.push(`${name}: no step group showed while it played`);
        mid++;
        await idle(page); await sleep(150);
        const end = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.id === opened.g.id);
        const st = await stateOf(page, app);
        if (!opened.busy) bad.push(`${name}: the answer had finished before the group opened (too short to test)`);
        if (!(opened.now && opened.now.expanded)) bad.push(`${name}: "${opened.g.key}" didn't open while the answer played`);
        else if (!(end && end.expanded && end.height > 0 && end.text)) bad.push(`${name}: "${opened.g.key}" opened mid-answer but wasn't open (with its list) when the answer ended on ${st}`);
        else { const c = await pressGroup(page, app, opened.g.id); if (!c || c.expanded) bad.push(`${name}: "${opened.g.key}" didn't close after the answer`); }
        errs.push(...(await page.evaluate(() => window.d1.errors)), ...page.noise);
      } finally { await page.context().close(); }
    };
    const streams = Object.entries(flow.streams || {}).filter(([, x]) => S[x.to] && grpApps.includes(S[x.to].app) && inScope(x.to));
    await Promise.all([...screens.map(screenJob), ...streams.map(streamJob)]);
    if (QUICK && !n && !mid) return;
    add('groups', 'Step groups', bad.length || errs.length ? 'fail' : n ? 'pass' : 'warn', bad.length || errs.length ? [...bad, ...errs].join('\n') : n ? `${n} groups open and close back to the same page; ${mid} opened mid-answer and stayed open` : 'groups captured, but none on the path\'s screens');
  } });

  tasks.push({ id: 'chips', deps: [], run: async () => {
    // ---- chips: "+N" shows every chip and becomes "Show less" (and stays so through a morph); that puts it back.
    if (want('chips')) {
      const rules = flow.apps.flatMap(a => ((a.layout || {}).chips || []).map((r, ri) => ({ app: a.id, r, ri }))).filter(x => !QUICK || inScope(x.r.state && S[x.r.state] ? x.r.state : pathStates.find(st => S[st].app === x.app)));
      if (QUICK && !rules.length) return;
      if (!rules.length) add('chips', '"+N" chips', 'skip', 'no chip lists (scenecast record side chips on a screen with "+N")');
      else {
        const bad = [], done = [];
        for (const { app, r, ri } of rules) {
          const page = await open();
          const st = r.state && S[r.state] ? r.state : pathStates.find(s => S[s].app === app);
          await go(page, st); await page.evaluate(a => window.d1.activate(a), app);
          const w = await narrowToPlus(page, app, ri);
          if (!w) { bad.push(`${r.list}: no "+N" at any width on ${st}`); await page.context().close(); continue; }
          const before = await bodySig(page, app), b0 = await plusInfo(page, app, ri, r.list);
          const o = await pressPlus(page, app, ri, r.list);
          const less = r.plus.less || 'Show less';
          if (!o || o.text !== less || o.shown !== o.total) bad.push(`${r.list} at ${w} px: "${b0.text}" showed ${o && o.shown}/${o && o.total} chips and says "${o && o.text}"`);
          if (r.plus.labelLess && o && o.label !== r.plus.labelLess) bad.push(`${r.list}: open, its label is "${o.label}", real "${r.plus.labelLess}"`);
          await page.evaluate(([a, s]) => window.d1.morph(a, s), [app, st]); await sleep(200);
          const kept = await plusInfo(page, app, ri, r.list);
          if (kept.text !== less) bad.push(`${r.list}: after a morph it says "${kept.text}"`);
          const c = await pressPlus(page, app, ri, r.list);
          if (!c || c.text !== b0.text || c.shown !== b0.shown || (await bodySig(page, app)) !== before) bad.push(`${r.list}: "${less}" didn't put it back (${c && c.text}, ${c && c.shown} shown)`);
          if (r.plus.labelMore && c && c.label !== r.plus.labelMore.split('{n}').join(c.text.slice(1))) bad.push(`${r.list}: its label is "${c.label}"`);
          const errs = [...(await page.evaluate(() => window.d1.errors)), ...page.noise];
          if (errs.length) bad.push(...errs);
          done.push(`${r.list} at ${w} px: ${b0.text} → ${less}`);
          await page.context().close();
        }
        add('chips', '"+N" chips', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : done.join(', '));
      }
    }
  } });

  tasks.push({ id: 'reset', deps: [], run: async () => {
    // ---- reset: ⌥0 and a beat jump put every pane, section, menu and size back as captured.
    if (want('reset') && !QUICK) {
      const defsOf = app => { const f = join(demo.data, 'snaps', `hovers-${app}.json`); return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')).clicks || []) : []; };
      const sticky = flow.apps.flatMap(a => defsOf(a.id).filter(d => d.sticky || d.popup).map(d => ({ app: a.id, d })));
      const chipRules = flow.apps.flatMap(a => ((a.layout || {}).chips || []).map((r, ri) => ({ app: a.id, r, ri })));
      if (!sticky.length && !(flow.drags || []).length && !grpApps.length && !chipRules.length) add('reset', '⌥0 and jumps reset panes and sizes', 'skip', 'no clicks, drags, groups or chips to reset');
      else {
        const fresh = await open();
        await fresh.keyboard.press(MOD + 'Digit0'); await idle(fresh); await fresh.mouse.move(fresh.viewportSize().width - 1, 5); await sleep(300);
        const FP = readFileSync(join(here, 'fingerprint.js'), 'utf8').replace(/^\/\/.*\n/gm, '');
        const want0 = await fresh.evaluate(`(${FP})()`);
        await fresh.context().close();
        const page = await open();
        const vp = page.viewportSize();
        const stateOfSnap = snap => (Object.entries(S).find(([, s]) => s.snap === snap) || [snap])[0];
        const bad = [];
        const mess = async () => {
          let n = 0; const what = [];
          for (const { app, d } of sticky) {
            const st = stateOfSnap((flow.clickPages.find(c => c.page === d.page) || {}).base);
            if (!S[st]) continue;
            await page.evaluate(([a, s]) => window.d1.morph(a, s), [app, st]); await page.evaluate(a => window.d1.activate(a), app);
            const c = await locate(page, { ...d.ctl, frame: d.frame || undefined }, app);
            if (c && c.w) { await page.mouse.click(c.x, c.y); await sleep(250); n++; what.push(d.name); }
          }
          // "+N", open (at a width where it shows), then the window as it was. Before the drags: a pane she resized keeps
          // its width, so a narrower window wouldn't show "+N" any more.
          for (const { app, r, ri } of chipRules) {
            const st = r.state && S[r.state] ? r.state : pathStates.find(s => S[s].app === app);
            await page.evaluate(([a, s]) => window.d1.morph(a, s), [app, st]); await page.evaluate(a => window.d1.activate(a), app);
            if (await narrowToPlus(page, app, ri)) { await pressPlus(page, app, ri, r.list); n++; what.push('"+N"'); }
            await page.setViewportSize(vp); await sleep(300); await idle(page);
          }
          for (const r of flow.drags || []) {
            const st = [...new Set((flow.path || []).map(s => s.checkpoint))].find(s => S[s] && S[s].app === r.app);
            if (!st) continue;
            await page.evaluate(([a, s]) => window.d1.morph(a, s), [r.app, st]); await page.evaluate(a => window.d1.activate(a), r.app);
            const h = await locate(page, { sel: r.handle, frame: r.frame }, r.app);
            if (h && h.w) { await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(h.x - 60, h.y, { steps: 5 }); await page.mouse.up(); await sleep(200); n++; what.push('drag ' + r.handle); }
          }
          // A step group, open.
          for (const st of pathStates.filter(s => grpApps.includes(S[s].app))) {
            const app = S[st].app;
            await page.evaluate(([a, s]) => window.d1.morph(a, s), [app, st]); await page.evaluate(a => window.d1.activate(a), app);
            const g = (await page.evaluate(a => window.d1.groupButtons(a), app)).find(x => x.canOpen);
            if (g) { await pressGroup(page, app, g.id); n++; what.push('group ' + g.key); break; }
          }
          mess.what = what;
          return n;
        };
        const left = () => page.evaluate(ids => ids.flatMap(a => [...window.d1.clicks(a).map(c => `${a}: ${c.name} open`), ...Object.keys(window.d1.sizes(a)).map(k => `${a}: size ${k}`), ...Object.keys(window.d1.flags(a)).filter(k => window.d1.flags(a)[k]).map(k => `${a}: flag ${k}`), ...window.d1.groups(a).open.map(k => `${a}: group ${k} open`)]), flow.apps.map(a => a.id));
        const n = await mess();
        if (!(await left()).length) bad.push('nothing stayed open or resized to reset');
        await page.keyboard.press(MOD + 'Digit0'); await idle(page); await page.mouse.move(vp.width - 1, 5); await sleep(300);
        const after0 = await left();
        if (after0.length) bad.push('after ⌥0: ' + after0.join(', '));
        if ((await page.evaluate(`(${FP})()`)) !== want0) bad.push('after ⌥0 the page differs from a fresh start');
        if ((flow.beats || []).length > 1) {
          await mess();
          await page.keyboard.press(MOD + 'Digit1'); await idle(page);
          const after1 = await left();
          if (after1.length) bad.push('after ⌥1: ' + after1.join(', '));
        }
        add('reset', '⌥0 and jumps reset panes and sizes', bad.length ? 'fail' : 'pass', bad.length ? bad.join('\n') : `${n} changed (${mess.what.join(', ')}), then all back after ⌥0 and ⌥1`);
        await page.context().close();
      }
    }
  } });

  tasks.push({ id: 'hovers', deps: [], run: async () => {
    // ---- hovers: every hover captured from the real pages shows in the replica.
    if (want('hovers')) {
      if (!(flow.hoverPages || []).length) add('hovers', 'Hover states', 'warn', 'no hover captures: run scenecast record side hovers on each screen with hover cards or tooltips');
      else {
        if (QUICK && !changedHovers.size) return;
        rmSync(join(demo.out, 'hovers', 'report.json'), { force: true });
        const r = await node('checks/hover-check.mjs', ['--demo', demo.dir, '--url', URL, '--speed', String(SPEED), '--no-sheet', ...(QUICK ? ['--apps', [...changedHovers].join(',')] : []), ...MX]);
        let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'hovers', 'report.json'), 'utf8')); } catch (e) {}
        if (!rep || r.code) add('hovers', 'Hover states', 'fail', r.out.slice(-800));
        else {
          // Hovers whose control isn't on any of the replica's screens (captured on a live page that differs) can't
          // show; they're listed, and the share is of the ones whose control is there.
          const absent = Object.values(rep.pages || {}).flatMap(p => p.missing || []);
          const share = rep.total - absent.length ? rep.shown / (rep.total - absent.length) : 1;
          // A tooltip or card that shows somewhere else, or at another size (its CSS didn't come with it), fails.
          const off = rep.placed || [];
          add('hovers', 'Hover states', share >= 0.9 && !rep.errors.length && !off.length ? (rep.failed.length || absent.length ? 'warn' : 'pass') : 'fail', `${rep.shown}/${rep.total - absent.length} shown` + (off.length ? `\n${off.length} not where or as the real page showed them (more than 4 px off):\n` + off.slice(0, 20).map(describeOff).join('\n') : '') + (rep.failed.length ? '\n' + rep.failed.slice(0, 20).map(f => `${f.id}: ${f.text}${f.at ? ` (${JSON.stringify(f.at)})` : ''}${f.trace && f.trace.length ? '\n  ' + f.trace.join('\n  ') : ''}`).join('\n') : '') + (absent.length ? `\n${absent.length} captured hovers have no control on the replica's screens:\n` + absent.slice(0, 30).join('\n') : ''));
        }
      }
    }
  } });

  tasks.push({ id: 'flash', deps: [], run: async () => {
    // ---- flash: every dropdown and hover trigger on every screen, rested on with the real mouse, frame by frame
    // (flash-check.mjs): no hover that goes off and on again, no popup gone and back or drawn without its styles.
    if (!want('flash')) return;
    const a = ['--demo', demo.dir, '--url', URL, '--jobs', String(JOBS)];
    if (QUICK && SCOPE.size) a.push('--states', [...SCOPE].join(','));
    rmSync(join(demo.out, 'flash', 'report.json'), { force: true });
    const r = await node('checks/flash-check.mjs', [...a, ...MX]);
    let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'flash', 'report.json'), 'utf8')); } catch (e) {}
    if (!rep) return add('flash', 'No flash on hover', 'fail', r.out.slice(-1500));
    add('flash', 'No flash on hover', r.code || rep.flashes.length || rep.errors.length ? 'fail' : 'pass', r.out.trim().split('\n').slice(0, 40).join('\n'));
  } });

  tasks.push({ id: 'layout', deps: [], run: async () => {
    // ---- layout: every screen at every window size, density and zoom (layout-check.mjs), and the window resized in
    // the middle of the path as when her laptop is plugged into the venue's display: no card, frame, table cell or
    // dialog cut short, no sideways scroll, the app filling the window, no popup off it or away from its control.
    // Quick: the changed screens, at her laptop size and a 4K display, without the resize.
    if (!want('layout')) return;
    const a = ['--demo', demo.dir, '--url', URL, '--speed', String(SPEED), '--jobs', String(JOBS), ...(MX.length ? MX : ['--matrix', 'stage']), ...(SKIP_APPS ? ['--skip-apps', SKIP_APPS] : [])];
    if (QUICK) { if (!(SCOPE && SCOPE.size)) return; a.splice(a.indexOf(MX.length ? MX[0] : '--matrix'), MX.length || 2, '--sizes', '1454x674@1.1,d3840x2160*2'); a.push('--states', [...SCOPE].join(','), '--no-resize'); }
    rmSync(join(demo.out, 'layout', 'report.json'), { force: true });
    const r = await node('checks/layout-check.mjs', a);
    let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'layout', 'report.json'), 'utf8')); } catch (e) {}
    if (!rep) return add('layout', 'Every window size and zoom', 'fail', r.out.slice(-1500));
    add('layout', 'Every window size and zoom', rep.pass ? 'pass' : 'fail', r.out.trim().split('\n').filter(l => !/^\S.*: \d+ screens/.test(l)).slice(0, 60).join('\n'));
  } });

  tasks.push({ id: 'cards', deps: [], run: async () => {
    // ---- cards: every Adaptive Card shows whole, at the demo's size and at 1454×674 at 110% (card-check.mjs), against
    // its screen's own capture at the same size.
    if (!want('cards')) return;
    const a = ['--demo', demo.dir, '--url', URL];
    if (QUICK && SCOPE.size) a.push('--states', [...SCOPE].join(','));
    rmSync(join(demo.out, 'cards', 'report.json'), { force: true });
    const r = await node('checks/card-check.mjs', a);
    let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'cards', 'report.json'), 'utf8')); } catch (e) {}
    if (!rep || (r.code && !rep.off.length)) return add('cards', 'Cards show whole', 'fail', r.out.slice(-1500));
    if (!rep.cards) return add('cards', 'Cards show whole', 'skip', 'no Adaptive Cards on any screen');
    add('cards', 'Cards show whole', rep.off.length || rep.errors.length ? 'fail' : 'pass', r.out.trim().split('\n').slice(0, 40).join('\n'));
  } });

  tasks.push({ id: 'notes', deps: [], run: async () => {
    // ---- notes: the presenter guide (⌥G) and its notes agree with the script and the replica (checks/notes-check.mjs).
    // Quick: only when the notes, the script, the pictures, the beats or the focus points changed.
    if (!want('notes') || (QUICK && !notesChanged)) return;
    if (!existsSync(join(demo.dir, 'presenter', 'notes.json'))) { if (!QUICK) add('notes', 'Presenter guide and notes', 'skip', 'no presenter/notes.json (scenecast notes)'); return; }
    // A demo with its own presenter window and notes format (replica-kit 1.5's LTG demos: no stage section) checks
    // them itself (its tools/notes-check.mjs).
    let own = false; try { own = !JSON.parse(readFileSync(join(demo.dir, 'presenter', 'notes.json'), 'utf8')).stage; } catch (e) {}
    if (own) { if (!QUICK) add('notes', 'Presenter guide and notes', 'skip', "the demo's own presenter window and notes format (no stage section in presenter/notes.json): its own check covers them"); return; }
    const r = await node('checks/notes-check.mjs', ['--demo', demo.dir, '--url', URL]);
    let rep = null; try { rep = JSON.parse(readFileSync(join(demo.out, 'notes-check.json'), 'utf8')); } catch (e) {}
    if (!rep) return add('notes', 'Presenter guide and notes', 'fail', r.out.slice(-800));
    const bad = rep.items.filter(i => i.status === 'fail'), warn = rep.items.filter(i => i.status === 'warn');
    add('notes', 'Presenter guide and notes', bad.length ? 'fail' : warn.length ? 'warn' : 'pass', bad.length ? bad.map(i => `${i.id}: ${i.detail}`).join('\n') : warn.length ? warn.map(i => `${i.id}: ${i.detail}`).join('\n') : `script, guide and replica agree (${rep.items.length} checks: ${rep.items.map(i => i.id).join(', ')})`);
  } });

  tasks.push({ id: 'contact-sheet', deps: ['two-run'], run: async () => {
    // ---- contact sheet: real vs replica, every screen of the recorded path.
    if (want('contact-sheet') && !QUICK) {
      const r = await node('checks/contact-sheet.mjs', ['--demo', demo.dir]);
      let rows = null; try { rows = JSON.parse(readFileSync(join(demo.out, 'contact-sheet', 'summary.json'), 'utf8')); } catch (e) {}
      if (!rows || !rows.length) add('contact-sheet', 'Real vs replica contact sheet', 'fail', r.out.slice(-800));
      else {
        const worst = [...rows].sort((a, b) => b.pct - a.pct);
        const far = worst.filter(x => x.pct > 5);
        add('contact-sheet', 'Real vs replica contact sheet', far.length ? 'warn' : 'pass', `${rows.length} pairs, worst ${worst[0].name} ${worst[0].pct}% (contact-sheet/contact-sheet.png)` + (far.length ? '\nlook at: ' + far.map(x => `${x.name} ${x.pct}%`).join(', ') : ''));
      }
    }
  } });

  // ---- run them: each task once its deps are done, as many at once as the pages allow.
  const done = {};
  const runTask = t => done[t.id] || (done[t.id] = (async () => {
    for (const d of t.deps) { const dt = tasks.find(x => x.id === d); if (dt) await runTask(dt); }
    started[t.id] = Date.now();
    try { await t.run(); } catch (e) { add(t.id, t.id, 'fail', 'the check itself failed: ' + String(e && e.stack || e).slice(0, 600)); }
  })());
  await Promise.all(tasks.map(runTask));

  // ---- for a person: what no script can judge.
  for (const [id, t] of [
    ['manual-theme', "Each app was in the theme the demo should show (light or dark) when it was recorded"],
    ['manual-look', 'The contact sheet and zoom sheet looked over: nothing missing, cut off, or out of place'],
    ['manual-pace', 'Pace feels right on stage (flow.pace; ?pace= to try)'],
    ['manual-differences', "The demo's README lists every difference from the live product, every edit and every composed part"],
    ['manual-rehearse', 'Rehearsed on the venue display in full screen (⌃⌘F), with the presenter keys'],
  ]) if (want(id) && !only.size && !QUICK) add(id, t, 'manual', '');
} finally {
  await browser.close().catch(e => console.log('the checks browser had already closed: ' + String(e).split('\n')[0]));
  if (server) server.kill();
}
const fails = items.filter(i => i.status === 'fail');
const ORDER = ['secrets', 'redact', 'presenter', 'render', 'two-run', 'cold-start', 'light', 'transitions', 'composer', 'keys', 'walk', 'focus', 'lists', 'zoom', 'clicks', 'drags', 'pan-zoom', 'groups', 'chips', 'reset', 'hovers', 'flash', 'layout', 'cards', 'notes', 'contact-sheet'];
items.sort((a, b) => ((ORDER.indexOf(a.id) + 1) || 99) - ((ORDER.indexOf(b.id) + 1) || 99));
const secs = Math.round((Date.now() - T_START) / 1000);
const report = { demo: demo.name, at: new Date().toISOString(), quick: QUICK, scope: SCOPE ? [...SCOPE] : null, secs, pass: !fails.length, items };
// What passed becomes the base the next --quick compares with.
if (!fails.length && !only.size && !skip.size) {
  const next = QUICK && base ? base : { states: {}, apps: {}, hovers: {}, beats: null };
  if (!QUICK) Object.assign(next, FP);
  else {
    for (const id of SCOPE) if (FP.states[id]) next.states[id] = FP.states[id];
    for (const a of changedApps) next.apps[a] = FP.apps[a];
    for (const a of changedHovers) next.hovers[a] = FP.hovers[a];
    if (beatsChanged) next.beats = FP.beats;
    if (focusChanged) next.focus = FP.focus;
    if (notesChanged) next.notes = FP.notes;
    for (const id of Object.keys(next.states)) if (!S[id]) delete next.states[id];
  }
  writeFileSync(BASE, JSON.stringify(next, null, 1));
}
writeFileSync(join(demo.out, QUICK ? 'quick.json' : 'fidelity.json'), JSON.stringify(report, null, 1));
const icon = { pass: '✅', fail: '❌', warn: '⚠️', skip: '➖', manual: '👤' };
writeFileSync(join(demo.out, QUICK ? 'quick.md' : 'fidelity.md'), `# ${demo.cfg.title || demo.name} replica · ${QUICK ? 'quick check' : 'fidelity'}\n\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${secs} s · ${fails.length ? `${fails.length} failing` : 'all automatic checks pass'}${QUICK ? ` · ${SCOPE.size} changed screens: ${[...SCOPE].join(', ') || 'none'}` : ''}\n\n| | Check | Result | s |\n|---|---|---|---|\n` +
  items.map(i => `| ${icon[i.status]} | ${i.title} | ${(i.detail || '').split('\n')[0].replace(/\|/g, '\\|')} | ${i.secs ?? ''} |`).join('\n') + '\n\n' +
  items.filter(i => (i.detail || '').includes('\n')).map(i => `## ${i.title}\n\n\`\`\`\n${i.detail}\n\`\`\`\n`).join('\n'));
console.log(`\n${QUICK ? `quick check (${SCOPE.size} of ${Object.keys(S).length} screens changed)` : 'fidelity'}: ${fails.length ? `${fails.length} FAILING: ${fails.map(f => f.id).join(', ')}` : 'all automatic checks pass'} in ${secs} s → ${join(demo.out, QUICK ? 'quick.md' : 'fidelity.md')}`);
process.exit(fails.length ? 1 : 0);
