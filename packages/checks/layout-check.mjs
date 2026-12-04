// Layout check: every screen at every window size, density and browser zoom (matrix.mjs), and a window resized
// mid-demo, as when her laptop is plugged into the venue's display. Fails on any size where a card, a frame, a table
// cell or a dialog is cut short, the page scrolls sideways, the app's frame doesn't fill the window, or a popup is off
// the window or away from its control (layout-lib.mjs). Clips a screen also has at its recorded size are the app's own.
//   node checks/layout-check.mjs --demo <dir> [--url …] [--matrix stage | --sizes … --zooms …] [--apps a,b | --skip-apps a]
//     [--states id,…] [--speed n] [--no-resize] [--steps 3] [--shot-each state=selector] [--jobs n]
// ⌥N arrival (on unless --no-arrive): at each size, the path from a cold load with ⌥N alone, each screen checked as
// above and against the same screen opened directly (the width band it shows must match).
// Live resize (on unless --no-resize): one page, from the cold start with ⌥N alone, at her laptop size
// (1454×674 at 110%); every few steps the window becomes another display (1920×1080 and 3840×2160, 1x and 2x, full
// screen) and back, with a popup open across the switch where the screen has one. After each switch, the screen and
// the next steps are checked as above, and every large box (cards, the map, tables, the composer) against the same
// screen opened fresh at that size: a box that kept its old size didn't reflow.
// Exemptions (demo.json layout.exempt, each with a reason): { state, reason } skips that screen (a silent one nothing
// reaches); { state?, kind?, what?, sizes?, reason } lists matching problems as exempt instead of failing (what: a substring,
// e.g. a carousel's hidden card). sizes: CSS viewports ("756x491") or size specs the entry holds at; else every size.
// Writes .out/layout/report.json, the per-size table (table.md), and with --shot-each a picture of each matching
// element on that screen at each size (shots/<size>/).
import { liveSet } from './live-set.mjs';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { matrixOf, parseSize, contextFor, resizePage, specOf, sizeTable, PRESETS } from './matrix.mjs';
import { scanExpr, layoutProblems, boxesOf, reflowProblems } from './layout-lib.mjs';
import { offBoxes, describeOff } from './popover-place.mjs';
import { scanPopups, popupOff } from './walk-lib.mjs';
import { MOD } from './drive.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
const URL0 = arg(args, '--url', demo.url);
// --speed: the replica's clock runs faster (the resize's ⌥N steps play sooner).
const SPEED = +arg(args, '--speed', 1);
const URLS = (u => { if (SPEED > 1) u.searchParams.set('speed', String(SPEED)); return u.href; })(new globalThis.URL(URL0));
const VP = demo.cfg.viewport;
const JOBS = +arg(args, '--jobs', Math.max(2, Math.min(4, cpus().length - 2)));
const STEPS = +arg(args, '--steps', 3);
const OUT = join(demo.out, 'layout');
const APPS = (arg(args, '--apps', '') || '').split(',').filter(Boolean);
const SKIP = (arg(args, '--skip-apps', '') || '').split(',').filter(Boolean);
const STATES = (arg(args, '--states', '') || '').split(',').filter(Boolean);
const SHOTS = args.flatMap((a, i) => a === '--shot-each' ? [args[i + 1]] : []).map(s => { const k = s.indexOf('='); return { state: s.slice(0, k), sel: s.slice(k + 1) }; });
const sizes = matrixOf(args, VP.dpr || 1) || matrixOf(['--matrix', 'stage'], VP.dpr || 1);
const base = { label: `${VP.width}×${VP.height} (recorded)`, width: VP.width, height: VP.height, dpr: VP.dpr || 1, zoom: 1 };
const flow = await bundleFlow(URL0);
// A live app runs its real frontend; its recorded screens aren't shown, so they aren't checked here (live-set.mjs).
const LIVE = await liveSet(URL0);
const S = flow.states;
const EXEMPT = ((demo.cfg.layout || {}).exempt || []).filter(e => e && (e.state || e.kind || e.what));
const skipped = new Set(EXEMPT.filter(e => e.state && !e.kind && !e.what && !e.sizes).map(e => e.state));
// A screen's id as a file name: one name, nothing that leaves the report folder (the ids come from the served manifest).
const fileId = id => String(id).replace(/[^\w.-]+/g, '_').replace(/^\.+/, '_');
const sizeKey = v => String(v || '').replace(/×/g, 'x').replace(/\s+/g, '');
const exemptWhy = (p, r) => { for (const e of EXEMPT) { if (e.state && e.state !== p.state) continue; if (e.sizes && r && !e.sizes.map(sizeKey).some(z => z === sizeKey(r.viewport) || z === sizeKey(r.spec))) continue; if (e.kind && e.kind !== p.kind) continue; if (e.what && !String(p.what || '').includes(e.what)) continue; return e.reason || 'listed in demo.json layout.exempt'; } return null; };
const sortOut = r => { const keep = []; r.exempt = r.exempt || []; for (const p of r.problems) { const why = exemptWhy(p, r); if (why) r.exempt.push({ ...p, exempt: why }); else keep.push(p); } r.problems = keep; };
const wanted = id => S[id] && S[id].app && !S[id].fallback && !LIVE.has(S[id].app) && !skipped.has(id) && (!APPS.length || APPS.includes(S[id].app)) && !SKIP.includes(S[id].app);
const visit = (STATES.length ? STATES : Object.keys(S)).filter(wanted);
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
const errors = [];
async function openAt(size) {
  const page = await (await b.newContext(contextFor(size))).newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URLS); await page.waitForFunction(() => window.d1 && window.d1.state.active, null, { timeout: 60000 });
  return page;
}
// Settled: the player idle, then the apps' CSS transitions run out (a nav collapsing as the window narrows was measured
// part way and read as a box that didn't reflow).
const settle = page => page.evaluate(() => Promise.race([
  window.d1.idle().then(() => Promise.all(Object.keys(window.d1.state.states).flatMap(a => { const d = window.d1.doc(a); return d && d.getAnimations ? d.getAnimations().filter(x => x.constructor.name === 'CSSTransition').map(x => x.finished.catch(() => {})) : []; }))),
  new Promise(r => setTimeout(r, 20000)),
]));
async function arrive(page, id) {
  await page.evaluate(([a, s]) => window.d1.go(a, s), [S[id].app, id]); await settle(page);
  const vp = await page.evaluate(() => [innerWidth, innerHeight]);
  await page.mouse.move(vp[0] - 2, Math.round(vp[1] / 2)); await settle(page);
}
// One screen's problems: the layout, and the popups the screen has open against their controls.
async function problemsOn(page, id, baseScan) {
  const app = S[id].app;
  const scan = await page.evaluate(scanExpr(app));
  const probs = layoutProblems(scan, baseScan);
  const pops = await page.evaluate(a => window.d1.popovers(a), app).catch(() => []);
  for (const o of offBoxes(pops)) probs.push({ kind: 'popup', what: describeOff(o) });
  return { scan, probs };
}

// 1. The recorded size: what each screen clips of its own accord.
const baseScans = {};
async function pass(size, label, ids, onScreen) {
  const n = Math.max(1, Math.min(JOBS, ids.length)), parts = Array.from({ length: n }, () => []);
  ids.forEach((id, i) => parts[i % n].push(id));
  await Promise.all(parts.map(async list => {
    const page = await openAt(size);
    try { for (const id of list) { try { await arrive(page, id); await onScreen(page, id); } catch (e) { errors.push(`${label} ${id}: ${e.message.split('\n')[0]}`); } } }
    finally { await page.context().close(); }
  }));
}
await pass(base, 'recorded', visit, async (page, id) => { baseScans[id] = await page.evaluate(scanExpr(S[id].app)); });

// 2. Each size: every screen, opened at it.
const rows = [];
// ⌥N arrival (on unless --no-arrive): at this size, from a cold load with ⌥0 and ⌥N alone, as she presents. Each
// screen she arrives at is checked as above, and must show what opening it directly at this size shows (a screen
// reached by a step can't keep a capture that only fits another width).
const ARRIVE = !args.includes('--no-arrive');
// Which width band a screen shows ('v175-…' captures are the narrow ones; none is the recorded width), and whether it's
// another screen's band. A part from another screen at the recorded width (a drawer kept by a step) is the app's own.
const bandOf = snap => (/^(v\d+)-/.exec(snap || '') || [, 'recorded'])[1];
const bandOff = (shown, want) => bandOf(shown) !== bandOf(want) || (bandOf(shown) !== 'recorded' && shown !== want);
// How much of two screenshots differs (0..1), compared in a blank page at a quarter scale; a channel off by more
// than 48 counts. Small (a focus line, a chart's tick spacing) stays under PIXEL_MAX; a picture drawn wrong doesn't.
const PIXEL_MAX = +arg(args, '--pixel-max', 0.02);
let cmpPage = null;
// Screenshots through CDP: Playwright's page.screenshot resets a CDP size override (the live switch), so it would undo
// the very size being checked.
const cdpFor = new WeakMap();
async function shot(page, path) {
  let c = cdpFor.get(page); if (!c) { c = await page.context().newCDPSession(page); cdpFor.set(page, c); }
  const buf = Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  if (path) writeFileSync(path, buf);
  return buf;
}
// The mouse parks where nothing is (the window's right edge, half way down): a corner can sit on a real control and
// show its tooltip, which is the replica working, not a fault.
const park = async p => { const [w, h] = await p.evaluate(() => [innerWidth, innerHeight]); await p.mouse.move(w - 2, Math.round(h / 2)); };
// Tooltips or hover cards showing with nothing hovered (a hover kept in a capture, or left from a step).
const strayTips = (p, app) => p.evaluate(a => { const d = window.d1.doc(a); if (!d) return [];
  return [...d.querySelectorAll('[role=tooltip]')].filter(e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && +cs.opacity > 0.1 && cs.display !== 'none'; }).map(e => (e.textContent || '').trim().slice(0, 50)); }, app).catch(() => []);
const sigExpr = () => { const s = window.d1.state, a = s.active, l = (window.d1.live || {})[a]; return l ? `${a}#${l.index}` : `${a}:${s.states[a]}`; };
async function pixelDiff(shotA, shotB) {
  if (!cmpPage) cmpPage = await (await b.newContext()).newPage();
  return cmpPage.evaluate(async ([x, y]) => {
    const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + src; });
    const [A, B] = await Promise.all([load(x), load(y)]);
    const w = Math.max(1, Math.round(A.width / 4)), h = Math.max(1, Math.round(A.height / 4));
    const px = img => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
    const p = px(A), q = px(B); let off = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 48 || Math.abs(p[i + 1] - q[i + 1]) > 48 || Math.abs(p[i + 2] - q[i + 2]) > 48) off++;
    return off / (w * h);
  }, [shotA.toString('base64'), shotB.toString('base64')]);
}
async function arrivePass(size, row, direct) {
  const page = await openAt(size), dpage = await openAt(size);
  try {
    await page.keyboard.press(MOD + 'Digit0'); await settle(page);
    const key = async () => { const st = await page.evaluate(() => ({ s: window.d1.state, l: window.d1.live || {} })); const a = st.s.active; return { a, id: st.s.states[a], live: st.l[a] }; };
    const seen = new Set(); let still = 0, last = await page.evaluate(sigExpr);
    const cap = (flow.path || []).length + 40; // presses: the path plus a live app's steps
    for (let i = 0; i < cap && still < 3; i++) {
      await page.keyboard.press(MOD + 'KeyN');
      // The step lands when the front app's screen (or a live app's step) changes; a press at the end changes nothing.
      await page.waitForFunction(`(${sigExpr})() !== ${JSON.stringify(last)}`, null, { timeout: 10000, polling: 100 }).catch(() => {});
      await settle(page);
      let k = await key();
      if (k.live) { await page.waitForFunction(a => !(window.d1.live || {})[a] || !window.d1.live[a].busy, k.a, { timeout: 180000, polling: 200 }).catch(() => {}); k = await key(); }
      const sig = k.live ? `${k.a}#${k.live.index}` : `${k.a}:${k.id}`;
      if (sig === last) { still++; continue; } still = 0; last = sig;
      if (k.live || !wanted(k.id) || seen.has(k.id)) continue;
      // The screen and the capture it shows, read together once it settles (a screen that moves on by itself between
      // two reads would pair one screen with the next one's capture).
      await settle(page);
      const now = await page.evaluate(() => { const s = window.d1.state, a = s.active; return { id: s.states[a], shown: window.d1.shownSnap(a) }; });
      if (now.id !== k.id) { last = `${k.a}:${now.id}`; continue; }
      seen.add(k.id);
      const { probs } = await problemsOn(page, k.id, baseScans[k.id]);
      const shown = now.shown;
      if (k.id in direct && bandOff(shown, direct[k.id])) probs.push({ kind: 'arrival', what: `reached by ⌥N it shows ${shown}; opened directly at this size it shows ${direct[k.id]}` });
      // And it looks the same: the screen she arrived at, against the same screen opened directly, both settled.
      await park(page); await page.waitForTimeout(1500); await settle(page);
      for (const t of await strayTips(page, S[k.id].app)) probs.push({ kind: 'popup', what: `a tooltip shows with nothing hovered: "${t}"` });
      await arrive(dpage, k.id); await park(dpage); await dpage.waitForTimeout(1500); await settle(dpage);
      const diff = await pixelDiff(await shot(page), await shot(dpage));
      if (diff > PIXEL_MAX) {
        const dir = join(OUT, 'arrival', specOf(size).replace(/[^\w.@*-]+/g, '_')); mkdirSync(dir, { recursive: true });
        await shot(page, join(dir, `${fileId(k.id)}-arrived.png`)); await shot(dpage, join(dir, `${fileId(k.id)}-direct.png`));
        probs.push({ kind: 'arrival', what: `reached by ⌥N it looks ${Math.round(diff * 100)}% different from opening it directly (arrival/${specOf(size)}/${k.id}-*.png)` });
      }
      for (const p of probs) row.problems.push({ state: k.id, when: '⌥N arrival', ...p });
    }
    row.arrived = seen.size;
  } catch (e) { errors.push(`${size.label} ⌥N arrival: ${e.message.split('\n')[0]}`); }
  finally { await page.context().close(); await dpage.context().close(); }
}
async function shotsAt(page, size) {
  for (const sh of SHOTS) {
    if (!S[sh.state]) continue;
    await arrive(page, sh.state);
    const n = await page.evaluate(([a, sel]) => window.d1.doc(a).querySelectorAll(sel).length, [S[sh.state].app, sh.sel]);
    const dir = join(OUT, 'shots', specOf(size).replace(/[^\w.@*-]+/g, '_')); mkdirSync(dir, { recursive: true });
    for (let i = 0; i < n; i++) {
      await page.evaluate(([a, sel, i]) => window.d1.doc(a).querySelectorAll(sel)[i].scrollIntoView({ block: 'center' }), [S[sh.state].app, sh.sel, i]);
      await settle(page);
      await page.screenshot({ path: join(dir, `${sh.state}-${i + 1}.png`), scale: 'css' });
    }
  }
}
for (const size of sizes) {
  const row = { label: size.label, spec: specOf(size), viewport: `${size.width}×${size.height}`, dpr: size.dpr, screens: 0, problems: [] };
  const direct = {};
  await pass(size, size.label, visit, async (page, id) => {
    row.screens++;
    direct[id] = await page.evaluate(a => window.d1.shownSnap(a), S[id].app);
    const { probs } = await problemsOn(page, id, baseScans[id]);
    for (const p of probs) row.problems.push({ state: id, ...p });
  });
  if (ARRIVE) await arrivePass(size, row, direct);
  if (SHOTS.length) { const page = await openAt(size); try { await shotsAt(page, size); } finally { await page.context().close(); } }
  rows.push(row);
  console.log(`${size.label} (${row.viewport} CSS px, DPR ${size.dpr}): ${row.screens} screens, ${row.problems.length ? row.problems.length + ' problems' : 'ok'}`);
}

// 3. Live resize: the laptop, then the venue's displays, then back, in one page, as she presents.
const live = [];
if (!args.includes('--no-resize')) {
  const laptop = parseSize('1454x674@1.1', VP.dpr || 1);
  const seq = ['d1920x1080*1', 'd1920x1080*2', 'd3840x2160*1', 'd3840x2160*2'].flatMap(s => [parseSize(s, VP.dpr || 1), laptop]);
  const fresh = new Map();
  const freshPage = async (size, id) => {
    const k = specOf(size);
    if (!fresh.has(k)) fresh.set(k, await openAt(size));
    const p = fresh.get(k); await arrive(p, id);
    return p;
  };
  const freshScan = async (size, id) => (await freshPage(size, id)).evaluate(boxesOf, S[id].app);
  const page = await openAt(laptop);
  const now = async () => { const st = await page.evaluate(() => window.d1.state); return st.states[st.active]; };
  const want = (flow.path || []).filter(s => s.checkpoint).map(s => s.checkpoint);
  let row = { label: `live: start at ${laptop.label}`, spec: 'live', viewport: `${laptop.width}×${laptop.height}`, dpr: laptop.dpr, screens: 0, problems: [] };
  live.push(row);
  const check = async (why) => {
    const id = await now();
    if (!id || !wanted(id)) return;
    row.screens++;
    const size = row.size || laptop;
    const measure = async () => {
      const { probs } = await problemsOn(page, id, baseScans[id]);
      if (row.from) {
        const mine = await page.evaluate(boxesOf, S[id].app);
        probs.push(...reflowProblems(mine, await freshScan(size, id), await freshScan(row.from, id)));
        const shown = await page.evaluate(a => window.d1.shownSnap(a), S[id].app);
        const want = await (await freshPage(size, id)).evaluate(a => window.d1.shownSnap(a), S[id].app);
        if (bandOff(shown, want)) probs.push({ kind: 'arrival', what: `after the switch it shows ${shown}; opened directly at this size it shows ${want}` });
        // And it looks the same as the screen opened directly at this size, both settled.
        await park(page); await page.waitForTimeout(1500); await settle(page);
        for (const t of await strayTips(page, S[id].app)) probs.push({ kind: 'popup', what: `a tooltip shows with nothing hovered: "${t}"` });
        const fp = await freshPage(size, id); await park(fp); await fp.waitForTimeout(1500); await settle(fp);
        const diff = await pixelDiff(await shot(page), await shot(fp));
        if (diff > PIXEL_MAX) {
          const dir = join(OUT, 'arrival', 'live-' + specOf(size).replace(/[^\w.@*-]+/g, '_')); mkdirSync(dir, { recursive: true });
          await shot(page, join(dir, `${fileId(id)}-arrived.png`)); await shot(fp, join(dir, `${fileId(id)}-direct.png`));
          probs.push({ kind: 'arrival', what: `after the switch it looks ${Math.round(diff * 100)}% different from opening it directly (arrival/live-${specOf(size)}/${id}-*.png)` });
        }
      }
      return probs;
    };
    let probs = await measure();
    // After a switch, a capture swap (a zoom band) can land after the player goes idle: measure once more before failing.
    if (probs.length && row.from) { await page.waitForTimeout(1000); await settle(page); probs = await measure(); }
    for (const p of probs) row.problems.push({ state: id, when: why, ...p });
  };
  // A dropdown on the screen, opened, so the switch happens with it open.
  const openOne = async () => {
    const id = await now(); if (!id || !wanted(id)) return null;
    const t = await page.evaluate(a => {
      const d = window.d1.doc(a);
      for (const e of d.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"]):not([disabled])')) {
        const r = e.getBoundingClientRect(); if (r.width < 6 || r.height < 6 || r.y < 0 || r.y > innerHeight || r.x > innerWidth) continue;
        const hit = d.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!hit || !e.contains(hit)) continue;
        e.setAttribute('data-layout-trigger', '1');
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: (e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 30) };
      }
      return null;
    }, S[id].app);
    if (!t) return null;
    const before = new Set((await page.evaluate(scanPopups, S[id].app)).map(p => p.text));
    await page.mouse.move(t.x, t.y, { steps: 2 }); await page.mouse.click(t.x, t.y); await settle(page);
    const opened = (await page.evaluate(scanPopups, S[id].app)).filter(p => !before.has(p.text));
    return opened.length ? { ...t, id, popup: opened[0].text } : (await page.keyboard.press('Escape'), await settle(page), null);
  };
  const popupAfter = async (o) => {
    const app = S[o.id].app;
    const ctl = await page.evaluate(a => { const e = window.d1.doc(a).querySelector('[data-layout-trigger]'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, app);
    const pop = (await page.evaluate(scanPopups, app)).find(p => p.text === o.popup);
    const vp = await page.evaluate(() => [innerWidth, innerHeight]);
    const what = !ctl ? null : !pop ? `"${o.popup}" (from "${o.text}") closed with the switch` : popupOff(ctl, pop, vp[0], vp[1], 16);
    if (what) row.problems.push({ state: o.id, when: 'popup open across the switch', kind: 'popup', what: `"${o.text}" → ${what}` });
    await page.keyboard.press('Escape'); await settle(page);
    await page.evaluate(a => { const e = window.d1.doc(a).querySelector('[data-layout-trigger]'); if (e) e.removeAttribute('data-layout-trigger'); }, app);
  };
  try {
    await page.keyboard.press(MOD + 'Digit0'); await settle(page);
    let k = 0, si = 0;
    await check('cold start');
    while (k < want.length) {
      for (let i = 0; i < STEPS && k < want.length; i++, k++) {
        const before = await page.evaluate(sigExpr);
        await page.keyboard.press(MOD + 'KeyN');
        // The press lands when the screen changes (waiting for the path's screen to show would pass at once on a revisit).
        await page.waitForFunction(`(${sigExpr})() !== ${JSON.stringify(before)}`, null, { timeout: 10000, polling: 100 }).catch(() => {});
        await page.waitForFunction(w => Object.values(window.d1.state.states).includes(w), want[k], { timeout: 15000, polling: 100 }).catch(() => {});
        await settle(page);
        await settle(page); await check(`⌥N ${k + 1}`);
      }
      if (k >= want.length) break;
      const from = (live[live.length - 1].size) || laptop, to = seq[si++ % seq.length];
      const o = await openOne();
      await resizePage(page, to); await settle(page);
      row = { label: `live: → ${to.label}`, spec: 'live', viewport: `${to.width}×${to.height}`, dpr: to.dpr, size: to, from, screens: 0, problems: [] };
      live.push(row);
      if (o) await popupAfter(o);
      await check('just after the switch');
    }
  } finally {
    await page.context().close();
    for (const p of fresh.values()) await p.context().close().catch(() => {});
  }
  // Rows per size: the switches to the same size together.
  const merged = [];
  for (const r of live) { const m = merged.find(x => x.label === r.label); if (m) { m.screens += r.screens; m.problems.push(...r.problems); } else merged.push({ ...r, size: undefined, from: undefined }); }
  live.length = 0; live.push(...merged);
  for (const r of live) console.log(`${r.label}: ${r.screens} screens checked after it, ${r.problems.length ? r.problems.length + ' problems' : 'ok'}`);
}
await b.close();

const all = [...rows, ...live];
all.forEach(sortOut);
const nExempt = all.reduce((n, r) => n + r.exempt.length, 0);
const kinds = ['clipped', 'overflow', 'stage', 'popup', 'reflow', 'arrival'];
const table = sizeTable(all.map(r => ({ label: `${r.label} (${r.viewport} @${r.dpr})`, cells: [r.screens, ...kinds.map(k => r.problems.filter(p => p.kind === k).length), r.problems.length ? 'fail' : 'pass'] })), ['Screens', ...kinds, 'Result']);
const failed = all.filter(r => r.problems.length);
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ pass: !failed.length && !errors.length, sizes: rows, live, errors, skipped: [...skipped], presets: PRESETS }, null, 1));
writeFileSync(join(OUT, 'table.md'), table + '\n');
console.log('\n' + table);
if (skipped.size || nExempt) console.log(`\nExempt (demo.json layout.exempt, not failed): ${skipped.size} screen(s) skipped${skipped.size ? ` (${[...skipped].join(', ')})` : ''}, ${nExempt} problem(s) listed in report.json`);
for (const r of failed) {
  console.log(`\n${r.label}:`);
  const seen = new Set();
  for (const p of r.problems) { const k = p.state + p.what; if (seen.has(k)) continue; seen.add(k); if (seen.size > 12) { console.log(`  … ${r.problems.length - 12} more (report.json)`); break; } console.log(`  ${p.state}${p.when ? ` (${p.when})` : ''}: ${p.kind}: ${p.what}`); }
}
if (errors.length) console.log(`\n${errors.length} errors:\n  ` + errors.slice(0, 10).join('\n  '));
process.exit(failed.length || errors.length ? 1 : 0);
