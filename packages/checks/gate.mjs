// The gate: the replica at every window size and density, light and dark, and over and over at the presenter's size
// (quiet rounds), as she presents it with the presenter keys alone. Runs side by side, one headless Chrome per job.
//   node checks/gate.mjs --demo <dir> [--url http://127.0.0.1:<port>/] [--jobs N] [--modes light,dark] [--rounds R]
//                        [--matrix stage | --sizes … --zooms …] [--expect <file>] [--out dir]
// Sizes: the demo's own window first (demo.json viewport, or --size), then --matrix/--sizes/--zooms (matrix.mjs; by
// default --matrix stage). One job per size and mode. --rounds R: R more runs at her size, light, shared out over the
// Chromes (20 over 4 is 5 each), each from a fresh load. --jobs: side by side (default: the cores less two, at most 4).
// Fail fast: when her own size fails, the jobs not yet started don't start.
// A replica with live apps (demo.json liveApps, started by its server): each job is a real Chrome at that size and
// density (an emulated density doesn't reach a cross-origin live frame). Each live app's key, then every step of its
// steps file: ⌥P for a step that types a prompt ({ type } with no frame), else ⌥N, waiting out d1.live.<app>. After
// each step, in the live app's frames: the frame's density, no sideways scroll, no tooltip with nothing hovered, text
// on its page, no dark page or controls, no stray Option character (˜ ´ ∑ …) in a field; a screenshot (size jobs). --expect:
// { "<app>": { "<step>": "regex" } }, text that must show (in any frame) within 150 s after that step. The player's
// errors at the end fail the job (demo.json liveApps.<app>.knownErrors aside).
// A replica without live apps: each job is the presenter walk's ⌥N path (walk.mjs --parts clicker) at that size.
// Writes <out>/report.json (every job, its problems, one line each) and report.txt (out: .out/gate, or
// $REPLICA_OUT/gate); screenshots in <out>/<size>-<mode>/. Exits 1 if any job failed or didn't run.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { matrixOf, sizeOf, specOf } from './matrix.mjs';
import { liveSet } from './live-set.mjs';
import { MOD } from './drive.mjs';
import { defaultJobs, gateJobs, runQueue } from './gate-lib.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
const URL0 = arg(args, '--url', demo.url);
const JOBS = +arg(args, '--jobs', defaultJobs(cpus().length));
const MODES = arg(args, '--modes', 'light,dark').split(',');
const ROUNDS = +arg(args, '--rounds', 0);
const OUT = arg(args, '--out', join(demo.out, 'gate'));
const EXPECT = args.includes('--expect') ? JSON.parse(readFileSync(arg(args, '--expect'), 'utf8')) : {};
const dpr = demo.cfg.viewport.dpr || 1;
const own = sizeOf(args, demo.cfg.viewport);
const same = (a, b) => a.width === b.width && a.height === b.height && a.dpr === b.dpr;
const SIZES = [own, ...(matrixOf(args, dpr) || matrixOf(['--matrix', 'stage'], dpr)).filter(s => !same(s, own))];
const flow = await bundleFlow(URL0);
const LIVE = [...await liveSet(URL0)].filter(a => (demo.cfg.liveApps || {})[a] && demo.cfg.liveApps[a].steps);
const KNOWN = Object.values(demo.cfg.liveApps || {}).flatMap(c => c.knownErrors || []);
const CHANNEL = process.env.REPLICA_CHROME_CHANNEL || 'chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stepsOf = app => { const s = JSON.parse(readFileSync(resolve(demo.dir, demo.cfg.liveApps[app].steps), 'utf8')); return Array.isArray(s) ? s : s.steps; };
const isPrompt = s => typeof s.type === 'string' && !s.frame;
const STRAY = /[˜´¨ˆπ∑®†¥øåß∂ƒ©˙∆˚¬≈ç√∫µΩ]/;
const dirOf = job => join(OUT, `${specOf(job.size).replace(/[^\w.@-]+/g, '_')}-${job.mode}`);
mkdirSync(OUT, { recursive: true });

// One live app's steps on a loaded replica: its key, then each step, checked after each. Returns problems.
async function liveApp(page, cdp, app, size, shots) {
  const problems = [], cfg = demo.cfg.liveApps[app], steps = stepsOf(app), expect = EXPECT[app] || {};
  const origins = [`http://127.0.0.1:${cfg.port}/`, `http://localhost:${cfg.port}/`];
  const isLive = f => origins.some(o => f.url().startsWith(o));
  const visible = async f => { const el = await f.frameElement().catch(() => null); return !!el && await el.isVisible().catch(() => false); };
  const key = (flow.apps.find(a => a.id === app) || {}).key;
  if (await page.evaluate(() => window.d1.state.active) !== app) await page.keyboard.press(`${MOD}Key${String(key).toUpperCase()}`);
  const up = await page.waitForFunction(a => window.d1.state.active === a && window.d1.live[a] && !window.d1.live[a].busy, app, { timeout: 90000 }).then(() => true, () => false);
  if (!up) return [`${app}: didn't come up`];
  for (let i = 0; i <= steps.length; i++) {
    if (i) {
      const s = steps[i - 1], at = await page.evaluate(a => window.d1.live[a].index, app);
      await page.keyboard.press(MOD + (isPrompt(s) ? 'KeyP' : 'KeyN'));
      const ok = await page.waitForFunction(([a, x]) => window.d1.live[a].index > x && !window.d1.live[a].busy, [app, at], { timeout: 150000 + (s.wait || 0) }).then(() => true, () => false);
      if (!ok) { problems.push(`${app} step ${i} (${isPrompt(s) ? '⌥P' : '⌥N'} ${JSON.stringify(s).slice(0, 60)}) didn't finish`); break; }
    }
    await page.mouse.move(size.width - 2, Math.round(size.height / 2)); await sleep(1200);
    if (expect[i]) {
      const re = new RegExp(expect[i], 'i'), t0 = Date.now(); let hit = false;
      while (!hit && Date.now() - t0 < 150000) {
        hit = re.test((await Promise.all(page.frames().map(f => f.evaluate(() => document.body ? document.body.innerText : '').catch(() => '')))).join('\n'));
        if (!hit) await sleep(2000);
      }
      if (!hit) problems.push(`${app} step ${i}: never showed /${expect[i]}/`);
    }
    const frames = [];
    for (const f of page.frames()) if (isLive(f) && await visible(f)) frames.push(f);
    if (!frames.length) { problems.push(`${app} step ${i}: no live frame`); break; }
    for (const f of frames) {
      const x = await f.evaluate(() => {
        const v = e => e.value !== undefined ? e.value : e.isContentEditable ? e.innerText : '';
        // The background in sRGB bytes, whatever space it's written in (oklch, color(), …): drawn on a pixel and read.
        const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = color => { px.clearRect(0, 0, 1, 1); px.fillStyle = color; px.fillRect(0, 0, 1, 1); return px.getImageData(0, 0, 1, 1).data; };
        let bg = 1;
        for (const e of [document.body, document.documentElement]) { const c = e && rgba(getComputedStyle(e).backgroundColor); if (c && c[3] > 128) { bg = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; break; } }
        const de = document.documentElement;
        return {
          u: location.host + location.pathname.slice(0, 30), w: innerWidth, dpr: devicePixelRatio, sx: de.scrollWidth, blank: !document.body || !document.body.innerText.trim(),
          tips: [...document.querySelectorAll('[role=tooltip]')].filter(e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && +cs.opacity > 0.1; }).map(e => e.textContent.trim().slice(0, 40)),
          dark: matchMedia('(prefers-color-scheme: dark)').matches, root: getComputedStyle(de).colorScheme, theme: de.getAttribute('data-theme') || de.getAttribute('data-color-mode') || '', bg,
          darkCtl: [...document.querySelectorAll('input,select,textarea,button,progress,meter')].filter(e => /dark/.test(getComputedStyle(e).colorScheme) && !/only light/.test(getComputedStyle(e).colorScheme)).map(e => e.type || e.tagName).slice(0, 5),
          fields: [...document.querySelectorAll('input,textarea,[contenteditable=""],[contenteditable=true]')].map(v).filter(Boolean).map(t => t.slice(0, 200)),
        };
      }).catch(e => ({ err: e.message.split('\n')[0].slice(0, 80) }));
      const at = `${app} step ${i}: ${x.u || f.url().slice(0, 40)}`;
      if (x.err) { problems.push(`${at}: ${x.err}`); continue; }
      if (Math.abs(x.dpr - size.dpr) > 0.05) problems.push(`${at}: density ${x.dpr}, want ${size.dpr}`);
      if (x.sx > x.w + 1) problems.push(`${at}: scrolls sideways (${x.sx} > ${x.w})`);
      if (x.blank && !isLive(f.parentFrame())) problems.push(`${at}: blank`);
      for (const t of x.tips) problems.push(`${at}: tooltip with nothing hovered: "${t}"`);
      if (x.dark && x.darkCtl.length) problems.push(`${at}: dark controls ${x.darkCtl.join(',')}`);
      if (/dark/.test(x.theme) || x.bg < 0.35) problems.push(`${at}: dark page (theme ${x.theme || '-'}, background ${x.bg.toFixed(2)})`);
      if (x.dark && /dark/.test(x.root) && !/only light/.test(x.root)) problems.push(`${at}: page scheme ${x.root}`);
      for (const t of x.fields) if (STRAY.test(t)) problems.push(`${at}: stray character in a field: "${t.slice(0, 60)}"`);
    }
    if (shots) writeFileSync(join(shots, `${app}-step-${String(i).padStart(2, '0')}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }
  return problems;
}

// A job on a replica with live apps: a real Chrome at the size's density, its window fitted so the page is the size.
async function liveJob(job) {
  const s = job.size, shots = job.kind === 'size' ? dirOf(job) : null, rounds = [];
  if (shots) mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ channel: CHANNEL, headless: true, args: [`--force-device-scale-factor=${s.dpr}`, `--window-size=${s.width},${s.height}`] });
  try {
    const ctx = await browser.newContext({ viewport: null, colorScheme: job.mode === 'dark' ? 'dark' : 'light' });
    const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page);
    await page.goto('about:blank');
    const [iw, ih] = await page.evaluate(() => [innerWidth, innerHeight]);
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: bounds.width + s.width - iw, height: bounds.height + s.height - ih } });
    for (let r = 0; r < (job.rounds || 1); r++) {
      const problems = [];
      try {
        await page.goto(URL0);
        await page.waitForFunction(() => window.d1 && window.d1.state.active, null, { timeout: 90000 });
        await page.evaluate(() => window.d1.idle());
        for (const app of LIVE) problems.push(...await liveApp(page, cdp, app, s, shots));
        const errs = (await page.evaluate(() => window.d1.errors.map(String))).filter(e => !KNOWN.some(k => e.includes(k)));
        if (errs.length) problems.push(`${errs.length} player error(s): ${errs[0].slice(0, 100)}`);
      } catch (e) { problems.push('run: ' + e.message.split('\n')[0]); }
      rounds.push(problems);
    }
  } finally { await browser.close().catch(() => {}); }
  return rounds;
}

// A job on a replica without live apps: the walk's ⌥N path at the size, once per round.
async function walkJob(job) {
  const rounds = [];
  for (let r = 0; r < (job.rounds || 1); r++) {
    const out = join(dirOf(job), job.kind === 'rounds' ? `round-${job.shard}-${r}` : 'walk');
    rmSync(out, { recursive: true, force: true });
    const a = [fileURLToPath(new URL('walk.mjs', import.meta.url)), '--demo', demo.dir, '--url', URL0, '--size', specOf(job.size), '--parts', 'clicker', '--jobs', '1', '--out', out, ...(job.mode === 'dark' ? ['--dark'] : [])];
    const log = await new Promise(res => { const p = spawn(process.execPath, a, { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', () => res(o)); });
    let rep = null; try { rep = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')); } catch (e) { /* the walk didn't finish */ }
    rounds.push(!rep ? ['walk: ' + (log.trim().split('\n').pop() || 'no report')] : rep.pass ? [] : rep.failures.map(f => f.line || `${f.state}: ${f.what}`));
  }
  return rounds;
}

const T0 = Date.now();
const list = gateJobs(SIZES, MODES, ROUNDS, JOBS);
console.log(`gate: ${SIZES.length} sizes × ${MODES.join(' and ')}${ROUNDS ? `, ${ROUNDS} quiet rounds` : ''}; ${list.length} jobs, ${JOBS} at a time; ${LIVE.length ? `live: ${LIVE.join(', ')}` : 'the ⌥N path'}`);
const rows = await runQueue(list, JOBS, async job => {
  const t0 = Date.now();
  const rounds = await (LIVE.length ? liveJob(job) : walkJob(job)).catch(e => [['run: ' + e.message.split('\n')[0]]]);
  const problems = [...new Set(rounds.flatMap((p, r) => job.kind === 'rounds' ? p.map(x => `round ${r + 1}: ${x}`) : p))];
  const row = { kind: job.kind, size: specOf(job.size), label: `${job.size.label} (${job.size.width}×${job.size.height} @${job.size.dpr})`, mode: job.mode, ...(job.rounds ? { rounds: job.rounds, clean: rounds.filter(p => !p.length).length } : {}), pass: !problems.length, problems, secs: Math.round((Date.now() - t0) / 1000) };
  row.line = `${job.kind === 'rounds' ? `quiet rounds ${row.clean}/${row.rounds} clean at ` : ''}${row.label} ${row.mode}: ${row.pass ? 'pass' : `FAIL ${problems.slice(0, 3).join(' | ')}`} (${row.secs}s)`;
  console.log(row.line);
  return row;
});
for (const r of rows) if (r.skipped) { r.kind = r.kind || 'size'; r.size = specOf(r.size); r.pass = false; r.problems = []; r.line = `${r.size} ${r.mode}${r.rounds ? ` (${r.rounds} quiet rounds)` : ''}: not run (her own size failed)`; }
const q = rows.filter(r => r.kind === 'rounds' && !r.skipped);
const summary = [
  ...rows.filter(r => r.kind === 'size').map(r => r.line),
  ...(ROUNDS ? [`quiet rounds: ${q.reduce((n, r) => n + r.clean, 0)}/${ROUNDS} clean${q.some(r => !r.pass) ? `: ${q.flatMap(r => r.problems).slice(0, 3).join(' | ')}` : ''}`] : []),
];
const pass = rows.every(r => r.pass);
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ demo: demo.name, url: URL0, jobs: JOBS, live: LIVE, secs: Math.round((Date.now() - T0) / 1000), pass, summary, rows }, null, 1));
writeFileSync(join(OUT, 'report.txt'), summary.join('\n') + '\n');
console.log(`\n${summary.join('\n')}\n${pass ? `gate: all ${rows.length} jobs passed` : `gate: ${rows.filter(r => !r.pass).length}/${rows.length} jobs failed`} (${OUT})`);
process.exit(pass ? 0 : 1);
