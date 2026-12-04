// Hover check: every hover captured from the real pages (data/snaps/hovers-<app>.json) is hovered in the replica,
// on the screen it was captured from, and pictured next to the real one. On every other screen with its control, a
// tooltip or card is hovered again and placed against the control there; and every screen's captured popups (a menu,
// a tooltip open in the capture) are checked against their control on that screen (report.placed: more than 4 px
// from the real gap and alignment). Also counts, for every screen of the app, which hovers find their element there.
//   node checks/hover-check.mjs --demo <dir> [--url http://127.0.0.1:<port>/] [--only page] [--no-sheet]
// Writes .out/hovers/report.json and hover-sheet-NN.png (real vs replica).
import { hoverGrade } from './hover-grade.mjs';
import { liveSet } from './live-set.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { perSizeMain, sizeOf, contextFor } from './matrix.mjs';
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { comparePngs } from './compare.mjs';
import { offBoxes } from './popover-place.mjs';
import { loadDemo, bundleFlow, arg as argOf } from '@stuntdouble/core/lib/demo.mjs';
// A picture of part of the page. Headless Chrome on the macOS runners sometimes never hands one over (the capture
// hangs after the fonts load); asked again after a frame, through the DevTools protocol, it does.
async function shotOf(p, clip) {
  try { return await p.screenshot({ clip, timeout: 15000 }); } catch (e) {
    await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
    const s = await p.context().newCDPSession(p);
    try { const { data } = await s.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 }, fromSurface: true }); return Buffer.from(data, 'base64'); } finally { await s.detach().catch(() => {}); }
  }
}

const demo = loadDemo(process.argv.slice(2));
// --sizes, --zooms, --matrix: once per window size (matrix.mjs); --size: this run's.
await perSizeMain(fileURLToPath(import.meta.url), process.argv.slice(2), demo, 'hovers');
const SIZE = sizeOf(process.argv.slice(2), demo.cfg.viewport);
const arg = (k, d) => argOf(process.argv.slice(2), k, d);
const URL0 = arg('--url', demo.url);
const ROOT = demo.dir + '/';
const OUTH = demo.out + '/hovers/';
const RAWH = demo.raw + '/hovers/';
const SHEET = OUTH + 'hover-sheet.png';
const ROWS = OUTH + 'rows/';
rmSync(ROWS, { recursive: true, force: true }); mkdirSync(ROWS, { recursive: true });
const ONLY = arg('--only', null);
const APPS = (arg('--apps', '') || '').split(',').filter(Boolean);
// --speed: the replica's clock runs faster (hover delays too), so each hover is waited for that much less.
const SPEED = +arg('--speed', 1);
const flow = await bundleFlow(URL0);
// A live app runs its real frontend; its recorded screens aren't shown, so they aren't checked here (live-set.mjs).
const LIVE = await liveSet(URL0);
const stateOf = snap => (Object.entries(flow.states).find(([, s]) => s.snap === snap) || [snap])[0];
const VPW = SIZE.width, VPH = SIZE.height;

const b = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
const ctx = await b.newContext(contextFor(SIZE));
const p = await ctx.newPage();
// SCENECAST_LATE_TIMERS=ms: every timer in the page runs that much late, as on a loaded runner (on Windows CI a
// hover's 32 ms delay fired 277 ms after the pointer arrived). Proves the check doesn't depend on the machine's speed.
const LATE = +process.env.SCENECAST_LATE_TIMERS || 0;
if (LATE) await ctx.addInitScript(ms => { const st = setTimeout; window.setTimeout = (f, d, ...a) => st(f, (+d || 0) + ms, ...a); }, LATE);
const msgs = []; p.on('console', m => msgs.push(m.text())); p.on('pageerror', e => msgs.push('ERR ' + e.message));
await p.goto(SPEED > 1 ? URL0 + (URL0.includes('?') ? '&' : '?') + 'speed=' + SPEED : URL0); await p.waitForFunction(() => window.d1 && window.d1.state.active);
const cmp = await ctx.newPage();
// Settled: the pointer's events delivered (the next frame), then nothing left waiting in the player (hover delays,
// the sweep that takes a hover off, loads, fonts). Whether a hover shows is read then, never at a fixed time after
// the move: on a loaded machine (the checks run side by side) the page's timers run hundreds of ms late, and a
// fixed wait read a hover as missing before its delay was up, or moved on while the last card still covered the
// next control. Gives up after 20 s (a player that never settles is a failure of its own).
const settle = () => p.evaluate(() => Promise.race([
  new Promise(r => requestAnimationFrame(() => setTimeout(r))).then(() => window.d1.idle()).then(() => true),
  new Promise(r => setTimeout(() => r(false), 20000)),
]));
const rows = []; const report = { pages: {}, failed: [], placed: [] };

for (const hp of flow.hoverPages) {
  if (LIVE.has(hp.app) || (APPS.length && !APPS.includes(hp.app))) continue;
  if (ONLY && hp.page !== ONLY) continue;
  const hf = `${ROOT}data/snaps/hovers-${hp.app}.json`;
  if (!existsSync(hf)) { report.failed.push({ id: hp.page, text: 'no hover data: run scenecast build' }); continue; }
  const data = JSON.parse(readFileSync(hf, 'utf8'));
  const defs = data.defs.filter(d => d.page === hp.page);
  if (!defs.length) continue;
  const st = stateOf(hp.base);
  const r = report.pages[hp.page] = { defs: defs.length, shown: 0, missing: [] };
  for (const [k, d] of defs.entries()) {
    if (k % 20 === 0) { await p.evaluate(([a, s]) => window.d1.go(a, s), [hp.app, st]); await settle(); }
    // The anchor's place in the replica, scrolled into view the way she would.
    const loc = await p.evaluate(([d, app]) => {
      const doc = window.d1.doc(app);
      const docs = [doc, ...[...doc.querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
      const fdoc = d.frame ? docs.find(x => x.defaultView.frameElement && x.defaultView.frameElement.getAttribute('data-d1-frame') === d.frame) : doc;
      if (!fdoc) return null;
      const norm = s => (s || '').replace(/\s+/g, ' ').trim();
      // Anchors found by size: go to the named target (bySize) or to where the element was on the real page (loose).
      const named = d.bySize ? d.bySize.target : null;
      const spots = named ? [named] : d.loose ? [{ at: d.anchorRect }] : d.anchors;
      for (const a of spots) {
        if (a.at) {
          const e0 = fdoc.elementFromPoint(a.at.x + a.at.w / 2, a.at.y + a.at.h / 2);
          if (!e0) continue;
          const rr = e0.getBoundingClientRect(); let x = rr.x, y = rr.y; let w = fdoc.defaultView;
          while (w.frameElement) { const fr = w.frameElement.getBoundingClientRect(); x += fr.x; y += fr.y; w = w.parent; }
          return { x: x + (a.at.x - rr.x), y: y + (a.at.y - rr.y), w: a.at.w, h: a.at.h, ax: d.anchorRect.x, ay: d.anchorRect.y };
        }
        let el = [...fdoc.querySelectorAll(a.sel)].find(e => (!a.in || e.closest(a.in)) && (a.text === undefined || norm(e.innerText) === a.text) && (a.textStarts === undefined || norm(e.innerText).startsWith(a.textStarts)) && e.getBoundingClientRect().width > 0);
        if (!el) continue;
        let tgt = el;
        if (d.scope && d.scope.length && !named) { const ek = e => [...e.children].filter(c => !/^(script|noscript|template|base)$/.test(c.localName)); tgt = d.scope.reduce((e, i) => e && ek(e)[i], el); if (!tgt) continue; }
        // A portal's trigger inside the anchor is what the pointer goes to.
        const trig = (d.portals || [])[0] && d.portals[0].trigger;
        if (trig && !(trig.sel && tgt.matches(trig.sel))) { const t2 = [...tgt.querySelectorAll(trig.sel || '*')].find(e => (trig.text === undefined || norm(e.innerText) === trig.text)); if (t2) tgt = t2; }
        // A hover a control makes in the part around it (a menu item opening its submenu): the pointer goes to it.
        if (d.target && !named) { const t3 = [...tgt.querySelectorAll(d.target.sel || '*')].find(e => (d.target.text === undefined || norm(e.innerText) === d.target.text) && (d.target.textStarts === undefined || norm(e.innerText).startsWith(d.target.textStarts))); if (t3) tgt = t3; }
        el = tgt;
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const rr = el.getBoundingClientRect();
        let x = rr.x, y = rr.y; let w = fdoc.defaultView;
        while (w.frameElement) { const fr = w.frameElement.getBoundingClientRect(); x += fr.x; y += fr.y; w = w.parent; }
        return { x, y, w: rr.width, h: rr.height, ax: d.anchorRect ? d.anchorRect.x : null, ay: d.anchorRect ? d.anchorRect.y : null };
      }
      return null;
    }, [d, hp.app]);
    if (!loc) { r.missing.push(d.id + ' ' + JSON.stringify(d.anchors[0]).slice(0, 120)); continue; }
    const cx = loc.x + Math.min(loc.w / 2, 40), cy = loc.y + loc.h / 2;
    // On the fast clock a hover delay is a few ms: a path over a neighbour opens its card on the way, so go straight there.
    if (SPEED > 1) { await p.mouse.move(cx, cy); await p.mouse.move(cx + 1, cy); } else { await p.mouse.move(cx - 30, cy - 30); await p.mouse.move(cx, cy, { steps: 3 }); }
    const settled = await settle();
    // A slow machine (a CI runner) can take longer to open it: look again for up to 2 s before calling it missing.
    let shown = false;
    for (let t = 0; t < 10 && !(shown = (await p.evaluate(app => window.d1.hovers(app), hp.app)).some(h => h.id === d.id)); t++) await p.waitForTimeout(200);
    // The picture: the card's own CSS transitions finish (they run on the page's clock too).
    await p.waitForTimeout(SPEED > 1 ? 150 : 400);
    // Where it showed against where the real page had it, next to the same element.
    if (shown) report.placed.push(...offBoxes((await p.evaluate(app => window.d1.popovers(app), hp.app)).filter(x => x.id === d.id)));
    if (shown) r.shown++; else { const why = await p.evaluate(([x, y, app]) => window.d1.hoverAt(x, y, app), [cx, cy, hp.app]); const trace = await p.evaluate(() => window.d1.hoverTrace ? window.d1.hoverTrace().slice(-40) : []); report.failed.push({ id: d.id, text: ((d.portals || [])[0] || {}).text || JSON.stringify(d.anchors[0]).slice(0, 90) + (settled ? '' : ' (the player never settled)'), at: why, trace }); }
    // Same picture area as the real one, moved by however far the element sits from where it was.
    const real = `${RAWH}${d.shot}`;
    if (d.shot && existsSync(real)) {
      const meta = JSON.parse(readFileSync(real.replace(/\.png$/, '.json'), 'utf8'));
      const c = meta.res.shotClip;
      const off = meta.frameOff || { x: 0, y: 0 };
      const dx = loc.ax !== null ? loc.x - (loc.ax + off.x) : 0, dy = loc.ay !== null ? loc.y - (loc.ay + off.y) : 0;
      const clip = { x: Math.max(0, c.x + off.x + dx), y: Math.max(0, c.y + off.y + dy), width: Math.min(c.w, VPW), height: Math.min(c.h, VPH) };
      clip.x = Math.min(clip.x, VPW - 20); clip.y = Math.min(clip.y, VPH - 20);
      clip.width = Math.max(8, Math.min(clip.width, VPW - clip.x)); clip.height = Math.max(8, Math.min(clip.height, VPH - clip.y));
      const png = await shotOf(p, clip);
      let pct = null;
      try { const [res] = await comparePngs(cmp, [[readFileSync(real).toString('base64'), png.toString('base64')]]); pct = res.pct; } catch (e) {}
      writeFileSync(ROWS + d.id + '-rep.png', png);
      rows.push({ page: hp.page, id: d.id, text: (d.portals || []).map(q => q.text).join(' / ').slice(0, 90) || (d.ops || []).map(o => o.kind + (o.set ? ':' + Object.keys(o.set).join(',') : '')).join(' ').slice(0, 90), real, rep: ROWS + d.id + '-rep.png', shown, pct });
    }
    await p.mouse.move(VPW - 1, VPH / 2, { steps: 2 }); await settle();
  }
}

// Coverage: on each screen of the app, how many hovers find their element. And on every screen, the popups its
// capture has open (a menu, a tooltip the pointer was on), against their control as it is on that screen.
report.coverage = {};
for (const [st, s] of Object.entries(flow.states)) {
  const app = s.app; if (!app || s.fallback || LIVE.has(app)) continue;
  if (APPS.length && !APPS.includes(app)) continue;
  await p.evaluate(([a, s]) => window.d1.go(a, s), [app, st]); await settle();
  report.placed.push(...offBoxes((await p.evaluate(app => window.d1.popovers(app), app)).filter(x => x.kind === 'captured').map(x => ({ ...x, id: `${st}: ${x.id}` }))));
  if (!existsSync(`${ROOT}data/snaps/hovers-${app}.json`)) continue;
  const data = JSON.parse(readFileSync(`${ROOT}data/snaps/hovers-${app}.json`, 'utf8'));
  if (!data.defs.length) continue;
  // Tooltips and cards recorded on another screen, where their control is on this one too (elsewhere, maybe):
  // hovered here, and placed against it here.
  const base = (flow.hoverPages || []).filter(hp => hp.app === app && hp.base === s.snap).map(hp => hp.page);
  for (const d of data.defs.filter(d => d.portals && !d.composed && !base.includes(d.page) && !d.frame)) {
    const at = await p.evaluate(([d, app]) => {
      const norm = x => (x || '').replace(/\s+/g, ' ').trim();
      for (const a of d.anchors) for (const e of window.d1.doc(app).querySelectorAll(a.sel)) {
        if (a.in && !e.closest(a.in)) continue;
        if (a.text !== undefined && norm(e.innerText) !== a.text) continue;
        if (a.textStarts !== undefined && !norm(e.innerText).startsWith(a.textStarts)) continue;
        const r = e.getBoundingClientRect();
        if (r.width > 2 && r.height > 2 && r.y >= 0 && r.bottom <= innerHeight) return { x: r.x + Math.min(r.width / 2, 40), y: r.y + r.height / 2 };
      }
      return null;
    }, [d, app]);
    if (!at) continue;
    await p.mouse.move(at.x, at.y, { steps: 2 }); await settle();
    for (let t = 0; t < 10 && !(await p.evaluate(app => window.d1.hovers(app), app)).some(h => h.id === d.id); t++) await p.waitForTimeout(100);
    await p.waitForTimeout(SPEED > 1 ? 150 : 400);
    report.placed.push(...offBoxes((await p.evaluate(app => window.d1.popovers(app), app)).filter(x => x.id === d.id)).map(x => ({ ...x, id: `${st}: ${x.id}` })));
    await p.mouse.move(VPW - 1, VPH / 2, { steps: 2 }); await settle();
  }
  report.coverage[st] = await p.evaluate(([defs, app]) => {
    const doc = window.d1.doc(app);
    const docs = [doc, ...[...doc.querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
    const norm = s => (s || '').replace(/\s+/g, ' ').trim();
    let n = 0;
    for (const d of defs) {
      const fdoc = d.frame ? docs.find(x => x.defaultView.frameElement && x.defaultView.frameElement.getAttribute('data-d1-frame') === d.frame) : doc;
      if (fdoc && d.anchors.some(a => [...fdoc.querySelectorAll(a.sel)].some(e => (!a.in || e.closest(a.in)) && (a.text === undefined || norm(e.innerText) === a.text) && (a.textStarts === undefined || norm(e.innerText).startsWith(a.textStarts))))) n++;
    }
    return n;
  }, [data.defs, app]);
}
report.errors = await p.evaluate(() => window.d1.errors);
report.console = msgs;

// The sheet: real (left) and replica (right) for each hover, 24 per page, pictures at most 760 px wide.
if (rows.length && !process.argv.includes('--no-sheet')) {
  const cell = (f, label) => `<div style="flex:1;min-width:0"><div style="font:12px -apple-system;color:#555;margin:2px 0">${label}</div><img src="${pathToFileURL(f).href}" style="max-width:100%;max-height:300px;border:1px solid #ddd;display:block"></div>`;
  report.sheets = [];
  const sp = await (await b.newContext({ viewport: { width: 1640, height: 1000 }, deviceScaleFactor: 1 })).newPage();
  for (let i = 0; i < rows.length; i += 24) {
    const part = rows.slice(i, i + 24);
    const html = `<html><body style="margin:0;padding:16px;width:1600px;font-family:-apple-system,sans-serif;background:#fff"><div style="font:700 24px -apple-system">${demo.cfg.title || demo.name} replica · hovers ${i + 1}–${i + part.length} of ${rows.length}: real (left) vs replica (right)</div>` +
      part.map(r => `<div style="border-top:1px solid #ccc;margin-top:8px;padding-top:4px"><div style="font:600 13px -apple-system">${r.page} · ${r.id} · ${r.text.replace(/</g, '&lt;')} ${r.shown ? '' : '<span style="color:#c00">NOT SHOWN</span>'} ${r.pct !== null ? `· ${r.pct}% px` : ''}</div><div style="display:flex;gap:16px">${cell(r.real, 'real')}${cell(r.rep, 'replica')}</div></div>`).join('') + '</body></html>';
    const f = ROWS + `sheet-${i / 24 + 1}.html`; writeFileSync(f, html);
    await sp.goto(pathToFileURL(f).href); await sp.waitForTimeout(400);
    const out = SHEET.replace(/\.png$/, `-${String(i / 24 + 1).padStart(2, '0')}.png`);
    writeFileSync(out, await sp.screenshot({ fullPage: true }));
    report.sheets.push(out);
  }
}
report.rows = rows.map(r => ({ id: r.id, shown: r.shown, pct: r.pct, text: r.text }));
report.total = Object.values(report.pages).reduce((n, p) => n + p.defs, 0);
report.shown = Object.values(report.pages).reduce((n, p) => n + p.shown, 0);
writeFileSync(OUTH + 'report.json', JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
await b.close();
// Fails at this size by the checklist's own rule, so a matrix row below it fails too (not hidden by the other sizes' sum).
process.exitCode = hoverGrade(report).ok ? 0 : 1;
