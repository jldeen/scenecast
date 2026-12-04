// The presenter walk: the replica used the way a presenter uses it, with the real mouse and keyboard only (Playwright
// mouse clicks at a control's middle, typing, Enter, the presenter keys). The other checks drive the recorded
// transitions; this one finds what they can't: a New button or a composer that does nothing on a screen the path
// never typed on, a row that goes nowhere, a Send that doesn't send, a trace she can't get out of.
//   node checks/walk.mjs --demo <dir> [--url http://127.0.0.1:<port>/] [--speed 10] [--jobs N] [--out dir]
//                        [--parts walk,reach,exits,composer] [--all] [--states id,id] [--cap 30 | --no-cap] [--dark]
// Four parts, side by side in --jobs pages of headless Chrome at the demo's viewport, on the replica's ?speed= clock:
//   walk      From a cold load, the whole talk track (flow.path) as she does it: the app's ⌥ key to switch apps, a
//             click on the step's control, the scripted text typed (⌥P where the path uses it), Enter. After each
//             step the replica must be on the step's checkpoint, with no errors. After a miss, a beat key that puts
//             the app back on the expected screen (⌥0–9) is pressed, as she would; with none, the app's next steps
//             are counted as skipped until one lands again.
//   reach     Every visible control (links, buttons, tabs, tree and menu items, list rows, nav items) on each screen,
//             clicked with the mouse from a fresh arrival there. Each must go to a recorded screen, open or close a
//             recorded menu or pane, or change the page; anything else is a dead click. A menu or popup a click opens
//             must sit against the control, on screen, on the side it says (walk-lib popupOff). The player draws nothing
//             for a click it has no recording of (on stage anything drawn would give it away), so a silent click
//             is dead; a player that counts them (window.d1.misses) is believed, and so is its dry run (d1.clickAt):
//             a control for the screen already showing, a zoom button or a disabled control is inert, not dead.
//             Dead clicks fail on the path's screens and the ones its recorded clicks reach; on others (--all) they're listed. Disabled, inert,
//             covered and window title-bar controls are skipped; --cap clicks at most N per screen (the rest are
//             reported as capped).
//   exits     Every screen she opened (a menu, dialog, drawer, a screen with its own Escape, a detail page with a
//             breadcrumb a click leads to), from a fresh arrival: Escape, a click outside (menus), each close and
//             back control, the breadcrumb. One must work, and every close and back must. The player has no
//             browser history, so there's no browser back to try.
//   composer  Each field the path types into and sends from, reached each way she can reach it: its app key from a
//             cold start, the New control there, and coming back from another app after the path's steps up to the
//             typing. The scripted text typed, the box holding exactly it, then Send clicked (or Enter): the replica
//             must reach the screen the path's send reached.
// Screens are reached for reach and exits with d1.go (a fresh arrival, the same every time); every action checked
// is real input. d1 is otherwise only read.
// --states limits reach and exits to those screens; --all takes every screen. Writes <out>/report.json and report.md
// (out: .out/walk, or $REPLICA_OUT/walk). Exits 1 on any failure.
import { liveSet } from './live-set.mjs';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { perSizeMain, sizeOf, contextFor } from './matrix.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { MOD, idle, locate } from './drive.mjs';
import { CONTROL_SEL, scanControls, scanOpen, scanPopups, popupOff, pickControls, classify, failScope, isOpened, exitsFor, composerFields, likelyDead, label, matcherName } from './walk-lib.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
// --sizes, --zooms, --matrix: the walk once per window size (matrix.mjs); --size: this run's.
await perSizeMain(fileURLToPath(import.meta.url), args, demo, 'walk');
const URL0 = arg(args, '--url', demo.url);
// A live app runs its real frontend; its recorded screens aren't shown, so they aren't walked here (live-set.mjs).
const LIVE = await liveSet(URL0);
const SPEED = +arg(args, '--speed', 10);
const JOBS = +arg(args, '--jobs', Math.max(2, Math.min(6, cpus().length - 2)));
const CAP = args.includes('--no-cap') ? 0 : +arg(args, '--cap', 30);
const PARTS = new Set(String(arg(args, '--parts', 'walk,clicker,reach,exits,composer')).split(','));
const OUT = arg(args, '--out', join(demo.out, 'walk'));
const STATES = (arg(args, '--states', '') || '').split(',').filter(Boolean);
const VP = sizeOf(args, demo.cfg.viewport), SIZED = args.includes('--size');
const fileBase = new globalThis.URL(URL0).protocol === 'file:' ? new globalThis.URL('.', URL0).href : null;
const URL = (u => { if (SPEED > 1) u.searchParams.set('speed', String(SPEED)); return u.href; })(new globalThis.URL(URL0));
const flow = await bundleFlow(URL0);
const S = flow.states;
const T0 = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A rest on the control before the click (its hover showing, as when she clicks), and one after it.
const REST = SPEED > 1 ? 40 : 600, AFTER = SPEED > 1 ? 60 : 400;
const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const keyOf = app => (flow.apps.find(a => a.id === app) || {}).key;
const failures = [], listed = [], exempt = [];
// Exempt dead clicks (listed in the report, never failed): a row of a list the scripted path doesn't click (run rows,
// evaluation lists: the talk track never opens them), unless demo.json walk.exemptRows is false; plus demo.json
// walk.exempt [{ role?, name?, nameStarts?, state?, reason }]. Nav, tabs, buttons and the path's own clicks still gate.
const WALKCFG = (demo.cfg && demo.cfg.walk) || {};
const pathNames = new Set((flow.path || []).filter(s => s.click).map(s => norm(s.click.text || s.click.textStarts || matcherName(s.click)).toLowerCase()));
const onPath = c => { const n = norm(c.name || '').toLowerCase(); return n && [...pathNames].some(p => p && (n === p || n.startsWith(p) || p.startsWith(n))); };
function exemptWhy(d) {
  for (const e of WALKCFG.exempt || []) {
    if (e.state && e.state !== d.state) continue;
    if (e.role && e.role !== d.c.role) continue;
    if (e.name && norm(d.c.name || '') !== e.name) continue;
    if (e.nameStarts && !norm(d.c.name || '').startsWith(e.nameStarts)) continue;
    return e.reason || 'listed in demo.json walk.exempt';
  }
  if (WALKCFG.exemptRows !== false && d.likely === 'a row of a list' && !onPath(d.c)) return 'a list row the talk track never clicks';
  return null;
}
const fail = (part, state, control, what) => failures.push({ part, state, control, what });

// ---- pages: at most JOBS at once, each its own context with its errors and off-site requests collected.
const browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
let slots = JOBS; const waiting = [];
const acquire = () => slots > 0 ? (slots--, Promise.resolve()) : new Promise(r => waiting.push(r));
const release = () => { const w = waiting.shift(); if (w) w(); else slots++; };
async function withPage(fn) {
  await acquire();
  // The demo's viewport; at 1x (clicks land in CSS pixels the same at any density, and 2x draws four times the pixels).
  // At a given --size, its density and zoom, as Chrome has them.
  // --dark: the computer in dark mode (the gate's dark runs).
  const ctx = await browser.newContext({ ...(SIZED ? contextFor(VP) : { viewport: { width: VP.width, height: VP.height }, deviceScaleFactor: 1 }), colorScheme: args.includes('--dark') ? 'dark' : 'light' });
  try {
    const page = await ctx.newPage();
    page.noise = [];
    page.on('pageerror', e => page.noise.push('pageerror: ' + e.message.slice(0, 160)));
    page.on('console', m => { if (m.type() === 'error') page.noise.push(m.type() + ': ' + m.text().slice(0, 160)); });
    page.on('request', r => { if (!/^(http:\/\/(127\.0\.0\.1|localhost)[:/]|data:|blob:|about:)/.test(r.url()) && !(fileBase && r.url().startsWith(fileBase))) page.noise.push('offsite: ' + r.url().slice(0, 100)); });
    await page.goto(URL);
    await page.waitForFunction(() => window.d1 && window.d1.state.active);
    await idle(page);
    return await fn(page);
  } finally { await ctx.close().catch(() => {}); release(); }
}
// The pointer off to the side, where path.js parks it, so no hover is showing.
const park = page => page.mouse.move(VP.width - 6, Math.round(VP.height * 0.6));
const settle = async page => { await sleep(SPEED > 1 ? 30 : 200); await idle(page); };
// The errors the replica and the page reported since `from` (counts from errorsAt).
const errorsAt = page => page.evaluate(() => window.d1.errors.length).then(n => ({ d1: n, noise: page.noise.length }));
// A live app's own notices it logs on every start (demo.json liveApps.<id>.knownErrors: substrings, each a harmless
// message of the real app's) aren't the replica's errors; anything else from it still fails.
const KNOWN = Object.values(demo.cfg.liveApps || {}).flatMap(c => c.knownErrors || []);
const errorsSince = async (page, from) => [...(await page.evaluate(n => window.d1.errors.slice(n).map(String), from.d1)), ...page.noise.slice(from.noise)].filter(e => !KNOWN.some(k => String(e).includes(k))).map(e => String(e).slice(0, 200));
// What the page says, to tell what a click did (walk-lib classify): states, the app's open recorded clicks, flags,
// step groups, the player's count of clicks it had nothing for (if it keeps one), and the page's markup in short.
const snap = (page, app) => page.evaluate(app => {
  const d = window.d1, st = d.state, top = d.doc(app), docs = [top];
  for (const f of top.querySelectorAll('iframe')) { try { if (f.contentDocument && f.contentDocument.body) docs.push(f.contentDocument); } catch (e) { /* another origin */ } }
  const sig = docs.map(x => x.body ? x.body.innerHTML.replace(/\sstyle="[^"]*anchor-name[^"]*"/g, '').replace(/\sstyle="([^"]*)"/g, (m, v) => ` style="${v.replace(/\s+/g, '')}"`).length + ':' + x.body.querySelectorAll('*').length + ':' + x.body.innerText.length : '').join('|');
  const m = d.misses;
  return { active: st.active, states: st.states, clicks: d.clicks(app).map(c => c.id), flags: JSON.stringify(d.flags(app)), groups: JSON.stringify(d.groups(app).open), misses: typeof m === 'number' ? m : Array.isArray(m) ? m.length : null, sig };
}, app);
// A fresh arrival on a screen: loaded as the replica loads it, its app in front, nothing hovered.
async function arrive(page, id) {
  await page.evaluate(([a, s]) => window.d1.go(a, s), [S[id].app, id]);
  await page.evaluate(a => window.d1.activate(a), S[id].app);
  await settle(page); await park(page); await settle(page);
}
const clickAt = async (page, x, y) => { await page.mouse.move(x, y, { steps: 2 }); await sleep(REST); await page.mouse.click(x, y); await sleep(AFTER); await idle(page); await park(page); await idle(page); };
// The matcher's element brought on screen with the wheel, as she would, then where it is (or null).
async function reveal(page, m, app, tries = 20) {
  let r = null, last = null;
  for (let i = 0; i < tries && !(r && r.w); i++) { r = await locate(page, m, app); if (!(r && r.w)) await sleep(100); }
  for (let i = 0; r && r.w && i < 10; i++) {
    if ((r.y >= 4 && r.y <= VP.height - 4) || (last && Math.abs(last.y - r.y) < 1)) break;
    last = r;
    await page.mouse.move(Math.min(Math.max(r.x, 200), VP.width - 200), Math.round(VP.height / 2));
    await page.mouse.wheel(0, Math.max(-700, Math.min(700, r.y - VP.height / 2))); await sleep(SPEED > 1 ? 150 : 350);
    r = await locate(page, m, app);
  }
  return r && r.w ? r : null;
}
const fieldText = (page, m, app) => page.evaluate(([m, a]) => window.d1.text(m, a), [m, app]);
// A step of the path, done with the real mouse and keyboard. Throws with what went wrong.
async function doStep(page, s, app, tries) {
  if (s.app) {
    const k = keyOf(s.app);
    if (!k) throw new Error(`${s.app} has no presenter key`);
    await page.keyboard.press(MOD + 'Key' + k.toUpperCase()); await settle(page);
    if ((await page.evaluate(() => window.d1.state.active)) !== s.app) throw new Error(`⌥${k} didn't bring ${s.app} up`);
  } else if (s.click) {
    const r = await reveal(page, s.click, app, tries);
    if (!r) throw new Error(`"${matcherName(s.click).slice(0, 70)}" isn't on ${await page.evaluate(a => window.d1.state.states[a], app)}`);
    await clickAt(page, r.x, r.y);
  } else if (s.type || s.clear) {
    const m = s.type || s.clear;
    if (!(await page.evaluate(([m, a]) => window.d1.focused(m, a), [m, app]))) {
      const r = await reveal(page, m, app, tries);
      if (!r) throw new Error(`the field "${matcherName(m).slice(0, 70)}" isn't on ${await page.evaluate(a => window.d1.state.states[a], app)}`);
      await page.mouse.click(r.x, r.y); await settle(page);
    }
    if (norm(await fieldText(page, m, app))) { await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace'); await settle(page); }
    if (s.type) await page.keyboard.type(s.text, { delay: SPEED > 1 ? 2 : 12 });
    await settle(page);
  } else if (s.enter) { await page.keyboard.press('Enter'); await settle(page); await park(page); }
  else if (s.key) { await page.keyboard.press(String(s.key).replace(/^(Alt|Option)\+/i, MOD)); await settle(page); }
}
const stepName = s => s.app ? `⌥${keyOf(s.app) || '?'} (${s.app})` : s.click ? `click "${matcherName(s.click).slice(0, 60)}"` : s.type ? `type into "${matcherName(s.type).slice(0, 50)}"` : s.clear ? 'clear a field' : s.enter ? 'Enter' : s.key ? `key ${s.key}` : JSON.stringify(s).slice(0, 60);
// Waits (a moment, at most) for an app to be on a screen.
const onState = (page, app, id, ms) => page.waitForFunction(([a, s]) => window.d1.state.states[a] === s, [app, id], { timeout: ms, polling: 50 }).then(() => true, () => false);

// ---- 1. the walk: the path, step by step, from a cold load.
const walk = { walked: 0, passed: 0, failed: 0, skipped: 0, steps: [] };
async function walkPath() {
  await withPage(async page => {
    let app = (await page.evaluate(() => window.d1.state)).active;
    await page.keyboard.press(MOD + 'Digit0'); await settle(page); await park(page);
    const derailed = {}, prev = {};
    const beatFor = (a, id) => (flow.beats || []).findIndex((x, k) => k < 10 && x.active === a && x.states[a] === id);
    for (const s of flow.path || []) {
      if (s.app) app = s.app;
      const want = s.checkpoint, wapp = (S[want] || {}).app || app;
      // A live app's part is its own steps (the clicker steps through them), not the recorded clicks.
      if (LIVE.has(wapp)) { walk.liveSkipped = (walk.liveSkipped || 0) + 1; continue; }
      // Off track: back on as she would, with the first beat key that puts this app where the step starts from.
      let rejoined = null;
      if (derailed[wapp] && prev[wapp] && beatFor(wapp, prev[wapp]) >= 0) {
        const b = beatFor(wapp, prev[wapp]);
        await page.keyboard.press(MOD + 'Digit' + b); await settle(page); await park(page);
        delete derailed[wapp]; rejoined = `⌥${b}`;
      }
      if (want) prev[wapp] = want;
      const from = await errorsAt(page);
      let err = null;
      try { await doStep(page, s, app, derailed[wapp] ? 5 : 20); } catch (e) { err = String(e.message || e); }
      if (!want) continue;
      walk.walked++;
      if (!err) await onState(page, wapp, want, SPEED > 1 ? 1500 : 5000);
      const st = await page.evaluate(() => window.d1.state);
      const errs = await errorsSince(page, from);
      const on = st.states[wapp];
      const what = err || (on !== want ? `the replica is on ${on}` : st.active !== wapp ? `${st.active} is in front` : errs.length ? errs.slice(0, 3).join(' | ') : null);
      const row = { step: stepName(s), checkpoint: want, on, ok: !what, rejoined: rejoined || undefined };
      walk.steps.push(row);
      if (!what) { walk.passed++; delete derailed[wapp]; continue; }
      if (derailed[wapp] && on !== want) { walk.skipped++; row.skipped = `after ${derailed[wapp]}`; continue; }
      walk.failed++; row.what = what;
      fail('walk', want, stepName(s), what);
      if (on === want) continue;
      // Back on track: a beat key that puts this app on the screen the step should have reached.
      const b = beatFor(wapp, want);
      if (b >= 0) { await page.keyboard.press(MOD + 'Digit' + b); await settle(page); await park(page); row.recovered = `⌥${b}`; }
      else derailed[wapp] = want;
    }
  });
}

// ---- 1b. the clicker: the whole path from a cold load with ⌥N alone, as she presents. Each press must bring up the
// path's next screen (its app in front); a press that lands elsewhere (a loop back) or does nothing fails the step.
// A live app (demo.json liveApps) has no screens: its part of the path is its own steps, each pressed and waited out
// (an answer streams), and the press after its last step must bring up the path's next app.
const clicker = { pressed: 0, reached: 0, of: 0, stuck: null, steps: [], live: {} };
async function walkClicker() {
  await withPage(async page => {
    await page.keyboard.press(MOD + 'Digit0'); await settle(page); await park(page);
    const liveNow = () => page.evaluate(() => window.d1.live || {});
    const liveIds = Object.keys(await liveNow());
    const want = (flow.path || []).filter(s => s.checkpoint).map(s => ({ id: s.checkpoint, app: (S[s.checkpoint] || {}).app }))
      .filter((w, i, a) => !liveIds.includes(w.app) || !(i && a[i - 1].app === w.app)).map(w => liveIds.includes(w.app) ? { app: w.app, live: true } : w);
    clicker.of = want.filter(w => !w.live).length;
    const now = async () => { const st = await page.evaluate(() => window.d1.state); return { app: st.active, id: st.states[st.active] }; };
    let k = 0;
    { const h = await now(); if (want[0] && h.id === want[0].id && h.app === want[0].app) { k = 1; clicker.reached = 1; } }
    while (k < want.length) {
      const before = await now();
      if (want[k].live) {
        const app = want[k].app, rec = clicker.live[app] = { steps: 0, done: 0 };
        const idle = t => page.waitForFunction(a => { const l = (window.d1.live || {})[a]; return window.d1.state.active === a && l && !l.busy; }, app, { timeout: t, polling: 100 }).then(() => true, () => false);
        // A demo that opens on the live app is already there: a press now would be its first step.
        if ((await now()).app !== app) { await page.keyboard.press(MOD + 'KeyN'); clicker.pressed++; await settle(page); }
        if (!await idle(30000)) { clicker.stuck = { from: before.id, want: app, on: (await now()).app, what: `${app} (live) didn't come up` }; fail('clicker', app, `⌥N from ${before.id}`, clicker.stuck.what); break; }
        let L = (await liveNow())[app]; rec.steps = L.steps; rec.done = L.index;
        while (L.index < L.steps) {
          const at = L.index;
          await page.keyboard.press(MOD + 'KeyN'); clicker.pressed++;
          const ok = await page.waitForFunction(([a, i]) => { const l = (window.d1.live || {})[a]; return l && l.index > i && !l.busy; }, [app, at], { timeout: 180000, polling: 200 }).then(() => true, () => false);
          L = (await liveNow())[app];
          clicker.steps.push({ press: clicker.pressed, from: `${app} live step ${at}`, want: `${app} live step ${at + 1}`, on: `${app} live step ${L.index}`, ok });
          if (!ok) break;
          rec.done = L.index;
        }
        if (rec.done < rec.steps) { clicker.stuck = { from: `${app} live step ${rec.done}`, want: `step ${rec.done + 1}`, on: app, what: 'the live step never finished' }; fail('clicker', app, `⌥N at live step ${rec.done}`, clicker.stuck.what); break; }
        k++; continue;
      }
      await page.keyboard.press(MOD + 'KeyN'); clicker.pressed++;
      await settle(page);
      const w = want[k];
      await page.waitForFunction(([a, s]) => window.d1.state.active === a && window.d1.state.states[a] === s, [w.app, w.id], { timeout: SPEED > 1 ? 4000 : 15000, polling: 50 }).catch(() => {});
      await settle(page);
      const h = await now();
      const ok = h.app === w.app && h.id === w.id;
      clicker.steps.push({ press: clicker.pressed, from: before.id, want: w.id, on: h.id, ok });
      if (!ok) {
        clicker.stuck = { from: before.id, want: w.id, on: `${h.app}: ${h.id}`, what: h.id === before.id && h.app === before.app ? 'nothing happened' : 'it went somewhere else' };
        fail('clicker', w.id, `⌥N from ${before.id}`, `${clicker.stuck.what}: on ${clicker.stuck.on}`);
        break;
      }
      k++; clicker.reached++;
    }
  });
}

// ---- 2 and 3. reach and exits, screen by screen, in parallel pages.
const { path: pathStates, scope } = failScope(flow);
const entered = new Set();
for (const st of Object.values(S)) for (const t of st.on || []) if (t.click) entered.add(t.stream ? (flow.streams[t.stream] || {}).to : t.to);
for (const a of flow.apps) for (const t of a.on || []) if (t.click) entered.add(t.to);
const visit = (STATES.length ? STATES : Object.keys(S).filter(id => process.argv.includes('--all') || scope.has(id))).filter(id => S[id] && !LIVE.has(S[id].app));
const deadClicks = [], works = [];
const reach = { states: 0, tried: 0, live: 0, inert: 0, dead: 0, deadListed: 0, moved: 0, skipped: {}, perState: {} };
const exits = { opened: 0, tried: 0, trapped: 0, broken: 0, perState: {} };
const geometry = { checked: 0, off: 0 };
async function reachState(page, id) {
  const app = S[id].app;
  await arrive(page, id);
  const raw = await page.evaluate(scanControls, [app, CONTROL_SEL]);
  const open = await page.evaluate(scanOpen, app);
  const out = { tried: [], skipped: [], kind: null, exits: [] };
  if (PARTS.has('reach')) {
    const { tried, skipped } = pickControls(raw, { cap: CAP });
    out.skipped = skipped.map(c => ({ control: label(c), why: c.why }));
    for (const c of skipped) reach.skipped[c.why] = (reach.skipped[c.why] || 0) + 1;
    let base = await snap(page, app), dirty = false;
    for (const c of tried) {
      if (dirty) {
        await arrive(page, id); base = await snap(page, app); dirty = false;
        const now = await page.evaluate(scanControls, [app, CONTROL_SEL]);
        if (!now.some(n => n.role === c.role && n.name === c.name && Math.abs(n.x - c.x) < 3 && Math.abs(n.y - c.y) < 3)) { reach.moved++; out.tried.push({ control: label(c), outcome: 'moved' }); continue; }
      }
      const from = await errorsAt(page);
      const dry = await page.evaluate(([x, y, a]) => window.d1.clickAt ? window.d1.clickAt(x, y, a) : null, [c.x, c.y, app]).catch(() => null);
      // The player's miss count now (earlier dead clicks on this screen left it higher than at arrival).
      base.misses = (await snap(page, app)).misses;
      const pops0 = await page.evaluate(scanPopups, app);
      await clickAt(page, c.x, c.y);
      const r = classify(base, await snap(page, app), dry);
      // A menu or popup the click opened sits against the control, as the app's positioner puts it.
      if (r.outcome === 'state' || r.outcome === 'overlay' || r.outcome === 'changed') {
        const had = new Set(pops0.map(p => p.text));
        for (const p of (await page.evaluate(scanPopups, app)).filter(p => !had.has(p.text))) {
          geometry.checked++;
          const off = popupOff({ x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h }, p, VP.width, VP.height);
          if (off) { geometry.off++; fail('reach', id, label(c), `its popup "${p.text}" opens ${off}`); }
        }
      }
      const errs = await errorsSince(page, from);
      reach.tried++;
      out.tried.push({ control: label(c), ...r, errors: errs.length ? errs : undefined });
      if (errs.length) fail('reach', id, label(c), `the click errored: ${errs.slice(0, 2).join(' | ')}`);
      if (r.outcome === 'dead') { deadClicks.push({ app, state: id, c }); if (scope.has(id)) reach.dead++; else reach.deadListed++; }
      else if (r.outcome === 'inert') reach.inert++;
      else { reach.live++; works.push({ app, c }); }
      if (r.outcome !== 'dead' || errs.length) dirty = true;
    }
    reach.states++;
  }
  if (PARTS.has('exits')) {
    const kind = isOpened(S[id], open, entered.has(id));
    out.kind = kind;
    if (kind) {
      exits.opened++;
      let works = 0;
      for (const x of exitsFor(kind, raw, open.outside)) {
        await arrive(page, id);
        const before = await snap(page, app), o0 = await page.evaluate(scanOpen, app);
        const from = await errorsAt(page);
        if (x.how === 'Escape') { await page.keyboard.press('Escape'); await settle(page); }
        else { const at = x.at || x.control; await clickAt(page, at.x, at.y); }
        const after = await snap(page, app), o1 = await page.evaluate(scanOpen, app);
        const errs = await errorsSince(page, from);
        const left = after.active !== app || after.states[app] !== id;
        const ok = !errs.length && (left || after.clicks.join() !== before.clicks.join() || o1.dialogs + o1.menus < o0.dialogs + o0.menus);
        const name = x.control ? `${x.how}: ${label(x.control)}` : x.how;
        exits.tried++;
        out.exits.push({ exit: name, ok, to: left ? (after.active !== app ? after.active : after.states[app]) : undefined, errors: errs.length ? errs : undefined });
        if (ok) works++;
        else if (x.must) { exits.broken++; fail('exits', id, name, errs.length ? `errored: ${errs[0]}` : `does nothing on this ${kind}`); }
      }
      if (!works) { exits.trapped++; fail('exits', id, `${kind} (tried ${out.exits.map(e => e.exit.split(':')[0]).join(', ')})`, `trap: no way out of this ${kind}`); }
    }
  }
  reach.perState[id] = out;
}
async function reachAll() {
  // Each app's screens in order, spread over the pages; a page keeps to one app's screens where it can.
  const n = Math.max(1, Math.min(JOBS, visit.length));
  const parts = Array.from({ length: n }, () => []);
  visit.forEach((id, i) => parts[i % n].push(id));
  await Promise.all(parts.map(list => withPage(async page => { for (const id of list) await reachState(page, id); })));
  // Dead clicks, the ones she'll hit first ahead of the rest: failures on the path's screens, listed elsewhere.
  const why = likelyDead(deadClicks, works);
  deadClicks.map((d, i) => ({ ...d, likely: why[i] })).sort((a, b) => !a.likely - !b.likely).forEach(d => {
    const f = { part: 'reach', state: d.state, control: label(d.c), what: 'dead click: nothing happens' + (d.likely ? ` (${d.likely})` : ''), likely: d.likely || undefined };
    const ex = exemptWhy(d);
    if (ex) exempt.push({ ...f, what: f.what + `, exempt: ${ex}` });
    else if (scope.has(d.state)) failures.push(f); else listed.push({ ...f, what: f.what + ', off the path' });
  });
}

// ---- 4. composer: each field the path sends from, by every way in.
const composer = { tried: 0, passed: 0, skipped: 0, tries: [] };
async function composerTry(f, entry, how, input = 'type') {
  await withPage(async page => {
    const row = { field: `${f.app} "${matcherName(f.field).slice(0, 60)}"`, entry, send: how, input };
    composer.tries.push(row);
    const k = keyOf(f.app);
    const stop = what => { row.what = what; fail('composer', row.arrived || f.app, `${entry}, ${input}, ${how}`, what); };
    if (!k) return stop(`${f.app} has no presenter key`);
    await page.keyboard.press(MOD + 'Key' + k.toUpperCase()); await settle(page); await park(page);
    if (entry === 'New') {
      const raw = await page.evaluate(scanControls, [f.app, CONTROL_SEL]);
      const nw = raw.find(c => !c.disabled && !c.covered && !c.inPopup && /^new( chat| session| conversation| task)?$/i.test(c.name));
      if (!nw) { row.skipped = `no New control on ${await page.evaluate(a => window.d1.state.states[a], f.app)}`; composer.skipped++; return; }
      await clickAt(page, nw.x, nw.y);
    } else if (entry === 'back from another app') {
      // The path's steps in this app up to the typing, then away to another app and back with the keys. From the
      // last beat on the way, if one is (⌥0–9, as she'd skip ahead), else from the app's first step.
      let app = null, from = 0;
      for (let j = f.step - 1; j >= 0 && !from; j--) {
        const cp = flow.path[j].checkpoint, b = (flow.beats || []).findIndex((x, k) => k < 10 && x.active === f.app && cp && x.states[f.app] === cp);
        if (b >= 0) { await page.keyboard.press(MOD + 'Digit' + b); await settle(page); await park(page); from = j + 1; app = f.app; row.beat = `⌥${b}`; }
      }
      for (const s of flow.path.slice(from, f.step)) {
        if (s.app) app = s.app;
        if (app !== f.app || s.app) continue;
        try { await doStep(page, s, app, 20); } catch (e) { return stop(`the path's step "${stepName(s)}" failed on the way: ${e.message}`); }
        await settle(page);
      }
      const other = flow.apps.find(a => a.id !== f.app && a.key);
      if (other) { await page.keyboard.press(MOD + 'Key' + other.key.toUpperCase()); await settle(page); await page.keyboard.press(MOD + 'Key' + k.toUpperCase()); await settle(page); await park(page); }
    }
    row.arrived = await page.evaluate(a => window.d1.state.states[a], f.app);
    composer.tried++;
    const from = await errorsAt(page);
    const r = await reveal(page, f.field, f.app, 10);
    if (!r) return stop(`no field "${matcherName(f.field).slice(0, 60)}" on ${row.arrived}`);
    await page.mouse.move(r.x, r.y, { steps: 3 }); await page.mouse.click(r.x, r.y); await settle(page);
    if (norm(await fieldText(page, f.field, f.app))) { await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('Backspace'); await settle(page); }
    // How she puts the prompt in: types it (any keys: the replica types the script), or ⌥P.
    if (input === 'P') await page.keyboard.press(MOD + 'KeyP'); else await page.keyboard.type(f.text, { delay: SPEED > 1 ? 2 : 12 });
    await page.waitForFunction(() => !Object.values(window.d1.state.filling || {}).some(Boolean) && !window.d1.filling, null, { timeout: 60000 }).catch(() => {}); await settle(page);
    const got = norm(await fieldText(page, f.field, f.app));
    row.typed = await page.evaluate(a => window.d1.state.states[a], f.app);
    if (got !== norm(f.text)) return stop(`typed the script on ${row.arrived}; the box holds ${JSON.stringify(got.slice(0, 60))}${got.length > 60 ? '…' : ''}, not the script (replica on ${row.typed})`);
    if (how === 'Send') {
      let b = f.button ? await reveal(page, f.button, f.app, 5) : null;
      if (!b) { const raw = await page.evaluate(scanControls, [f.app, CONTROL_SEL]); const c = raw.find(x => /^send\b/i.test(x.name) && !x.covered); b = c && { x: c.x, y: c.y }; }
      if (!b) return stop(`no Send button on ${row.typed}`);
      await clickAt(page, b.x, b.y);
    } else { await page.keyboard.press('Enter'); await settle(page); }
    const ok = await onState(page, f.app, f.sent, SPEED > 1 ? 5000 : 60000);
    const errs = await errorsSince(page, from);
    row.on = await page.evaluate(a => window.d1.state.states[a], f.app);
    if (!ok) return stop(`${how} after typing on ${row.arrived} left the replica on ${row.on}, not ${f.sent}`);
    if (errs.length) return stop(`errors: ${errs.slice(0, 2).join(' | ')}`);
    row.ok = true; composer.passed++;
  });
}
const fields = composerFields(flow).filter(f => !LIVE.has(f.app));

// ---- run: everything side by side, as many pages at once as --jobs allows.
const partSecs = {};
const timed = (name, fn) => { const t = Date.now(); return fn().then(() => { partSecs[name] = Math.round((Date.now() - t) / 1000); }); };
try {
  await Promise.all([
    PARTS.has('walk') && timed('walk', walkPath),
    PARTS.has('clicker') && timed('clicker', walkClicker),
    (PARTS.has('reach') || PARTS.has('exits')) && timed('reach+exits', reachAll),
    PARTS.has('composer') && timed('composer', () => Promise.all(fields.flatMap(f => ['app key from cold', 'New', 'back from another app'].flatMap(e => ['Send', 'Enter'].flatMap(h => ['type', 'P'].map(i => composerTry(f, e, h, i))))))),
  ].filter(Boolean));
} finally { await browser.close().catch(() => {}); }

// ---- report
const secs = Math.round((Date.now() - T0) / 1000);
const counts = {
  steps: { walked: walk.walked, passed: walk.passed, failed: walk.failed, skipped: walk.skipped },
  clicker: { reached: clicker.reached, of: clicker.of, pressed: clicker.pressed, stuck: clicker.stuck, live: clicker.live },
  controls: { states: reach.states, tried: reach.tried, live: reach.live, inert: reach.inert, dead: reach.dead, deadLikely: failures.filter(f => f.likely).length, deadOffPath: reach.deadListed, moved: reach.moved, skipped: reach.skipped, cap: CAP || null, popups: geometry },
  overlays: { opened: exits.opened, exitsTried: exits.tried, trapped: exits.trapped, brokenExits: exits.broken },
  composer: { tried: composer.tried, passed: composer.passed, skipped: composer.skipped },
};
const summary = [
  PARTS.has('walk') && `walk ${walk.passed}/${walk.walked} steps${walk.skipped ? ` (${walk.skipped} skipped after a miss)` : ''}${walk.liveSkipped ? ` (${walk.liveSkipped} live-app steps left to the clicker)` : ''}`,
  PARTS.has('clicker') && `⌥N alone ${clicker.reached}/${clicker.of} screens${Object.entries(clicker.live).map(([a, l]) => ` + ${a} live ${l.done}/${l.steps} steps`).join('')}${clicker.stuck ? ` (stuck after ${clicker.stuck.from})` : ''}`,
  PARTS.has('reach') && `${reach.tried} controls on ${reach.states} screens, ${reach.dead} dead${reach.deadListed ? ` (+${reach.deadListed} off the path)` : ''}, ${geometry.checked} popups opened, ${geometry.off} away from their control`,
  PARTS.has('exits') && `${exits.opened} opened screens, ${exits.trapped} traps, ${exits.broken} broken exits`,
  PARTS.has('composer') && `composer ${composer.passed}/${composer.tried}`,
].filter(Boolean).join('; ');
const line = f => `${f.part} · ${f.state} · ${f.control}: ${f.what}`;
const ORDER = f => ({ clicker: 0, walk: 0, exits: 1, composer: 2 })[f.part] ?? (f.likely ? 3 : f.what.startsWith('dead') ? 5 : 4);
failures.sort((a, b) => ORDER(a) - ORDER(b));
const report = { demo: demo.name, url: URL, speed: SPEED, secs, partSecs, pass: !failures.length, summary, counts, failures: failures.map(f => ({ ...f, line: line(f) })), listed, exempt, walk: walk.steps, clicker: clicker.steps, states: reach.perState, composer: composer.tries, pathStates: [...pathStates], visited: visit };
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1));
// The Markdown: counts, then each part's failures; dead clicks grouped by control, so one dead in every screen of an
// app reads as one line.
const esc = s => String(s).replace(/\|/g, '\\|');
const byPart = p => failures.filter(f => f.part === p);
const dead = byPart('reach').filter(f => f.what.startsWith('dead') && !f.likely), first = byPart('reach').filter(f => f.likely);
// One line per control (role and name, with why it's one she'll hit), listing the screens it's dead on.
const group = list => { const m = new Map(); for (const f of list) { const k = f.control.replace(/ at \d+,\d+$/, '') + (f.likely ? ` (${f.likely})` : ''); m.set(k, [...new Set([...(m.get(k) || []), f.state])]); } const r = k => ['works on another screen', 'New or Send', 'a row of a list', 'navigation'].findIndex(x => k.endsWith(`(${x})`)); return [...m].sort((a, b) => r(a[0]) - r(b[0]) || b[1].length - a[1].length); };
const md = [
  `# ${demo.cfg.title || demo.name} · presenter walk`, '',
  `${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${secs} s · ${failures.length ? `**${failures.length} failing**` : 'all pass'} · ?speed=${SPEED}`, '',
  '| | Tried | Passed / live | Failed | Skipped |', '|---|---|---|---|---|',
  `| Walk (steps) | ${walk.walked} | ${walk.passed} | ${walk.failed} | ${walk.skipped} |`,
  `| ⌥N alone (path screens) | ${clicker.of} | ${clicker.reached} | ${clicker.stuck ? 1 : 0} | ${clicker.of - clicker.reached - (clicker.stuck ? 1 : 0)} |`,
  `| Reach (controls, ${reach.states} screens) | ${reach.tried} | ${reach.live}${reach.inert ? ` (+${reach.inert} inert)` : ''} | ${reach.dead} dead (${first.length} she'll hit first)${reach.deadListed ? ` (+${reach.deadListed} listed off the path)` : ''} | ${Object.entries(reach.skipped).map(([k, v]) => `${v} ${k}`).join(', ') || 0}${reach.moved ? `, ${reach.moved} moved` : ''} |`,
  `| Exits (opened screens) | ${exits.opened} (${exits.tried} exits) | ${exits.opened - exits.trapped} | ${exits.trapped} traps, ${exits.broken} broken | |`,
  `| Composer (paths) | ${composer.tried} | ${composer.passed} | ${composer.tried - composer.passed} | ${composer.skipped} |`, '',
  byPart('clicker').length && ['## ⌥N alone', '', ...byPart('clicker').map(f => `- **${f.state}** · ${esc(f.control)}: ${esc(f.what)}`), ''].join('\n'),
  byPart('walk').length && ['## Walk', '', ...byPart('walk').map(f => `- **${f.state}** · ${esc(f.control)}: ${esc(f.what)}`), ''].join('\n'),
  first.length && ['## Dead clicks she\'ll hit first', '', ...group(first).map(([c, sts]) => `- ${esc(c)} · ${sts.length} screen${sts.length > 1 ? 's' : ''}: ${sts.join(', ')}`), ''].join('\n'),
  dead.length && ['## Other dead clicks', '', ...group(dead).map(([c, sts]) => `- ${esc(c)} · ${sts.length} screen${sts.length > 1 ? 's' : ''}: ${sts.join(', ')}`), ''].join('\n'),
  byPart('reach').filter(f => !f.what.startsWith('dead')).length && ['## Clicks that errored', '', ...byPart('reach').filter(f => !f.what.startsWith('dead')).map(f => `- **${f.state}** · ${esc(f.control)}: ${esc(f.what)}`), ''].join('\n'),
  byPart('exits').length && ['## Traps and broken exits', '', ...byPart('exits').map(f => `- **${f.state}** · ${esc(f.control)}: ${esc(f.what)}`), ''].join('\n'),
  byPart('composer').length && ['## Composer', '', ...byPart('composer').map(f => `- **${f.state}** · ${esc(f.control)}: ${esc(f.what)}`), ''].join('\n'),
  exempt.length && ['## Exempt dead clicks (listed, not failed)', '', ...group(exempt).map(([c, sts]) => `- ${esc(c)} · ${sts.length} screen${sts.length > 1 ? 's' : ''}: ${sts.join(', ')}`), ''].join('\n'),
  listed.length && ['## Dead clicks off the path (listed, not failed)', '', ...listed.map(f => `- ${f.state} · ${esc(f.control)}`), ''].join('\n'),
  Object.values(reach.perState).some(s => s.skipped.some(x => x.why === 'capped')) && ['## Not clicked (over the cap; --no-cap clicks them)', '', ...Object.entries(reach.perState).filter(([, s]) => s.skipped.some(x => x.why === 'capped')).map(([id, s]) => `- ${id}: ${s.skipped.filter(x => x.why === 'capped').length} (${esc(s.skipped.filter(x => x.why === 'capped').slice(0, 4).map(x => x.control.replace(/ at \d+,\d+$/, '')).join('; '))}…)`), ''].join('\n'),
].filter(x => typeof x === 'string').join('\n');
writeFileSync(join(OUT, 'report.md'), md + '\n');
console.log(`${report.pass ? 'PASS' : 'FAIL'} presenter walk in ${secs} s: ${summary}`);
for (const f of failures.slice(0, 40)) console.log('  ' + line(f));
if (failures.length > 40) console.log(`  … ${failures.length - 40} more in ${join(OUT, 'report.md')}`);
console.log(`→ ${join(OUT, 'report.md')}`);
process.exit(report.pass ? 0 : 1);
