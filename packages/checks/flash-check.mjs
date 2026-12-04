// Flash check: every dropdown and hover trigger on every screen, hovered with the real mouse the way she does (in from
// the side, then resting on it with the hand's small jitter), frame by frame (flash-lib.mjs). Fails a hover that
// goes off and on again, a popup that disappears and comes back or is drawn without its styles, and a control whose
// look changes back and forth; and anything it opens that isn't against it (walk-lib popupOff).
//   node checks/flash-check.mjs --demo <dir> [--url http://127.0.0.1:<port>/] [--states id,id] [--jobs N] [--hold ms]
// Triggers: controls with a popup (aria-haspopup) and controls a recorded hover belongs to (d1.hoverAt). Writes
// .out/flash/report.json; exits 1 on any flash.
import { liveSet } from './live-set.mjs';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { perSizeMain, sizeOf, contextFor } from './matrix.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus } from 'node:os';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { CONTROL_SEL, scanControls, scanPopups, popupOff } from './walk-lib.mjs';
import { startRecorder, stopRecorder, flashes } from './flash-lib.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
// --sizes, --zooms, --matrix: once per window size (matrix.mjs); --size: this run's.
await perSizeMain(fileURLToPath(import.meta.url), args, demo, 'flash');
const URL0 = arg(args, '--url', demo.url);
const JOBS = +arg(args, '--jobs', Math.max(2, Math.min(6, cpus().length - 2)));
const HOLD = +arg(args, '--hold', 900);
const OUT = join(demo.out, 'flash');
const flow = await bundleFlow(URL0);
// A live app runs its real frontend; its recorded screens aren't shown, so they aren't checked here (live-set.mjs).
const LIVE = await liveSet(URL0);
const S = flow.states;
const STATES = (arg(args, '--states', '') || '').split(',').filter(Boolean);
const visit = (STATES.length ? STATES : Object.keys(S)).filter(id => S[id] && S[id].app && !S[id].fallback && !LIVE.has(S[id].app));
const VP = sizeOf(args, demo.cfg.viewport);
const sleep = ms => new Promise(r => setTimeout(r, ms));

const b = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
const report = { states: 0, triggers: 0, flashes: [], errors: [], popups: [], off: [], apps: {} };
const count = app => report.apps[app] || (report.apps[app] = { triggers: 0, flashes: 0, worst: 0 });
// More than this far from where the real page put it against its control is off.
const TOL = 4;
async function arrive(page, id) {
  await page.evaluate(([a, s]) => window.d1.go(a, s), [S[id].app, id]);
  await page.evaluate(() => window.d1.idle());
  await page.mouse.move(VP.width - 2, VP.height / 2);
  await page.evaluate(() => window.d1.idle());
}
async function stateJob(page, id) {
  const app = S[id].app;
  await arrive(page, id);
  const controls = (await page.evaluate(scanControls, [app, CONTROL_SEL])).filter(c => !c.covered && !c.disabled && !c.field && !c.windowCtl && c.w > 4 && c.h > 4 && c.x > 0 && c.y > 0 && c.x < VP.width && c.y < VP.height);
  const triggers = [];
  for (const c of controls) {
    const t = await page.evaluate(([x, y, a]) => {
      let d = window.d1.doc(a), px = x, py = y, e = d.elementFromPoint(px, py);
      while (e && e.localName === 'iframe') { const r = e.getBoundingClientRect(); px -= r.x; py -= r.y; d = e.contentDocument; e = d.elementFromPoint(px, py); }
      const pop = !!(e && e.closest('[aria-haspopup]:not([aria-haspopup="false"])'));
      const hov = (window.d1.hoverAt(x, y, a).defs || []).length > 0;
      return pop || hov ? (pop ? 'dropdown' : 'hover') : null;
    }, [c.x, c.y, app]);
    if (t) triggers.push({ ...c, kind: t });
  }
  report.states++;
  // Each trigger hovered; a dropdown also clicked open (rested on first, as she does).
  const measure = async (c, how) => {
    await arrive(page, id);
    const before = new Set((await page.evaluate(scanPopups, app)).map(p => p.text));
    await page.evaluate(startRecorder, [app, c.x, c.y]);
    await page.mouse.move(c.x - Math.min(40, c.w), c.y, { steps: 2 });
    await page.mouse.move(c.x, c.y, { steps: 4 });
    if (how === 'open') { await sleep(300); await page.evaluate(() => { window.__flash.clicked = true; }); await page.mouse.click(c.x, c.y); }
    for (let t = 0; t < HOLD; t += 60) { await page.mouse.move(c.x + (t / 60) % 2, c.y + ((t / 60) % 3 ? 0 : 1)); await sleep(60); }
    const rec = await page.evaluate(stopRecorder);
    report.triggers++; count(app).triggers++;
    const f = flashes(rec && rec.frames, { look: how === 'hover', afterClick: how === 'open' });
    if (f.length) { count(app).flashes++; report.flashes.push({ state: id, control: `${c.kind} "${c.name}" (${how})`, at: { x: c.x, y: c.y }, frames: rec.frames.length, found: f }); }
    // What it opened, against its control on the screen shown: where the replica put it against where the real page
    // had it next to the same control (d1.popovers: got against want), and anything else on its own (popupOff).
    const known = await page.evaluate(a => window.d1.popovers(a), app).catch(() => []);
    const name = `${c.kind} "${c.name}" (${how})`;
    for (const p of known) {
      if (p.unanchored) { report.off.push({ app, state: id, control: name, popup: p.text, what: "its control isn't on the screen" }); continue; }
      const want = p.alt && Math.hypot(p.got.x - p.alt.x, p.got.y - p.alt.y) < Math.hypot(p.got.x - p.want.x, p.got.y - p.want.y) ? p.alt : p.want;
      const px = Math.round(Math.max(Math.abs(p.got.x - want.x), Math.abs(p.got.y - want.y)));
      count(app).worst = Math.max(count(app).worst, px);
      report.popups.push({ app, state: id, control: name, popup: p.text, kind: p.kind, offset: px });
      if (px > TOL) report.off.push({ app, state: id, control: name, popup: p.text, what: `${px} px from where the real page had it against its control (at ${p.got.x},${p.got.y}; real ${want.x},${want.y})` });
    }
    const knownAt = known.filter(p => p.got).map(p => p.got);
    const moved = (await page.evaluate(a => window.d1.state.states[a], app)) !== id;
    let ctl = { x: c.x - c.w / 2, y: c.y - c.h / 2, w: c.w, h: c.h };
    if (moved) { const now = (await page.evaluate(scanControls, [app, CONTROL_SEL])).filter(n => n.name === c.name && n.role === c.role).sort((x, y) => Math.hypot(x.x - c.x, x.y - c.y) - Math.hypot(y.x - c.x, y.y - c.y))[0]; if (now) ctl = { x: now.x - now.w / 2, y: now.y - now.h / 2, w: now.w, h: now.h }; }
    for (const p of (await page.evaluate(scanPopups, app)).filter(p => !before.has(p.text) && !knownAt.some(k => p.x + p.w / 2 >= k.x && p.x + p.w / 2 <= k.x + k.w && p.y + p.h / 2 >= k.y && p.y + p.h / 2 <= k.y + k.h))) {
      const off = popupOff(ctl, p, VP.width, VP.height, 16);
      report.popups.push({ app, state: id, control: name, popup: p.text, kind: 'page', offset: off ? null : 0 });
      if (off) report.off.push({ app, state: id, control: name, popup: p.text, what: off });
    }
  };
  for (const c of triggers) {
    await measure(c, 'hover');
    if (c.kind === 'dropdown') await measure(c, 'open');
  }
}
mkdirSync(OUT, { recursive: true });
const n = Math.max(1, Math.min(JOBS, visit.length));
const parts = Array.from({ length: n }, () => []);
visit.forEach((id, i) => parts[i % n].push(id));
await Promise.all(parts.map(async list => {
  const page = await (await b.newContext(contextFor(VP))).newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.goto(URL0); await page.waitForFunction(() => window.d1 && window.d1.state.active);
  for (const id of list) { try { await stateJob(page, id); } catch (e) { report.errors.push(`${id}: ${e.message.split('\n')[0]}`); } }
  await page.context().close();
}));
await b.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(Object.entries(report.apps).map(([a, c]) => `${a}: ${c.triggers} triggers, worst ${c.worst} px off, ${c.flashes} flashed`).join('\n') + `\n${report.triggers} triggers on ${report.states} screens hovered: ${report.flashes.length} flashed` + report.flashes.map(x => `\n  ${x.state} · ${x.control}: ${x.found.map(f => `${f.what} (${f.detail})`).join('; ')}`).join('') + (report.errors.length ? `\nerrors:\n  ${report.errors.slice(0, 10).join('\n  ')}` : ''));
if (report.off.length) console.log(`${report.off.length} popups away from their control:` + report.off.slice(0, 30).map(o => `\n  ${o.state} · ${o.control}: "${o.popup}" opens ${o.what}`).join(''));
process.exit(report.flashes.length || report.errors.length || report.off.length ? 1 : 0);
