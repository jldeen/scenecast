// Architecture B (experiment): direct HTML checkpoints. Records what the presenter actually does in one live window and
// writes the replica as it goes: no sweeps, no other windows, no reconstruction of earlier screens.
//  - Each time the page settles after one of her clicks or keys: one complete checkpoint (the existing serializer, with
//    recording-scoped node ids), written at once as cp/<id>.html with shared stylesheets and files.
//  - The trigger is the node she hit, by its id in the checkpoint she hit it on (instrument.js), never a selector.
//  - Resource bodies from the browser's own downloads (CDP Network); a GET only for what it doesn't have.
//  - The read-only guard (browser.mjs) from the first request: nothing that isn't a read leaves, unless the capture
//    profile's allow-list names it (its app's reads that use POST).
//   node experiments/checkpoints/record.mjs --demo <dir with demo.json> --out <replica dir>
//     [--steps <steps.json>]   a scripted presenter (drive-track.mjs's step format); else --manual: she clicks, Enter stops
//     [--app <id>] [--profile <name|dir>] [--fixture <chatPort>] [--no-shots] [--viewport 1600x900x2]
import { openCaptureBrowser, profileDir, resolveTenant, tenantVerdict } from '@stuntdouble/capture/browser.mjs';
import { bundle } from './bundle.mjs';
import { scrubTree } from './scrub.mjs';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = (k, d = null) => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const T0 = Date.now();
const log = m => console.log(`${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s ${m}`);

const demoDir = resolve(arg('demo'));
const OUT = resolve(arg('out'));
// OUT and OUT.private are emptied first: never a folder that is, holds or sits in the demo, and never one with files
// this tool didn't write (its checkpoints, cp/, beside its flow.json say it did; a built demo has a flow.json too).
{
  const within = (a, b) => { const r = relative(b, a); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  for (const o of [OUT, OUT + '.private']) {
    if (within(o, demoDir) || within(demoDir, o)) { console.error(`${o} is, holds or is in the demo ${demoDir}: another folder`); process.exit(1); }
    if (existsSync(o) && readdirSync(o).length && !(existsSync(join(OUT, 'flow.json')) && existsSync(join(OUT, 'cp')))) { console.error(`${o} has files this tool didn't write: an empty or new folder`); process.exit(1); }
  }
}
const cfg = JSON.parse(readFileSync(join(demoDir, 'demo.json'), 'utf8'));
const app = arg('app') ? cfg.apps.find(a => a.id === arg('app')) : cfg.apps[0];
const steps = arg('steps') ? JSON.parse(readFileSync(resolve(arg('steps')), 'utf8')).filter(s => !s.app || s.app === app.id) : null;
const busy = (cfg.record && cfg.record.busy) || [];
// Which busy marks mean an answer streaming in (replayed with its timing), not a page loading (skipped: the replica
// lands on the loaded page at once). demo.json record.stream, else the busy marks that read like an answer's.
const streamMarks = ((cfg.record && cfg.record.stream) || busy.filter(b => /stop|working on it|generating|thinking/i.test(b.text || b.sel || ''))).map(b => b.text || b.sel);
const vpArg = arg('viewport');
const viewport = vpArg ? (([w, h, d]) => ({ width: +w, height: +h, dpr: +d || 1 }))(vpArg.split('x')) : cfg.viewport || { width: 1600, height: 900, dpr: 2 };
const shots = !arg('no-shots');
let fixture = null;
if (arg('fixture')) {
  const { startFixture } = await import('../../examples/fixture-app/server.mjs');
  const p = +arg('fixture');
  fixture = startFixture({ chatPort: p, adminPort: p + 1 });
  app.url = app.url.replace(/127\.0\.0\.1:\d+/, `127.0.0.1:${p}`);
}

// The capture profile's own settings (tenant, account, allow-list), as the capture host reads them.
const capName = arg('profile') || (cfg.capture && cfg.capture.profile) || null;
let capCfg = {};
if (capName && /^[\w.-]+$/.test(capName)) { try { capCfg = JSON.parse(readFileSync(profileDir(capName) + '.json', 'utf8')); } catch (e) {} }
capCfg = { ...capCfg, ...(cfg.capture || {}) };

// The page half: the existing serializer, with ids.
const serSrc = readFileSync(fileURLToPath(import.meta.resolve('@stuntdouble/capture/serialize.js')), 'utf8').replace(/^\/\/.*\n/gm, '').trim();
const hook = "const attrs = (el) => {\n    const tag = el.localName;\n    let s = '';";
if (!serSrc.includes(hook)) throw new Error('serialize.js changed: the id hook no longer fits');
const SER = serSrc.replace(hook, "const attrs = (el) => {\n    const tag = el.localName;\n    let s = opts.ids && window.__sdIdOf ? ' data-sdn=\"' + window.__sdIdOf(el) + '\"' : '';").replace(/;\s*$/, '');
const INSTR = readFileSync(join(here, 'instrument.js'), 'utf8').replace('const SER = __SER__;', () => 'const SER = ' + SER + ';');

// A copy of the signed-in profile, never the profile itself (another recorder may want it; nothing here changes it).
let profile = null, copyMs = 0, keepCopy = false;
if (arg('profile-copy') && existsSync(resolve(arg('profile-copy')))) { profile = resolve(arg('profile-copy')); keepCopy = true; log(`profile copy kept from before: ${profile}`); }
else if (capName && !fixture) {
  const src = /^[\w.-]+$/.test(capName) ? profileDir(capName) : resolve(capName.replace(/^~/, homedir()));
  profile = arg('profile-copy') ? resolve(arg('profile-copy')) : mkdtempSync(join(tmpdir(), 'sd-b-profile-'));
  keepCopy = !!arg('profile-copy');
  mkdirSync(profile, { recursive: true });
  const t = Date.now();
  // Its caches stay behind (they fill again as it loads): the sign-in, storage and service workers come.
  const skip = ['Singleton*', 'DevToolsActivePort', 'chrome.log', 'Cache', 'Code Cache', 'GPUCache', 'GraphiteDawnCache', 'GrShaderCache', 'ShaderCache', 'component_crx_cache', 'BrowserMetrics*'];
  const r = spawnSync('rsync', ['-a', ...skip.flatMap(x => ['--exclude', x]), src + '/', profile + '/']);
  if (r.status !== 0) { if (!keepCopy) rmSync(profile, { recursive: true, force: true }); console.error('profile copy failed: ' + r.stderr); process.exit(1); }
  copyMs = Date.now() - t;
  log(`profile copy ${src} → ${profile} (${(copyMs / 1000).toFixed(1)} s)`);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'ref'), { recursive: true });
// What's never served: rrweb's whole raw recording and every address the take used (with its query string).
const PRIV = OUT + '.private';
rmSync(PRIV, { recursive: true, force: true });
mkdirSync(PRIV, { recursive: true });


const cb = await openCaptureBrowser({ profile, channel: 'chrome', window: arg('manual') ? 'visible' : 'auto', viewport, light: true, log: m => log(m) });
const dropCopy = () => { if (profile && !keepCopy) try { rmSync(profile, { recursive: true, force: true }); } catch (e) {} };
if (!cb) { dropCopy(); console.error('no capture browser'); process.exit(1); }
// However it ends (an error, Ctrl+C, a refusal), the signed-in copy goes: after the browser's own exit handler, which
// stops the browser first.
process.on('exit', dropCopy);
const cleanup = async () => { await cb.close().catch(() => {}); dropCopy(); if (fixture) fixture.close(); };

// Read-only from the first request.
// Sign-in's own token refresh (an SPA's MSAL posts its refresh token) is a read of her session, not a tenant write.
const SIGN_IN = '/^POST login\\.microsoftonline\\.com\\/[^/]+\\/oauth2\\/v2\\.0\\/token$/';
const guard = await cb.guard({ hosts: null, allow: [...(capCfg.allow || []), SIGN_IN], mode: 'hold' });
if (capCfg.account) await cb.pinAccount({ loginHint: capCfg.account, domainHint: capCfg.domainHint || null });

const page = await cb.open('about:blank');
const B = bundle(OUT, {
  log,
  fetchMissing: async url => { const r = await page.request.get(url, { timeout: 30000, failOnStatusCode: false }); if (!r.ok()) return null; return { body: await r.body(), mime: r.headers()['content-type'] || '' }; },
});

// The browser's own downloads: bodies of stylesheets, images, fonts and media only.
const net = await cb.ctx.newCDPSession(page);
await net.send('Network.enable', { maxTotalBufferSize: 400e6, maxResourceBufferSize: 60e6 });
const KEEP = /^(Stylesheet|Image|Font|Media)$/;
const want = new Map(), inflight = new Map();
let netAt = Date.now(), netBodies = 0, netBodyMs = 0;
net.on('Network.requestWillBeSent', e => { if (/^(XHR|Fetch|Document)$/.test(e.type || '')) inflight.set(e.requestId, Date.now()); });
net.on('Network.responseReceived', e => { const mime = e.response.mimeType || ''; if (KEEP.test(e.type) || /^(image|font)\/|css/.test(mime)) want.set(e.requestId, { url: e.response.url, mime, status: e.response.status }); });
const done = async e => {
  if (inflight.delete(e.requestId)) netAt = Date.now();
  const w = want.get(e.requestId); if (!w) return; want.delete(e.requestId);
  if (w.status !== 200 || B.has(w.url) || e.errorText) return;
  const t = Date.now();
  try { const b = await net.send('Network.getResponseBody', { requestId: e.requestId }); B.keep(w.url, Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8'), w.mime); netBodies++; } catch (x) {}
  netBodyMs += Date.now() - t;
};
net.on('Network.loadingFinished', done);
net.on('Network.loadingFailed', done);
const netQuiet = ms => { const now = Date.now(); return ![...inflight.values()].some(t => now - t < 15000) && now - netAt >= ms; };

// Memory and CPU of this browser (its processes have the profile folder in their command line).
const peak = { rssMB: 0, cpu: 0 };
const sampler = setInterval(() => {
  const r = spawnSync('bash', ['-c', `ps -axo rss=,%cpu=,command= | grep -F -- '${cb.dir || profile || 'sd-b-'}' | grep -v grep | awk '{r+=$1; c+=$2} END {print r, c}'`], { encoding: 'utf8' });
  const [rss, cpu] = (r.stdout || '0 0').trim().split(/\s+/).map(Number);
  peak.rssMB = Math.max(peak.rssMB, Math.round(rss / 1024)); peak.cpu = Math.max(peak.cpu, Math.round(cpu));
}, 1000);

// Messages from the page: her events, and checkpoints taken in the page itself (before a click on something new).
const events = [], pending = [], states = {}, edges = [], path = [], timeline = [];
let nCk = 0, evCount = 0, cur = null, lastEvAt = 0, curStep = null;
const preMs = [], epochSeq = new Map(), preWaiting = new Map();
const ckId = () => 'c' + String(++nCk).padStart(3, '0');
const norm = h => createHash('sha1').update(h.replace(/ data-sdn="\d+"/g, '')).digest('hex');
const idSeq = h => [...h.matchAll(/ data-sdn="(\d+)"/g)].map(m => +m[1]);
// Pending events end in this checkpoint: one edge each, from the checkpoint they were made on.
// The checkpoint each event was made on is looked up when its edge is made (it may have been registered meanwhile).
const close = to => { for (const e of pending.splice(0)) { const base = (e.ckKey && epochSeq.get(e.ckKey)) || null; if (!base) e.unresolved = true; edges.push({ from: base || cur, to, trigger: e, step: e.step }); } };
// Nothing from the page counts until her tenant is checked and the start screen is being taken (a sign-in page, an
// account picker, another tenant's app is never kept).
let armed = false;
const enter = (id, why) => { path.push({ state: id, why, step: curStep }); cur = id; };
await page.exposeBinding('__sdEmit', async (src, m) => {
  if (src.frame !== page.mainFrame() || !armed) return;
  if (m.kind === 'pre') {
    // The page took a checkpoint as her pointer went down on something new: it's the state her click starts from.
    const id = ckId();
    epochSeq.set(`${m.epoch}:${m.seq}`, id);
    preWaiting.set(`${m.epoch}:${m.seq}`, id);
    preMs.push(m.ms);
    close(id); enter(id, 'pre');
    timeline.push({ at: Date.now() - T0, what: 'pre', id, ms: m.ms });
  } else if (m.kind === 'ckpt' && m.reason === 'pre') {
    const k = `${m.epoch}:${m.seq}`, id = preWaiting.get(k);
    const info = await B.checkpoint(id, [{ ...m, key: 'main' }]);
    addState(id, info, m, 'pre');
    preWaiting.delete(k);
  } else if (m.kind === 'ev') {
    evCount++; lastEvAt = Date.now();
    const e = { ...m, ckKey: m.ck ? `${m.epoch}:${m.ck.seq}` : null, step: curStep };
    events.push(e); pending.push(e);
    timeline.push({ at: Date.now() - T0, what: 'event', type: m.type, label: m.label, key: m.key, known: m.known });
  } else if (m.kind === 'err') log(`page: ${m.where}: ${m.msg}`);
});
// A state: its checkpoint, unless it's the very same document as one already kept (then that one, with this one's
// ids mapped onto it by position).
const byNorm = new Map();
function addState(id, info, doc, why) {
  epochSeq.set(`${doc.epoch}:${doc.seq}`, id);
  const n = norm(doc.html);
  const same = byNorm.get(n);
  let map = null;
  if (same && same !== id) {
    const a = idSeq(doc.html), b = idSeq(states[same].html || '');
    if (a.length === b.length) { map = new Map(); a.forEach((x, i) => { if (x !== b[i]) map.set(x, b[i]); }); }
  } else byNorm.set(n, id);
  states[id] = { id, ...info, why, anchors: doc.anchors || [], focus: doc.focus, same: same || id, map, html: same ? null : doc.html, epoch: doc.epoch, seq: doc.seq };
  if (map && states[id].anchors.length) states[id].anchors = states[id].anchors.map(a => ({ ...a, pop: map.get(a.pop) || a.pop, trig: map.get(a.trig) || a.trig }));
}

// Architecture C alongside (--rrweb <rrweb.umd.min.cjs>): rrweb records the same page the whole time, in the main frame,
// its events sent out in batches; nothing else changes.
const rrPath = arg('rrweb');
const rr = { chunks: [], bytes: 0, batches: 0 };
if (rrPath) {
  await page.exposeBinding('__sdRr', (src, json) => { if (!armed) return; rr.chunks.push(json); rr.bytes += json.length; rr.batches++; });
  const umd = readFileSync(resolve(rrPath), 'utf8');
  await page.addInitScript({ content: `(() => { if (window.top !== window) return; ${umd}\n;const buf = []; window.__sdRrStop = rrweb.record({ emit(e) { buf.push(e); }, inlineStylesheet: true, collectFonts: true, recordCanvas: false, sampling: { mousemove: 50, scroll: 100, input: 'last' } }); window.__sdRrFlush = () => { if (buf.length && window.__sdRr) window.__sdRr(JSON.stringify(buf.splice(0))); }; setInterval(window.__sdRrFlush, 500); })();` });
}
await net.send('Performance.enable').catch(() => {});
await page.addInitScript({ content: INSTR });
log(`opening ${app.url}`);
await page.goto(app.url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log('goto: ' + e.message.split('\n')[0]));
await page.evaluate(INSTR).catch(() => {});

// Signed in to the demo's tenant, and no other, before anything is kept.
if (capCfg.tenant && !fixture) {
  let wantT;
  try { wantT = await resolveTenant(capCfg.tenant); } catch (e) { log(`the demo's tenant: ${e.message}`); await cleanup(); process.exit(3); }
  let tv, t = Date.now();
  do { await sleep(2000); tv = tenantVerdict(await cb.tenantsOf({ [app.id]: page }), wantT); } while (!tv.ok && !tv.other && Date.now() - t < 60000);
  if (!tv.ok) {
    log('refusing to capture: ' + tv.why + ' (at ' + page.url().slice(0, 120) + ')');
    log('guard held: ' + JSON.stringify(guard.held().slice(0, 12).map(h => `${h.method} ${h.host}${h.path}`)));
    rmSync(OUT, { recursive: true, force: true }); rmSync(PRIV, { recursive: true, force: true });
    await cleanup(); process.exit(3);
  }
  log(`tenant ok (${(Date.now() - t) / 1000} s)`);
}

const settle = async ({ quietMs = 500, maxMs = 15000, minMs = 150 } = {}) => {
  const t0 = Date.now(); let q = null, wasBusy = null;
  await sleep(minMs);
  while (Date.now() - t0 < maxMs) {
    q = await page.evaluate(b => window.__sdQuiet ? window.__sdQuiet(b) : null, busy).catch(() => null);
    if (q && q.busy && streamMarks.includes(q.busy)) wasBusy = q.busy;
    if (!q) { await page.evaluate(INSTR).catch(() => {}); }
    else if (q.mut >= quietMs && !q.anims && !q.busy && q.fonts === 'loaded' && q.ready !== 'loading' && netQuiet(quietMs)) return { ok: true, ms: Date.now() - t0, q, wasBusy };
    await sleep(60);
  }
  return { ok: false, ms: Date.now() - t0, q, wasBusy };
};

// Visible child frames on http(s), keyed before the page is written (the serializer points an <iframe> at its frame by
// data-d1-frame), and a frame keeps its key from one checkpoint to the next, as the driver keeps them (frameKeys).
async function frameKeys() {
  const keys = new Map(), used = new Set(), fresh = [];
  for (const f of page.frames()) {
    if (f === page.mainFrame() || !/^https?:/.test(f.url())) continue;
    try {
      const el = await f.frameElement();
      const box = await el.boundingBox();
      if (!box || box.width < 20 || box.height < 20) continue;
      const k = await el.getAttribute('data-d1-frame');
      if (k && !used.has(k)) { used.add(k); keys.set(f, k); } else fresh.push([f, el]);
    } catch (e) {}
  }
  let n = 0;
  for (const [f, el] of fresh) { while (used.has('f' + n)) n++; const k = 'f' + n; used.add(k); try { await el.evaluate((e, kk) => e.setAttribute('data-d1-frame', kk), k); keys.set(f, k); } catch (e) {} }
  return keys;
}
async function frameDocs(keys) {
  const out = [];
  for (const [f, k] of keys) {
    try { await f.evaluate(INSTR).catch(() => {}); out.push({ key: k, ...(await f.evaluate(() => window.__sdTake('frame'))) }); } catch (e) {}
  }
  return out;
}

const ckTimes = [];
async function checkpoint(why, wasBusy = null) {
  const id = ckId();
  const n0 = edges.length;
  close(id);
  // The app showed its busy marker on the way here (an answer streaming in): this transition is replayed with its
  // recorded changes and timing (rrweb), ending on this checkpoint.
  if (wasBusy) for (const e of edges.slice(n0)) e.stream = { busy: wasBusy, from: e.trigger.t, to: Date.now() };
  enter(id, why);
  const t0 = Date.now();
  const keys = await frameKeys();
  const main = await page.evaluate(r => window.__sdTake(r), 'settle');
  epochSeq.set(`${main.epoch}:${main.seq}`, id);
  if (rrPath) await page.evaluate(() => { try { rrweb.record.takeFullSnapshot(true); } catch (e) {} }).catch(() => {});
  const frames = await frameDocs(keys);
  const serMs = Date.now() - t0;
  const t1 = Date.now();
  const info = await B.checkpoint(id, [{ ...main, key: 'main' }, ...frames]);
  const writeMs = Date.now() - t1;
  addState(id, info, main, why);
  const st = states[id];
  let shotMs = 0;
  if (shots && st.same === id) { const t2 = Date.now(); writeFileSync(join(OUT, 'ref', id + '.png'), await page.screenshot()); shotMs = Date.now() - t2; }
  ckTimes.push({ id, same: st.same, wall: t0, syncMs: main.syncMs, serMs, writeMs, shotMs, bytes: main.html.length, frames: frames.length });
  timeline.push({ at: Date.now() - T0, what: 'checkpoint', id, same: st.same, syncMs: main.syncMs, serMs, writeMs, shotMs });
  log(`checkpoint ${id}${st.same !== id ? ` = ${st.same}` : ''} (${why}): walk ${main.syncMs} ms, serialize ${serMs} ms, write ${writeMs} ms${shotMs ? `, ref shot ${shotMs} ms` : ''}, ${Math.round(main.html.length / 1024)} KB`);
  return id;
}

// The loop: after her action, the page settles, then one checkpoint. She's never held: a click before then is caught
// by the page half (a checkpoint of the page as it was under her pointer).
let running = true, lastCkEv = -1, settleLog = [];
let loopError = null;
const loopDone = (async () => {
  armed = true;
  const s = await settle({ quietMs: 800, maxMs: 30000 });
  settleLog.push({ step: 'start', ...s, q: undefined });
  await checkpoint('start');
  lastCkEv = evCount;
  while (running) {
    if (evCount > lastCkEv) {
      const at = evCount;
      const s = await settle();
      settleLog.push({ step: curStep, ok: s.ok, ms: s.ms, busy: s.q && s.q.busy });
      if (evCount === at || Date.now() - lastEvAt > 3000) { await checkpoint('settle', s.wasBusy); lastCkEv = at; }
    } else await sleep(40);
  }
})().catch(e => { loopError = e.message.split('\n')[0]; log('recorder stopped: ' + loopError); running = false; lastCkEv = Infinity; });
const waitCk = async (afterEv, maxMs = 45000) => { const t = Date.now(); while (Date.now() - t < maxMs) { if (lastCkEv >= afterEv && evCount >= afterEv) return true; await sleep(50); } return false; };

// The presenter.
const stepLog = [];
const target = (p, c) => (typeof c === 'string' ? p.getByText(c, { exact: false })
  : c.sel ? p.locator(c.sel) : p.getByRole(c.role, { name: /^\/.*\/$/.test(c.name) ? new RegExp(c.name.slice(1, -1), 'i') : c.name, exact: !!c.exact })).filter({ visible: true }).nth(c.nth || 0);
while (lastCkEv < 0) await sleep(100);
if (steps) {
  for (const [i, s] of steps.entries()) {
    curStep = i;
    const before = evCount, t0 = Date.now();
    try {
      if (s.click) {
        const t = target(page, s.click);
        await t.waitFor({ state: 'visible', timeout: 30000 });
        await t.click({ timeout: 8000 }).catch(async e => { const b = await t.boundingBox(); if (!b) throw e; await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); });
      }
      if (s.hover) { const t = target(page, s.hover); await t.waitFor({ state: 'visible', timeout: 30000 }); await t.hover({ timeout: 8000 }); }
      if (s.move) await page.mouse.move(s.move[0], s.move[1], { steps: 6 });
      if (s.type) await page.keyboard.type(s.type, { delay: 25 });
      if (s.press) await page.keyboard.press(s.press);
      if (s.enter) await page.keyboard.press('Enter');
      if (s.waitFor) await target(page, s.waitFor).waitFor({ state: 'visible', timeout: 30000 });
    } catch (e) { log(`step ${i + 1} (${s.note || ''}): ${e.message.split('\n')[0]}`); stepLog.push({ i, note: s.note, error: e.message.split('\n')[0] }); break; }
    const acted = Date.now();
    // Her events reach the recorder; then its checkpoint.
    // A hover or a move reports nothing unless something showed (or went): a short wait, then on.
    for (let k = 0; k < ((s.hover || s.move) ? 60 : 40) && evCount === before; k++) await sleep(25);
    const ok = evCount === before && (s.hover || s.move) ? true : await waitCk(evCount);
    stepLog.push({ i, note: s.note, actMs: acted - t0, readyMs: Date.now() - acted, events: evCount - before, ok });
    log(`step ${i + 1}: ${s.note || ''} → ${cur} (${Date.now() - acted} ms to its checkpoint)`);
  }
} else {
  log('recording: use the window; press Enter here to stop');
  await new Promise(r => process.stdin.once('data', r));
}
const stopAt = Date.now();
running = false;
await loopDone;
// Checkpoints the page took itself, still on their way.
for (let k = 0; k < 100 && preWaiting.size; k++) await sleep(50);
const stopMs = Date.now() - stopAt;
clearInterval(sampler);
const perf = Object.fromEntries(((await net.send('Performance.getMetrics').catch(() => ({ metrics: [] }))).metrics || []).filter(m => /^(TaskDuration|ScriptDuration|LayoutDuration|RecalcStyleDuration|JSHeapUsedSize)$/.test(m.name)).map(m => [m.name, +m.value.toFixed(2)]));
if (rrPath) {
  await page.evaluate(() => window.__sdRrFlush && window.__sdRrFlush()).catch(() => {});
  await sleep(300);
  mkdirSync(join(OUT, 'rrweb'), { recursive: true });
  const evs = rr.chunks.flatMap(c => JSON.parse(c));
  writeFileSync(join(PRIV, 'rrweb-events.json'), JSON.stringify(evs));
  const kinds = {}; for (const e of evs) { const k = e.type === 3 ? 'inc' + e.data.source : 't' + e.type; kinds[k] = (kinds[k] || 0) + 1; }
  rr.events = evs.length; rr.kinds = kinds; rr.fullSnapshots = evs.filter(e => e.type === 2).map(e => JSON.stringify(e).length);
  delete rr.chunks;
  log(`rrweb: ${evs.length} events, ${(rr.bytes / 1e6).toFixed(1)} MB, ${rr.fullSnapshots.length} full snapshots`);
}
const assetMap = Object.fromEntries([...B.assets()].filter(([, v]) => v));
writeFileSync(join(PRIV, 'assets.json'), JSON.stringify(assetMap, null, 1));

// The flow: states (one per distinct document), edges (her triggers, with their ids on the state kept), the path.
const kept = Object.values(states).filter(s => s.same === s.id);
const sameOf = id => (states[id] ? states[id].same : id);
const tr = (id, x) => (states[id] && states[id].map && states[id].map.get(x)) || x;
const flowPath = [];
for (const p of path) { if (!states[p.state]) continue; const s = sameOf(p.state); if (!flowPath.length || flowPath[flowPath.length - 1].state !== s) flowPath.push({ ...p, state: s }); }
const flow = {
  kind: 'checkpoints', version: 1, name: cfg.name, title: cfg.title, app: app.id, viewport,
  states: Object.fromEntries(kept.map(s => [s.id, { file: s.file, url: s.url, title: s.title, viewport: s.viewport, scroll: s.scroll, anchors: s.anchors, why: s.why }])),
  edges: edges.filter(e => e.from && states[e.to] && states[e.from]).map(e => ({ from: sameOf(e.from), to: sameOf(e.to), type: e.trigger.type, key: e.trigger.key, code: e.trigger.code,
    act: tr(e.from, e.trigger.act), chain: e.trigger.chain.map(x => tr(e.from, x)), label: e.trigger.label, role: e.trigger.role, tag: e.trigger.tag, rect: e.trigger.rect, step: e.step,
    unresolved: !!e.trigger.unresolved, known: e.trigger.known, noop: sameOf(e.from) === sameOf(e.to), ...(e.stream && rrPath ? { stream: e.stream } : {}) })),
  path: flowPath,
};
// Streamed transitions: rrweb's events from the full snapshot at the checkpoint they start on, to the one they end on,
// with every address the take used pointed at its local file.
if (rrPath) {
  const evs = JSON.parse(readFileSync(join(PRIV, 'rrweb-events.json'), 'utf8'));
  const urls = Object.keys(assetMap).sort((a, b) => b.length - a.length);
  flow.edges.forEach((e, i) => {
    if (!e.stream) return;
    const full = evs.filter(x => x.type === 2 && x.timestamp <= e.stream.from).pop();
    if (!full) { delete e.stream; return; }
    const k = evs.indexOf(full);
    const meta = evs.slice(0, k).filter(x => x.type === 4).pop();
    const seg = [...(meta ? [{ ...meta, timestamp: full.timestamp }] : []), ...evs.slice(k).filter(x => x.timestamp <= e.stream.to + 50)];
    let txt = JSON.stringify(seg);
    for (const u of urls) txt = txt.split(u).join('../' + assetMap[u]);
    writeFileSync(join(OUT, 'rrweb', `seg-${i}.json`), txt);
    e.stream = { ...e.stream, file: `rrweb/seg-${i}.json`, startAt: e.stream.from - full.timestamp, ms: e.stream.to - e.stream.from, events: seg.length, bytes: txt.length };
  });
  cpSync(resolve(rrPath), join(OUT, 'rrweb', 'rrweb.js'));
  cpSync(join(dirname(resolve(rrPath)), 'style.css'), join(OUT, 'rrweb', 'rrweb.css'));
}
writeFileSync(join(OUT, 'flow.json'), JSON.stringify(flow, null, 1));
for (const f of ['index.html', 'player.js']) cpSync(join(here, 'player', f), join(OUT, f));

const sum = a => a.reduce((x, y) => x + y, 0);
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
const stats = {
  wallSecs: +((stopAt - T0) / 1000).toFixed(1), profileCopySecs: +(copyMs / 1000).toFixed(1), stopSecs: +(stopMs / 1000).toFixed(1),
  checkpoints: ckTimes.length, preCheckpoints: preMs.length, states: kept.length, edges: flow.edges.length, noopEdges: flow.edges.filter(e => e.noop).length, unresolved: flow.edges.filter(e => e.unresolved).length,
  walkMs: { median: q(ckTimes.map(c => c.syncMs), 0.5), p95: q(ckTimes.map(c => c.syncMs), 0.95), max: Math.max(0, ...ckTimes.map(c => c.syncMs)) },
  serializeMs: { median: q(ckTimes.map(c => c.serMs), 0.5), p95: q(ckTimes.map(c => c.serMs), 0.95), max: Math.max(0, ...ckTimes.map(c => c.serMs)), total: sum(ckTimes.map(c => c.serMs)) },
  writeMs: { median: q(ckTimes.map(c => c.writeMs), 0.5), max: Math.max(0, ...ckTimes.map(c => c.writeMs)), total: sum(ckTimes.map(c => c.writeMs)) },
  refShotMs: { total: sum(ckTimes.map(c => c.shotMs)) },
  presenterBlockedMs: { preCheckpoints: sum(preMs), max: Math.max(0, ...preMs) },
  settle: { median: q(settleLog.map(s => s.ms), 0.5), p95: q(settleLog.map(s => s.ms), 0.95), max: Math.max(0, ...settleLog.map(s => s.ms)), timeouts: settleLog.filter(s => !s.ok).length },
  steps: stepLog, network: { bodiesFromBrowser: netBodies, bodyMs: netBodyMs },
  bundle: { ...B.stats, missing: B.stats.missing.length, sheets: B.sheetStats() },
  guard: { counts: guard.counts(), held: guard.held().slice(0, 40) },
  peak, perf, ...(rrPath ? { rrweb: rr } : {}),
};
writeFileSync(join(PRIV, 'missing.json'), JSON.stringify(B.stats.missing, null, 1));
if (loopError) stats.error = loopError;
// Before anything is served: the build's credential rule over every file (these stats too: they hold the page's
// labels), then its leak check.
writeFileSync(join(OUT, 'record-stats.json'), JSON.stringify({ stats, timeline, checkpoints: ckTimes, settle: settleLog }, null, 1));
const sc = scrubTree(OUT);
log(`credentials: ${sc.changed} of ${sc.files} files had tokens made neutral; ${sc.leaks.length ? 'LEFT: ' + sc.leaks.join(', ') : 'none left'}`);
log(`done: ${stats.states} states, ${stats.edges} edges (${stats.unresolved} unresolved), ${stats.checkpoints} checkpoints + ${stats.preCheckpoints} pre; stop took ${stats.stopSecs} s`);
log(`bundle: ${B.stats.cssFiles} css files ${(B.stats.cssFileBytes / 1e6).toFixed(2)} MB (of ${(B.stats.cssBlockBytes / 1e6).toFixed(1)} MB written per page), ${B.stats.assetFiles} assets ${(B.stats.assetBytes / 1e6).toFixed(1)} MB, html ${(B.stats.htmlBytes / 1e6).toFixed(1)} MB; ${B.stats.fromBrowser} from the browser, ${B.stats.fetched} fetched, ${stats.bundle.missing} missing`);
log(`guard: ${JSON.stringify(stats.guard.counts)}`);
await cleanup();
process.exit(sc.leaks.length ? 4 : loopError ? 2 : 0);
