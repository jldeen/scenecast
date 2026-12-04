// Capture-architecture experiment: first-pass checks of a replica, the way QA checks one, with no repairs. The same
// checks for a checkpoint replica (Architecture B, --kind b) and a current StuntDouble build (Architecture A, --kind a).
//  - ⌥N only, from a cold load: does every press land on the next recorded screen, in order?
//  - Real mouse and keys, from a cold load: each recorded step found by its words (as a person finds it), scrolled to,
//    clicked at its centre: does it land on the screen the live app showed? Menus: how far from their control?
//  - Each screen against the live app's own picture of it at the capture size (pixels that differ).
//  - B only: a live switch to stage sizes (1920×1080 at 1× and 2×) and back on every path screen, no reload.
//  - Every request: nothing leaves 127.0.0.1.
//   node experiments/checkpoints/walk.mjs --kind b --dir <replica> --port <port> --steps <steps.json> --out <dir>
//   node experiments/checkpoints/walk.mjs --kind a --url http://127.0.0.1:<port>/ --flow <flow.json> --shots <raw/shots> --app foundry ...
//     [--size 1322x613x2.2] (her Chrome: 1454×674 at 110 %)   HEADLESS=1: headless Chrome (draws text differently)
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from './serve.mjs';

const arg = (k, d = null) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const KIND = arg('kind', 'b'), APP = arg('app', 'foundry');
const OUT = resolve(arg('out')), steps = JSON.parse(readFileSync(resolve(arg('steps')), 'utf8')).filter(s => !s.app || s.app === APP);
const [w, h, d] = (arg('size') || '1322x613x2.2').split('x').map(Number);
const HER = { width: w, height: h, dpr: d };
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let server = null, URL0, flow, CAP, refOf, want, wantPath;
if (KIND === 'b') {
  const DIR = resolve(arg('dir'));
  flow = JSON.parse(readFileSync(join(DIR, 'flow.json'), 'utf8'));
  CAP = flow.viewport;
  server = await serve(DIR, +arg('port'));
  URL0 = `http://127.0.0.1:${arg('port')}/`;
  refOf = st => join(DIR, 'ref', st + '.png');
  want = i => (flow.edges.find(e => e.step === i && !e.noop) || {}).to || null;
  wantPath = flow.path.map(p => p.state);
} else {
  flow = JSON.parse(readFileSync(resolve(arg('flow')), 'utf8'));
  CAP = arg('capture') ? (([a, b, c]) => ({ width: a, height: b, dpr: c }))(arg('capture').split('x').map(Number)) : { width: 1600, height: 900, dpr: 2 };
  URL0 = arg('url');
  refOf = st => join(resolve(arg('shots')), st + '.png');
  wantPath = flow.path.map(p => p.checkpoint);
  // --want a,b,…: the screen each step should land on, when the build's path doesn't line up with the steps (a step
  // it dropped is MISSING: it can't pass).
  const wl = arg('want') ? arg('want').split(',') : null;
  want = i => wl ? wl[i] : wantPath[i + 1] || null;
}
const report = { kind: KIND, size: HER, capture: CAP, steps: steps.length, path: wantPath.length };

// The installed Chrome in a real window off the screen, as the live pictures were taken (headless Chrome draws text
// differently: 0.5–4 % of pixels apart on the same page).
const HEADLESS = process.env.HEADLESS === '1';
let browser, cb = null;
if (HEADLESS) browser = await chromium.launch({ channel: 'chrome', headless: true });
else { const { openCaptureBrowser } = await import('@stuntdouble/capture/browser.mjs'); cb = await openCaptureBrowser({ viewport: { width: CAP.width, height: CAP.height, dpr: CAP.dpr }, light: true }); browser = { close: () => cb.close() }; }

// The player under test: its state, when it's done moving, and the frame the app's page is in.
const P = KIND === 'b' ? {
  ready: page => page.waitForFunction(() => window.__sdState && window.__sdState.state, null, { timeout: 60000 }),
  state: page => page.evaluate(() => window.__sdState ? { ...window.__sdState } : null),
  after: async (page, s0, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { const s = await P.state(page); if (s && s.at !== s0.at) return s; await sleep(30); } return P.state(page); },
  frame: async page => (await page.$('iframe.front')).contentFrame(),
  times: page => page.evaluate(() => window.__sd.times.map(t => t.ms)),
} : {
  ready: async page => { await page.waitForFunction(() => window.d1 && window.d1.state, null, { timeout: 60000 }); await page.evaluate(() => window.d1.idle()); },
  state: page => page.evaluate(app => window.d1 ? { state: window.d1.state.states[app], at: Date.now() } : null, APP),
  after: async (page, s0, ms = 8000) => { await sleep(120); await Promise.race([page.evaluate(() => window.d1.idle()), sleep(ms)]); await sleep(150); return P.state(page); },
  frame: async page => (await page.evaluateHandle(app => window.d1.doc(app).defaultView.frameElement, APP)).asElement().contentFrame(),
  times: async () => [],
};

const outside = [];
async function open(vp) {
  let ctx, page;
  if (cb) { page = await cb.open('about:blank', { viewport: { width: vp.width, height: vp.height, dpr: vp.dpr } }); ctx = { close: () => page.close(), cdp: p => cb.ctx.newCDPSession(p) }; }
  else { const c = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr, colorScheme: 'light' }); page = await c.newPage(); ctx = { close: () => c.close(), cdp: p => c.newCDPSession(p) }; }
  page.on('request', r => { const u = r.url(); if (!u.startsWith(URL0) && !/^(data|blob|about):/.test(u)) outside.push(u.slice(0, 160)); });
  const t0 = Date.now();
  await page.goto(URL0);
  await P.ready(page);
  return { ctx, page, coldMs: Date.now() - t0 };
}

// Pixels that differ between two pictures (any channel off by more than 40).
let diffPage = null;
async function diff(a, b) {
  if (!diffPage) diffPage = cb ? await cb.open('about:blank') : await (await browser.newContext()).newPage();
  return diffPage.evaluate(async ([a, b]) => {
    const load = s => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + s; });
    const [x, y] = await Promise.all([load(a), load(b)]);
    const W = Math.min(x.width, y.width), H = Math.min(x.height, y.height);
    const px = img => { const c = new OffscreenCanvas(W, H); const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, W, H).data; };
    const p = px(x), q = px(y);
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 40 || Math.abs(p[i + 1] - q[i + 1]) > 40 || Math.abs(p[i + 2] - q[i + 2]) > 40) n++;
    return { pct: +(100 * n / (W * H)).toFixed(3), size: [x.width, x.height, y.width, y.height] };
  }, [a.toString('base64'), b.toString('base64')]);
}

// 1. ⌥N only, from a cold load.
{
  const { ctx, page, coldMs } = await open(HER);
  const seen = [(await P.state(page)).state];
  for (let i = 0; i < wantPath.length + 1; i++) {
    const s0 = await P.state(page);
    await page.keyboard.press('Alt+KeyN');
    const s = await P.after(page, s0, 10000);
    if (KIND === 'b' ? s.at !== s0.at : true) seen.push(s.state);
  }
  // A last press past the end changes nothing: A's trailing repeats of the last screen are that, not a step.
  while (KIND === 'a' && seen.length > wantPath.length && seen[seen.length - 1] === seen[seen.length - 2]) seen.pop();
  let inOrder = 0; while (inOrder < wantPath.length && seen[inOrder] === wantPath[inOrder]) inOrder++;
  const times = (await P.times(page)).sort((a, b) => a - b);
  report.altN = { coldMs, inOrder, of: wantPath.length, ok: inOrder === wantPath.length, seen, want: wantPath, transitionMs: times.length ? { median: times[times.length >> 1], max: times[times.length - 1] } : null };
  if (KIND === 'b') {
    await page.keyboard.press('Alt+Digit0'); await sleep(400);
    const cdp = await ctx.cdp(page);
    const sizes = [{ name: 'stage-1080p', width: 1920, height: 1080, dpr: 1 }, { name: 'stage-4k', width: 1920, height: 1080, dpr: 2 }, { name: 'her', ...HER }];
    const layout = [];
    for (let i = 0; i < wantPath.length; i++) {
      const st = (await P.state(page)).state;
      for (const z of sizes) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: z.width, height: z.height, deviceScaleFactor: z.dpr, mobile: false });
        await sleep(250);
        const f = await P.frame(page);
        const r = await f.evaluate(([anchors]) => {
          const de = document.documentElement, off = [];
          for (const a of anchors || []) {
            const tw = a.tw != null ? a.tw : a.w - a.rdx + a.dx, th = a.th != null ? a.th : Math.min(48, Math.max(1, a.dy));
            if (a.dx < tw && a.dx + a.w > 0 && a.dy < th && a.dy + a.h > 0) continue;
            if (Math.max(a.dy - th, -(a.dy + a.h), a.dx - tw, -(a.dx + a.w)) > 32) continue;
            const p = document.querySelector(`[data-sdn="${a.pop}"]`), t = document.querySelector(`[data-sdn="${a.trig}"]`);
            if (!p || !t) continue;
            const POPUP = '[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=tree],[role=grid][aria-label]';
            if (!(p.matches(POPUP) || p.querySelector(POPUP))) continue;
            const pr = p.getBoundingClientRect(), tr = t.getBoundingClientRect();
            off.push({ gap: Math.round(Math.max(0, pr.top - tr.bottom, tr.top - pr.bottom, pr.left - tr.right, tr.left - pr.right)), inView: pr.left >= 0 && pr.top >= 0 && pr.right <= innerWidth && pr.bottom <= innerHeight });
          }
          return { over: Math.max(0, de.scrollWidth - de.clientWidth), off };
        }, [flow.states[st].anchors]);
        layout.push({ state: st, size: z.name, ...r });
        if (i === 0 || (flow.states[st].anchors || []).length) writeFileSync(join(OUT, `size-${st}-${z.name}.png`), await page.screenshot());
      }
      const s0 = await P.state(page);
      await page.keyboard.press('Alt+KeyN'); await P.after(page, s0, 3000);
    }
    report.sizes = { checked: layout.length, overflow: layout.filter(l => l.over > 2), farOverlays: layout.filter(l => l.off.some(o => o.gap > 24 || !o.inView)) };
  }
  await ctx.close();
}

// 2. Real mouse and keys, from a cold load; each step by its words.
const target = (p, c) => {
  const words = s => /Analyst/.test(s) ? new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('Analyst', '(Analyst|Expert)')) : s;
  return (typeof c === 'string' ? p.getByText(words(c), { exact: false })
    : c.sel ? p.locator(c.sel) : p.getByRole(c.role, { name: /^\/.*\/$/.test(c.name) ? new RegExp(c.name.slice(1, -1), 'i') : c.name, exact: !!c.exact })).filter({ visible: true }).nth(c.nth || 0);
};
// A menu or list that opened: how far it is from the control that opened it.
const popGap = (f, b) => f.evaluate(b => {
  const pops = [...document.querySelectorAll('[role=listbox],[role=menu]')].map(e => e.getBoundingClientRect()).filter(r => r.width > 20 && r.height > 20);
  if (!pops.length) return null;
  const gap = r => Math.max(0, r.top - (b.y + b.height), b.y - r.bottom, r.left - (b.x + b.width), b.x - r.right);
  return Math.round(Math.min(...pops.map(gap)));
}, b).catch(() => null);
for (const [label, vp] of [['capture', CAP], ['her', HER]]) {
  const { ctx, page, coldMs } = await open(vp);
  const rows = [];
  for (const [i, s] of steps.entries()) {
    const s0 = await P.state(page);
    let how = 'none', err = null, box = null;
    try {
      if (s.click) {
        const f = await P.frame(page);
        const t = target(f, s.click);
        await t.waitFor({ state: 'visible', timeout: 6000 });
        await t.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        box = await t.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
        await page.mouse.down(); await page.mouse.up();
        how = 'click';
      }
      if (s.hover) {
        const f = await P.frame(page);
        const t = target(f, s.hover);
        await t.waitFor({ state: 'visible', timeout: 6000 });
        await t.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        box = await t.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
        how = 'hover';
      }
      if (s.move) { await page.mouse.move(Math.round(s.move[0] * vp.width / CAP.width), Math.round(s.move[1] * vp.height / CAP.height), { steps: 6 }); how = 'move'; }
      if (s.type) { await page.keyboard.type(s.type, { delay: 20 }); how = 'type'; }
      if (s.enter) { await page.keyboard.press('Enter'); how = 'enter'; }
      if (s.press) { await page.keyboard.press(s.press); how = 'key'; }
      // A streamed answer: a picture while it's coming in.
      if (KIND === 'b' && (s.enter || s.press)) { await sleep(1500); const st = await page.evaluate(() => window.__sdStream || null); if (st) writeFileSync(join(OUT, `${label}-${String(i).padStart(2, '0')}-mid.png`), await page.screenshot()); }
    } catch (e) { err = e.message.split('\n')[0].slice(0, 160); }
    const s1 = await P.after(page, s0);
    const row = { i, note: s.note, how, want: want(i), got: s1 && s1.state, err };
    // A step that changed nothing live (a click into a field) passes when nothing changes here either.
    row.ok = !err && (row.want ? row.got === row.want : row.got === s0.state);
    if (box && s.click && /menu|data source|model/i.test(s.note || '')) row.menuGap = await popGap(await P.frame(page), { x: box.x, y: box.y, width: box.width, height: box.height });
    if (label === 'capture' && row.got && existsSync(refOf(row.got))) { await sleep(250); row.diff = await diff(await page.screenshot(), readFileSync(refOf(row.got))); }
    if (label === 'her') writeFileSync(join(OUT, `her-${String(i).padStart(2, '0')}.png`), await page.screenshot());
    rows.push(row);
  }
  report['mouse_' + label] = { coldMs, passed: rows.filter(r => r.ok).length, of: rows.length, rows };
  await ctx.close();
}
report.outsideRequests = outside;
writeFileSync(join(OUT, 'walk.json'), JSON.stringify(report, null, 1));
const m1 = report.mouse_capture, m2 = report.mouse_her;
const diffs = m1.rows.filter(r => r.diff).map(r => r.diff.pct).sort((a, b) => a - b);
console.log(`[${KIND}] ⌥N: ${report.altN.inOrder}/${report.altN.of} in order${report.altN.transitionMs ? `; transitions median ${report.altN.transitionMs.median} ms, max ${report.altN.transitionMs.max} ms` : ''}; cold ${report.altN.coldMs} ms`);
if (!report.altN.ok) console.log(`  ⌥N saw: ${report.altN.seen.join(' ')}`);
console.log(`mouse at capture size: ${m1.passed}/${m1.of}; pixels off vs live: median ${diffs[diffs.length >> 1]}%, max ${diffs[diffs.length - 1]}% (${diffs.length} compared)`);
console.log(`mouse at her size: ${m2.passed}/${m2.of}; menus from their control (px): ${m2.rows.filter(r => r.menuGap != null).map(r => r.menuGap).join(' ')}`);
for (const r of [...m1.rows.map(r => ({ ...r, at: 'capture' })), ...m2.rows.map(r => ({ ...r, at: 'her' }))].filter(r => !r.ok)) console.log(`  FAIL (${r.at}) step ${r.i + 1} ${r.note}: want ${r.want} got ${r.got} ${r.err || ''}`);
if (report.sizes) console.log(`sizes: ${report.sizes.checked} checks, overflow ${report.sizes.overflow.length}, overlays off their control ${report.sizes.farOverlays.length}`);
console.log(`requests outside 127.0.0.1: ${outside.length}`);
await browser.close();
if (server) server.close();
process.exit(0);
