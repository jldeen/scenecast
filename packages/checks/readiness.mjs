// The readiness check (fidelity's `ready`): a replica as she presents it, first pass, no repairs. In the installed Chrome in a real window
// off the screen (as its pictures were taken: headless draws text differently), at her window size (default 1454×674
// at 110 %: 1322×613 at a pixel ratio of 2.2) and the stage's (1920×1080 at 1× and 2×). One Chrome per pixel ratio,
// drawing at it for real (--force-device-scale-factor): an emulated ratio doesn't reach a frame from another site
// (Dec 3's rehearsal). Only the size is emulated (on Windows a window can't be bigger than the display). Seven parts:
//   next      ⌥N alone, from a cold load: every press lands on the recorded path's next screen, in order, in every app
//   mouse     the recorded path with real input, from a cold load: each click a mouse click on its control where it
//             is, each typed text typed, each Enter and Escape pressed, each app switch its ⌥ key; each lands where
//             the recording did
//   arrival   each screen reached by ⌥N looks like the same screen opened directly (a pixel compare, at most 2 % apart,
//             both settled, the mouse parked off every control at the window's right edge), and no tooltip is up
//   sizes     on each screen of the path, a live switch to the stage sizes and back, no reload: nothing runs off the
//             side, every overlay stays by its control, the page and its frames take each size, and the screen comes
//             back as it was (2 %)
//   stage     each screen of the path in a Chrome of its own at each stage size: it fits, its overlays are by their
//             controls, and no tooltip is up
//   density   every page walked, and each of its frames, draws at the size and pixel ratio under test
//   offline   nothing the replica does leaves this machine
// Writes .out/ready/ready.json and ready.md (failing pairs of pictures under .out/ready/), exits 1 on any failure.
//   node checks/readiness.mjs --demo <dir> [--url …] [--size 1322x613x2.2] [--pixel-max 0.02] [--only next,mouse,…]
import { at as __at } from '@stuntdouble/core/lib/at.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { openCaptureBrowser } from '@stuntdouble/capture/browser.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MOD = process.platform === 'win32' ? 'Control+Alt+' : 'Alt+';
const PIXEL_MAX = +arg(args, '--pixel-max', 0.02);
const only = new Set((arg(args, '--only', '') || '').split(',').filter(Boolean));
const want = id => !only.size || only.has(id);
const [hw, hh, hd] = (arg(args, '--size', '1322x613x2.2')).split('x').map(Number);
const HER = { name: 'her', width: hw, height: hh, dpr: hd };
const STAGE = [{ name: 'stage-1080p', width: 1920, height: 1080, dpr: 1 }, { name: 'stage-4k', width: 1920, height: 1080, dpr: 2 }];
const OUT = join(demo.out, 'ready');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });

// The replica server: started here if it isn't running (as fidelity does), never on the demo's own port.
let URL = arg(args, '--url', null), server = null;
const up = async u => { try { return (await fetch(new globalThis.URL('__replica/status', u))).ok; } catch (e) { return false; } };
// One asked for (--url: a static export has no status page) is walked as it is, never swapped for the demo's.
if (!URL) {
  const port = await new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  URL = `http://127.0.0.1:${port}/`;
  server = spawn(process.execPath, [__at('player/serve.mjs'), '--demo', demo.dir, '--port', String(port)], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1', REPLICA_EXIT_WITH_PARENT: '1' } });
  for (let i = 0; i < 150 && !(await up(URL)); i++) await sleep(100);
  if (!(await up(URL))) { console.log(`FAIL ready: the replica server didn't start (${URL})`); process.exit(2); }
}
const flow = await bundleFlow(URL).catch(e => { console.log(`FAIL ready: no replica at ${URL} (${e.message.split('\n')[0].slice(0, 120)})`); process.exit(2); });
const S = flow.states;
const keyOf = Object.fromEntries((flow.apps || []).filter(a => a.key).map(a => [a.id, a.key.toUpperCase()]));

// The path as she walks it: each step with its app and the screen it lands on.
const steps = [];
{ let app = (flow.beats && flow.beats[0] && flow.beats[0].active) || (flow.apps[0] || {}).id;
  for (const [i, s] of (flow.path || []).entries()) {
    if (s.app) app = s.app;
    const st = s.checkpoint && S[s.checkpoint] ? s.checkpoint : null;
    if (st && S[st].app) app = S[st].app;
    steps.push({ i, app, to: st, step: s });
  } }

const chromes = new Map();
async function chromeFor(dpr) {
  if (!chromes.has(dpr)) chromes.set(dpr, openCaptureBrowser({ flags: [`--force-device-scale-factor=${dpr}`], light: true, log: () => {} }));
  const c = await chromes.get(dpr);
  if (!c) { console.log('FAIL ready: no Chrome to walk the replica in'); process.exit(2); }
  return c;
}
const cb = await chromeFor(HER.dpr);
const outside = new Set();
const errors = [];
const parts = {};
const fail = (part, what) => (parts[part].problems.push(what), console.log(`FAIL ${part}: ${what}`));
const begin = id => (parts[id] = { problems: [], t0: Date.now() });
begin('density');
// The page at the size under test, and each of its frames at its pixel ratio: what isn't is said.
async function densityOf(page, z) {
  const bad = [];
  for (const f of page.frames()) {
    const r = await f.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, url: location.href.slice(0, 80) })).catch(() => null);
    if (!r) continue;
    const top = f === page.mainFrame();
    if (Math.abs(r.dpr - z.dpr) > 0.01) bad.push(`${top ? 'the page' : `a frame (${r.url})`} draws at ${Math.round(r.dpr * 100) / 100}×, not ${z.dpr}×`);
    if (top && (Math.abs(r.w - z.width) > 1 || Math.abs(r.h - z.height) > 1)) bad.push(`the page is ${r.w}×${r.h}, not ${z.width}×${z.height}`);
  }
  return bad;
}
async function open(vp = HER) {
  // The size emulated, the ratio left as the browser draws (0: not overridden).
  const page = await (await chromeFor(vp.dpr)).open('about:blank', { viewport: { width: vp.width, height: vp.height, dpr: 0 } });
  page.on('request', r => { const u = r.url(); if (!u.startsWith(URL) && !/^(data|blob|about|chrome-extension):/.test(u)) outside.add(u.slice(0, 160)); });
  page.on('pageerror', e => errors.push(e.message.slice(0, 200)));
  await page.goto(URL);
  await page.waitForFunction(() => window.d1 && window.d1.state && window.d1.state.active, null, { timeout: 60000 });
  await settle(page);
  for (const b of await densityOf(page, vp)) fail('density', `${vp.name} (${vp.width}×${vp.height} at ${vp.dpr}×): ${b}`);
  return page;
}
// The mouse off every control: at the window's right edge, half way down.
async function park(page) {
  const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
  await page.mouse.move(w - 2, Math.round(h / 2));
}
// Tooltips up with nothing hovered (the mouse parked), in the page and its frames: their words.
const strayTips = page => page.evaluate(() => {
  const docs = [document], out = new Set();
  for (let i = 0; i < docs.length; i++) for (const f of docs[i].querySelectorAll('iframe')) { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) {} }
  for (const d of docs) for (const el of d.querySelectorAll('[role=tooltip], .tooltip, [class*="tooltip__content" i], [class*="tooltip-content" i], [class*="tooltipcontent" i]')) {
    const r = el.getBoundingClientRect(), cs = d.defaultView.getComputedStyle(el), v = d.defaultView;
    if (r.width < 4 || r.height < 4 || cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05 || el.closest('[aria-hidden="true"]')) continue;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= v.innerWidth || r.top >= v.innerHeight) continue;
    const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (t) out.add(t);
  }
  return [...out];
});
// What doesn't fit on an app's screen: how far it runs off the side, and overlays away from their controls.
const layoutOf = (page, app) => page.evaluate(app => {
  const d = window.d1.doc(app), de = d.documentElement, out = { over: Math.max(0, de.scrollWidth - de.clientWidth), off: [] };
  for (const el of d.querySelectorAll('[data-sd-anchor]')) {
    const [trig] = el.getAttribute('data-sd-anchor').split(' ');
    const t = d.querySelector(`[data-sdn="${trig}"]`);
    if (!t) continue;
    const p = el.getBoundingClientRect(), c = t.getBoundingClientRect();
    if (!p.width || !c.width) continue;
    const gap = Math.max(0, p.top - c.bottom, c.top - p.bottom, p.left - c.right, c.left - p.right);
    const inView = p.left >= -1 && p.top >= -1 && p.right <= d.defaultView.innerWidth + 1 && p.bottom <= d.defaultView.innerHeight + 1;
    if (gap > 24 || !inView) out.off.push(`${el.getAttribute('role') || el.localName} ${Math.round(gap)} px from its control${inView ? '' : ', past the window\'s edge'}`);
  }
  return out;
}, app);
const settle = async page => { await page.evaluate(() => window.d1.idle()).catch(() => {}); await sleep(250); await page.evaluate(() => window.d1.idle()).catch(() => {}); };
const where = page => page.evaluate(() => { const s = window.d1.state; return { app: s.active, state: s.states[s.active] }; });
const go = async (page, app, state) => { await page.evaluate(([a, s]) => window.d1.go(a, s), [app, state]); await settle(page); };
let cmpPage = null;
// How much of two pictures differs (0..1), at a quarter scale, a channel off by more than 48 counting (layout-check's).
async function pixelDiff(a, b) {
  if (!cmpPage) cmpPage = await cb.open('about:blank', { viewport: { width: 400, height: 300, dpr: 1 } });
  return cmpPage.evaluate(async ([x, y]) => {
    const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + src; });
    const [A, B] = await Promise.all([load(x), load(y)]);
    const w = Math.max(1, Math.round(A.width / 4)), h = Math.max(1, Math.round(A.height / 4));
    const px = img => { const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; };
    const p = px(A), q = px(B); let off = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 48 || Math.abs(p[i + 1] - q[i + 1]) > 48 || Math.abs(p[i + 2] - q[i + 2]) > 48) off++;
    return off / (w * h);
  }, [a.toString('base64'), b.toString('base64')]);
}
const shot = async page => { await park(page); await sleep(300); await settle(page); return page.screenshot(); };

// 1 · ⌥N alone.
const reached = [];
if (want('next') || want('arrival')) {
  begin('next');
  const page = await open();
  let at = await where(page);
  const seen = [at];
  for (let n = 0; n < steps.length + 2; n++) {
    await page.keyboard.press(MOD + 'KeyN'); await settle(page);
    const now = await where(page);
    if (now.app === at.app && now.state === at.state) {
      // A step that only switches apps or fills a field without leaving the screen: one more press is the same step.
      await page.keyboard.press(MOD + 'KeyN'); await settle(page);
      const again = await where(page);
      if (again.app === at.app && again.state === at.state) break;
      at = again;
    } else at = now;
    seen.push(at);
  }
  // A screen that changes by itself a moment after it's reached (the path's next step is late) isn't one ⌥N stops on.
  const wantSeq = []; steps.forEach((s, i) => { if (s.to && !(steps[i + 1] && steps[i + 1].step.late) && !(wantSeq.length && wantSeq[wantSeq.length - 1].state === s.to && wantSeq[wantSeq.length - 1].app === s.app)) wantSeq.push({ app: s.app, state: s.to }); });
  const got = []; for (const s of seen) if (!(got.length && got[got.length - 1].state === s.state && got[got.length - 1].app === s.app)) got.push(s);
  let k = 0; while (k < wantSeq.length && got[k] && got[k].app === wantSeq[k].app && got[k].state === wantSeq[k].state) k++;
  parts.next.inOrder = k; parts.next.of = wantSeq.length;
  if (k < wantSeq.length) fail('next', `⌥N went ${got.slice(Math.max(0, k - 1), k + 2).map(s => s.app + ':' + s.state).join(' → ')}; the path goes ${wantSeq.slice(Math.max(0, k - 1), k + 2).map(s => s.app + ':' + s.state).join(' → ')} (${k} of ${wantSeq.length} in order)`);
  for (const s of got.slice(0, k)) reached.push(s);
  console.log(`next: ${k}/${wantSeq.length} screens in order by ⌥N alone`);
  await page.close();
}

// 2 · The path with real input.
if (want('mouse')) {
  begin('mouse');
  const page = await open();
  let ok = 0, tried = 0;
  for (const s of steps.slice(1)) {
    const st = s.step;
    // The screen changing by itself (late content): it has, by the time the replica is settled.
    if (st.late) {
      tried++; await settle(page);
      const now = await where(page);
      if (now.app === s.app && now.state === s.to) ok++;
      else { fail('mouse', `step ${s.i} (late): stayed on ${now.app}:${now.state}, the recording went on to ${s.app}:${s.to}`); await go(page, s.app, s.to); }
      continue;
    }
    if (!st.click && !st.type && !st.enter && !st.key && !st.app && !st.clear) continue;
    tried++;
    try {
      if (st.app && !st.click && !st.type && !st.enter && !st.key) {
        if (keyOf[st.app]) await page.keyboard.press(MOD + 'Key' + keyOf[st.app]);
        else await page.evaluate(a => window.d1.activate(a), st.app);
      }
      const m = st.click || st.type || st.enter || st.clear;
      if (m && (st.click || st.type)) {
        let r = await page.evaluate(([m, a]) => window.d1.reveal(m, a) && window.d1.locate(m, a, { visible: true }), [m, s.app]);
        if (!r || !r.w) throw new Error(`no ${JSON.stringify(m).slice(0, 120)} on ${(await where(page)).state}`);
        if (r.covered) throw new Error(`${JSON.stringify(m).slice(0, 120)} is covered everywhere on ${(await where(page)).state}`);
        await page.mouse.move(r.x, r.y, { steps: 4 }); await sleep(60);
        await page.mouse.click(r.x, r.y);
      }
      if (st.type) { await settle(page); await page.keyboard.type(st.text || '', { delay: 15 }); }
      // Text she erased: the field's text selected and deleted, as she would.
      if (st.clear) {
        const r = await page.evaluate(([m, a]) => window.d1.reveal(m, a) && window.d1.locate(m, a, { visible: true }), [st.clear, s.app]);
        if (!r || !r.w || r.covered) throw new Error(`no field ${JSON.stringify(st.clear).slice(0, 120)} on ${(await where(page)).state}`);
        await page.mouse.click(r.x, r.y);
        await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+KeyA'); await page.keyboard.press('Backspace');
      }
      if (st.enter) await page.keyboard.press('Enter');
      if (st.key) await page.keyboard.press(st.key);
      await settle(page);
      const now = await where(page);
      // Or already the screen it changes to by itself (the path's next step is late), as the recording did.
      const nx = steps[s.i + 1], movedOn = nx && nx.step.late && now.app === nx.app && now.state === nx.to;
      if (!s.to || (now.app === s.app && now.state === s.to) || movedOn) ok++;
      else {
        fail('mouse', `step ${s.i} (${Object.keys(st).filter(k => k !== 'checkpoint').join(' ')}): landed on ${now.app}:${now.state}, the recording on ${s.app}:${s.to}`);
        await go(page, s.app, s.to); await page.evaluate(a => window.d1.activate(a), s.app);
      }
    } catch (e) {
      fail('mouse', `step ${s.i}: ${e.message.split('\n')[0].slice(0, 200)}`);
      if (s.to) { await go(page, s.app, s.to).catch(() => {}); await page.evaluate(a => window.d1.activate(a), s.app).catch(() => {}); }
    }
  }
  parts.mouse.passed = ok; parts.mouse.of = tried;
  console.log(`mouse: ${ok}/${tried} steps land where the recording did`);
  await page.close();
}

// 3 · Arrival: reached by ⌥N, and opened directly.
if (want('arrival') && reached.length) {
  begin('arrival');
  const page = await open(), direct = await open();
  const done = new Set([`${reached[0].app}:${reached[0].state}`]);
  for (const r of reached.slice(1)) {
    await page.keyboard.press(MOD + 'KeyN'); await settle(page);
    const now = await where(page);
    const k = `${now.app}:${now.state}`;
    if (done.has(k)) continue;
    done.add(k);
    await go(direct, now.app, now.state); await direct.evaluate(a => window.d1.activate(a), now.app); await settle(direct);
    const a = await shot(page), b = await shot(direct);
    for (const [pg, how] of [[page, 'reached by ⌥N'], [direct, 'opened directly']]) for (const t of await strayTips(pg)) fail('arrival', `${k} ${how}: a tooltip is up with nothing hovered ("${t}")`);
    const d = await pixelDiff(a, b);
    if (d > PIXEL_MAX) {
      writeFileSync(join(OUT, `${now.state}-arrived.png`), a); writeFileSync(join(OUT, `${now.state}-direct.png`), b);
      fail('arrival', `${k}: reached by ⌥N it looks ${(d * 100).toFixed(1)} % different from opening it directly (${now.state}-*.png)`);
    }
    void r;
  }
  parts.arrival.screens = done.size;
  console.log(`arrival: ${done.size} screens compared`);
  await page.close(); await direct.close();
}

// 4 · Stage sizes, switched live and back (emulated, as a display change gives a page; the window stays hers).
const screens = [...new Map(steps.filter(s => s.to).map(s => [`${s.app}:${s.to}`, s])).values()];
if (want('sizes')) {
  begin('sizes');
  const page = await open();
  const cdp = await cb.ctx.newCDPSession(page);
  // Her size again is her window's: its size, the ratio the browser draws at.
  const set = z => cdp.send('Emulation.setDeviceMetricsOverride', { width: z.width, height: z.height, deviceScaleFactor: z === HER ? 0 : z.dpr, mobile: false });
  // A picture through the session that set the size (one through another puts that one's size back).
  const pic = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64');
  let checked = 0;
  for (const s of screens) {
    await go(page, s.app, s.to); await page.evaluate(a => window.d1.activate(a), s.app); await settle(page);
    const before = await shot(page);
    for (const z of [...STAGE, HER]) {
      await set(z); await sleep(350); await settle(page);
      const r = await layoutOf(page, s.app);
      checked++;
      for (const b of await densityOf(page, z)) fail('sizes', `${s.app}:${s.to} at ${z.name}: ${b}`);
      if (r.over > 2) fail('sizes', `${s.app}:${s.to} at ${z.name}: runs ${r.over} px off the side`);
      for (const o of r.off) fail('sizes', `${s.app}:${s.to} at ${z.name}: ${o}`);
      if (r.over > 2 || r.off.length) writeFileSync(join(OUT, `${s.to}-${z.name}.png`), await pic());
    }
    const after = await shot(page);
    const d = await pixelDiff(before, after);
    if (d > PIXEL_MAX) { writeFileSync(join(OUT, `${s.to}-before.png`), before); writeFileSync(join(OUT, `${s.to}-after.png`), after); fail('sizes', `${s.app}:${s.to}: after the stage sizes and back it looks ${(d * 100).toFixed(1)} % different (${s.to}-before/after.png)`); }
  }
  parts.sizes.checked = checked;
  console.log(`sizes: ${checked} live switches on ${screens.length} screens`);
  await page.close();
}

// 5 · Each stage size in a Chrome of its own, drawing at its pixel ratio for real (frames too).
if (want('stage')) {
  begin('stage');
  let checked = 0;
  for (const z of STAGE) {
    const page = await open(z);
    for (const s of screens) {
      await go(page, s.app, s.to); await page.evaluate(a => window.d1.activate(a), s.app); await park(page); await settle(page);
      const r = await layoutOf(page, s.app);
      checked++;
      if (r.over > 2) fail('stage', `${s.app}:${s.to} at ${z.name}: runs ${r.over} px off the side`);
      for (const o of r.off) fail('stage', `${s.app}:${s.to} at ${z.name}: ${o}`);
      for (const t of await strayTips(page)) fail('stage', `${s.app}:${s.to} at ${z.name}: a tooltip is up with nothing hovered ("${t}")`);
      if (r.over > 2 || r.off.length) writeFileSync(join(OUT, `${s.to}-${z.name}-own.png`), await page.screenshot());
    }
    await page.close();
  }
  parts.stage.checked = checked;
  console.log(`stage: ${checked} screens at ${STAGE.length} sizes, each in its own Chrome`);
}
console.log(`density: ${parts.density.problems.length ? parts.density.problems.length + ' pages off' : 'every page and frame at the size and ratio under test'}`);

// 6 · Offline.
begin('offline');
for (const u of outside) fail('offline', `a request left this machine: ${u}`);

const pass = Object.values(parts).every(p => !p.problems.length);
const report = { demo: demo.name, at: new Date().toISOString(), url: URL, size: HER, stage: STAGE, pass, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, { ...v, secs: Math.round((Date.now() - v.t0) / 100) / 10, t0: undefined }])), pageErrors: errors.slice(0, 20) };
writeFileSync(join(OUT, 'ready.json'), JSON.stringify(report, null, 1));
writeFileSync(join(OUT, 'ready.md'), `# ${demo.cfg.title || demo.name} · ready\n\n${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${pass ? 'passes' : 'fails'} · her window ${HER.width}×${HER.height} at ${HER.dpr}, then 1920×1080 at 1× and 2×\n\n` +
  Object.entries(report.parts).map(([k, v]) => `## ${k}: ${v.problems.length ? 'fails' : 'passes'}\n\n${v.problems.map(p => `- ${p}`).join('\n') || '- nothing wrong'}\n`).join('\n'));
console.log(pass ? 'ready: passes' : `ready: ${Object.values(parts).reduce((n, p) => n + p.problems.length, 0)} problems (.out/ready/ready.md)`);
for (const c of chromes.values()) { const b = await c; if (b) await b.close(); }
if (server) server.kill();
process.exit(pass ? 0 : 1);
