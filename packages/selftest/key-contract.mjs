// The presenter keys are one contract (docs/guide.md's table): each key does the same thing in every kind of app, a
// captured one, a live one (the app's real frontend, keys coming up through its step agent) and a canvas frame inside
// a live app. ⌥P types the scripted prompt everywhere: it never goes back. A key the table doesn't have moves nothing.
// Changing a key needs Jessica's OK first (AGENTS.md), then this test with it.
//   node packages/selftest/key-contract.mjs [--keep]
import './reap.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { selftestGuard } from './guard.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(KIT, '..');
const BIN = process.env.SCENECAST_BIN ? resolve(process.env.SCENECAST_BIN) : join(ROOT, 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
const keep = process.argv.includes('--keep');
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-key-contract-'));
await selftestGuard({ tmp });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 600)}` : '')); if (!ok) fails.push(name); };
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// 1 · The guide's table is the contract. A row added, dropped or reworded fails here first.
const CONTRACT = [
  ['⌥0', /back to the start/i],
  ['⌥1 … ⌥9', /jump to a beat/i],
  ['⌥ + an app\'s letter', /switch app/i],
  ['⌥← ⌥→', /previous or next app/i],
  ['⌥F, ⌥⇧F', /focus point/i],
  ['⌥P', /^type the scripted prompt/i],
  ['⌥N', /next scripted step/i],
  ['⌥G', /presenter guide/i],
];
const guide = readFileSync(join(ROOT, 'docs', 'guide.md'), 'utf8').split('\n');
const head = guide.findIndex(l => /^\|\s*Mac\s*\|\s*Windows\s*\|\s*On the stage\s*\|/.test(l));
const rows = [];
for (let i = head + 2; head >= 0 && /^\|/.test(guide[i] || ''); i++) { const c = guide[i].split('|').slice(1, -1).map(s => s.replace(/\*\*/g, '').trim()); rows.push([c[0], c[2]]); }
check('the guide has the presenter key table', rows.length > 0);
check('the guide\'s keys are the contract\'s, no more and no fewer', rows.length === CONTRACT.length && rows.every(([k], i) => k === CONTRACT[i][0]),
  `guide: ${rows.map(r => r[0]).join(' | ')}`);
for (const [k, re] of CONTRACT) { const r = rows.find(x => x[0] === k); check(`the guide says what ${k} does`, !!r && re.test(r[1]), r && r[1]); }
// No doc gives ⌥P another meaning (it was once "back one step" in a live app).
const mds = [];
const walkMd = d => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name.startsWith('.')) continue; const p = join(d, e.name); if (e.isDirectory()) walkMd(p); else if (e.name.endsWith('.md')) mds.push(p); } };
walkMd(join(ROOT, 'docs')); walkMd(KIT);
const odd = [];
for (const f of mds) for (const m of readFileSync(f, 'utf8').matchAll(/⌥P[^.,;\n]*/g)) if (/\bback\b|\bprevious\b|\brewind/i.test(m[0])) odd.push(`${f.slice(ROOT.length + 1)}: ${m[0].slice(0, 120)}`);
check('no doc says ⌥P goes back', !odd.length, odd.join(' || '));

// 2 · The keys themselves, on a demo made by hand: app a captured (a field with a scripted text, then Go), app b live
// (a message box like a chat app's, Go, and a canvas frame inside, each running the step agent).
const DEMO = join(tmp, 'kc'), RAW = join(tmp, 'raw');
let server = null, browser = null;
try {
  let r = spawnSync(BIN, ['new', 'kc', '--dir', tmp, '--app', 'a=https://a.invalid', '--app', 'b=https://b.invalid'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('scenecast new: ' + r.stderr + r.stdout);
  const cfg = JSON.parse(readFileSync(join(DEMO, 'demo.json'), 'utf8'));
  const LP = await freePort();
  cfg.raw = RAW; cfg.viewport = { width: 1200, height: 800, dpr: 1 }; cfg.port = await freePort();
  cfg.apps = cfg.apps.map(a => { const { key, ...rest } = a; return { ...rest, key: a.id.toUpperCase() }; });
  cfg.liveApps = { b: { command: ['live-app.mjs', '{port}'], port: LP, path: '/', steps: 'b-steps.json' } };
  // One focus point, on app a's start screen, so ⌥F has something to zoom to.
  writeFileSync(join(DEMO, 'focus.json'), JSON.stringify({ version: 1, points: [{ id: 'start', beat: 1, app: 'a', states: ['a1'], find: 'Start', source: 'dot', label: 'Start' }] }));
  writeFileSync(join(DEMO, 'demo.json'), JSON.stringify(cfg, null, 2));
  writeFileSync(join(DEMO, 'b-steps.json'), JSON.stringify([{ click: { sel: '#f' } }, { type: 'hello live', ms: 5 }, { press: 'Enter' }, { click: 'Go' }]));
  writeFileSync(join(DEMO, 'live-app.mjs'), `import { createServer } from 'node:http'; import { readFileSync } from 'node:fs';
const AGENT = readFileSync(process.env.SCENECAST_LIVE_AGENT, 'utf8');
const APP = '<!doctype html><script src="/agent.js"></script><body style="font:16px sans-serif"><textarea id="f" aria-label="Ask" rows="1"></textarea> <button aria-label="Go" onclick="document.title=\\'went\\'">Go</button><ol id="log"></ol><iframe id="cv" src="/canvas" style="width:400px;height:120px"></iframe><script>f.addEventListener("keydown", e => { if (e.key === "Enter") log.append(Object.assign(document.createElement("li"), { textContent: f.value })); });</script>';
const CANVAS = '<!doctype html><script src="/agent.js"></script><body><input id="c" aria-label="Canvas note">';
createServer((q, r) => { const js = q.url === '/agent.js'; r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' }); r.end(js ? AGENT : q.url.startsWith('/canvas') ? CANVAS : APP); }).listen(+process.argv[2], '127.0.0.1');
setInterval(() => { if (process.ppid === 1) process.exit(0); }, 500);
`);
  mkdirSync(join(RAW, 'snaps'), { recursive: true });
  const page = (title, body) => ({ key: 'main', parent: null, frameUrl: '', urls: [], inline: {}, meta: { title, url: 'https://a.invalid/', viewport: { w: 1200, h: 800, dpr: 1 }, colorScheme: 'light', customElements: [] },
    html: `<!DOCTYPE html><html><head><title>${title}</title></head><body style="font:16px sans-serif;margin:40px"><h1>${title}</h1>${body}</body></html>` });
  const GO = { sel: 'button[aria-label="Go"]' }, F = { sel: '#f' };
  const snaps = { a1: page('Start', '<input id="f" aria-label="Ask"> <button aria-label="Go">Go</button>'), a2: page('Gone', '<p>Gone</p>'), b1: page('Live app', '<p>B</p>') };
  for (const [id, d] of Object.entries(snaps)) writeFileSync(join(RAW, 'snaps', `${id}.json`), JSON.stringify({ id, docs: [d] }));
  writeFileSync(join(RAW, 'urls.json'), '{}');
  writeFileSync(join(RAW, 'recording.json'), JSON.stringify({
    kit: 1, viewport: cfg.viewport,
    apps: [{ id: 'a', match: 'a.invalid', start: 'a1', end: 'a2' }, { id: 'b', match: 'b.invalid', start: 'b1', end: 'b1' }],
    states: { a1: { app: 'a', snap: 'a1', on: [{ click: GO, to: 'a2' }], fill: [{ ...F, value: 'hello captured' }] }, a2: { app: 'a', snap: 'a2', on: [] }, b1: { app: 'b', snap: 'b1', on: [] } },
    streams: {},
    path: [{ app: 'a', checkpoint: 'a1' }, { click: GO, checkpoint: 'a2' }, { app: 'b', checkpoint: 'b1' }],
    beats: [{ label: 'start', active: 'a', states: { a: 'a1', b: 'b1' } }, { label: 'b', active: 'b', states: { a: 'a1', b: 'b1' } }],
    notes: [], drags: [], sides: {},
  }));
  r = spawnSync(BIN, ['build', '--demo', DEMO], { encoding: 'utf8', timeout: 300000 });
  check('a demo made by hand, with a live app, builds', r.status === 0, r.stdout + r.stderr);

  const URL = `http://127.0.0.1:${cfg.port}/`;
  server = spawn(process.execPath, [join(KIT, 'player', 'serve.mjs'), '--demo', DEMO, '--port', String(cfg.port), '--no-editor'], { stdio: 'ignore', env: { ...process.env, REPLICA_NO_OPEN: '1', REPLICA_EXIT_WITH_PARENT: '1' } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(URL + 'manifest.json')).ok) break; } catch (e) {} await sleep(100); }
  browser = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
  const MOD = process.platform === 'win32' ? 'Control+Alt+' : 'Alt+';
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const p = await ctx.newPage();
  let popups = 0; ctx.on('page', pg => { if (pg === p) return; popups++; pg.close().catch(() => {}); });
  await p.goto(URL); await p.waitForFunction(() => window.d1 && window.d1.state && window.d1.state.active, null, { timeout: 30000 });
  const live = await p.waitForFunction(() => window.d1.live && window.d1.live.b, null, { timeout: 30000 }).then(() => true, () => false);
  check('the live app is live', live);
  if (!live) throw new Error('no live app');
  // ⌥F and ⌥⇧F as the focus engine gets them: its next and back, counted.
  await p.evaluate(() => { window.__keys = []; const f = window.d1.focus; for (const m of ['next', 'back']) { const o = f[m].bind(f); f[m] = (...a) => { window.__keys.push(m); return o(...a); }; } });

  const settle = async () => {
    for (let i = 0; i < 300; i++) { const b = await p.evaluate(() => { const L = window.d1.live.b; return L.busy || L.stepping || L.queued; }).catch(() => true); if (!b) break; await sleep(100); }
    await p.evaluate(() => window.d1.idle()); await sleep(400); await p.evaluate(() => window.d1.idle());
  };
  // The frame on screen: a live app keeps a second one behind while it builds a screen there.
  const shown = async test => { for (const f of p.frames()) { if (!test(f.url())) continue; const el = await f.frameElement().catch(() => null); if (el && await el.isVisible().catch(() => false)) return f; } return null; };
  const aFrame = () => shown(u => u.startsWith(URL) && !u.startsWith(URL + '__'));
  const isLive = u => u.startsWith(`http://127.0.0.1:${LP}/`) || u.startsWith(`http://localhost:${LP}/`);
  const bFrame = () => shown(u => isLive(u) && !u.includes('/canvas'));
  const cFrame = () => shown(u => isLive(u) && u.includes('/canvas'));
  const val = async (fr, sel) => { const f = await fr(); return f ? f.evaluate(s => { const e = document.querySelector(s); return e ? e.value : null; }, sel).catch(() => null) : null; };
  const snap = async () => ({ ...(await p.evaluate(() => ({ active: window.d1.state.active, a: window.d1.state.states.a, b: window.d1.state.states.b, bi: window.d1.live.b.index, zoomed: !!(window.d1.focus && window.d1.focus.zoomed) }))),
    af: await val(aFrame, '#f'), bf: await val(bFrame, '#f'), cf: await val(cFrame, '#c'), popups });
  const KINDS = {
    captured: { setup: async () => { await p.evaluate(() => window.d1.jump(1)); await settle(); }, focus: async () => (await aFrame()).locator('#f').click() },
    live: { setup: async () => { await p.evaluate(() => window.d1.jump(2)); await settle(); }, focus: async () => (await bFrame()).locator('#f').click() },
    canvas: { setup: async () => { await p.evaluate(() => window.d1.jump(2)); await settle(); }, focus: async () => (await cFrame()).locator('#c').click() },
  };
  // To the kind's start, then the steps given (live: ⌥N's index), then her click in its field.
  const at = async (kind, steps = 0) => {
    await KINDS[kind].setup();
    for (let i = 0; i < steps; i++) { await p.evaluate(() => window.d1.next()); await settle(); }
    await KINDS[kind].focus(); await settle();
    return snap();
  };
  // The key as the OS sends it: on a Mac, ⌥ + a letter or digit also carries the character Option types (⌥B is ∫),
  // which lands in the field she's in unless the player turns it away. (⌥E, ⌥I, ⌥N and ⌥U are dead keys there: the
  // real-keyboard check covers those.) On Windows, Ctrl+Alt + a letter types nothing on a US layout.
  const MAC = process.platform === 'darwin';
  const CH = { A: 'å', B: '∫', C: 'ç', D: '∂', F: 'ƒ', G: '©', H: '˙', J: '∆', K: '˚', L: '¬', M: 'µ', O: 'ø', P: 'π', Q: 'œ', R: '®', S: 'ß', T: '†', V: '√', W: '∑', X: '≈', Y: '¥', Z: 'Ω',
    0: 'º', 1: '¡', 2: '™', 3: '£', 4: '¢', 5: '∞', 6: '§', 7: '¶', 8: '•', 9: 'ª' };
  const cdp = await ctx.newCDPSession(p);
  const press = async key => {
    const shift = key.startsWith('Shift+'), code = key.replace('Shift+', ''), c = code.replace(/^(Key|Digit)/, '');
    const vk = /^Arrow/.test(code) ? { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[code] : c.charCodeAt(0);
    const text = MAC && !shift && c.length === 1 ? CH[c] || '' : '';
    const ev = { modifiers: 1 | (MAC ? 0 : 2) | (shift ? 8 : 0), code, key: text || (c.length === 1 ? c.toLowerCase() : code), windowsVirtualKeyCode: vk };
    await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...ev, ...(text ? { text, unmodifiedText: c.toLowerCase() } : {}) });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev });
    await sleep(300); await settle(); return snap();
  };
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

  for (const kind of Object.keys(KINDS)) {
    const isA = kind === 'captured';
    // ⌥P types the scripted prompt: in a live app, the next step's text (it never goes back a step).
    let s0 = await at(kind, isA ? 0 : 1), s1 = await press('KeyP');
    if (isA) check(`⌥P in a ${kind} app types its scripted text`, s1.af === 'hello captured' && s1.active === 'a', JSON.stringify(s1));
    else check(`⌥P in a ${kind} frame types the live app's prompt`, s1.bf === 'hello live' && s1.bi >= s0.bi && s1.active === 'b', `before ${JSON.stringify(s0)} after ${JSON.stringify(s1)}`);
    if (!isA) check(`⌥P in a ${kind} frame leaves the canvas's own field alone`, !s1.cf, JSON.stringify(s1));
    // ⌥N: the next step.
    s0 = await at(kind, isA ? 0 : 1); s1 = await press('KeyN');
    check(`⌥N in a ${kind} app does the next step`, isA ? s1.a === 'a2' : s1.bi === s0.bi + 1 && s1.active === 'b', `before ${JSON.stringify(s0)} after ${JSON.stringify(s1)}`);
    // ⌥ + an app's letter, and ⌥← ⌥→.
    s0 = await at(kind); s1 = await press(isA ? 'KeyB' : 'KeyA');
    check(`⌥ + the other app's letter in a ${kind} app switches to it`, s1.active === (isA ? 'b' : 'a'), JSON.stringify(s1));
    for (const k of ['ArrowRight', 'ArrowLeft']) { s0 = await at(kind); s1 = await press(k); check(`⌥${k === 'ArrowRight' ? '→' : '←'} in a ${kind} app switches app`, s1.active !== s0.active, JSON.stringify(s1)); }
    // ⌥0, ⌥1 and ⌥2: the start, and the beats, whatever app she's in.
    for (const [k, want] of [['Digit0', { active: 'a', a: 'a1', bi: 0 }], ['Digit1', { active: 'a', a: 'a1' }], ['Digit2', { active: 'b' }]]) {
      s0 = await at(kind, isA ? 0 : 2); s1 = await press(k);
      check(`⌥${k.slice(5)} in a ${kind} app goes to the same place as anywhere`, Object.entries(want).every(([x, v]) => s1[x] === v) && !s1.bf && !s1.af, JSON.stringify(s1));
    }
    // ⌥F and ⌥⇧F reach the focus engine from every app (it zooms where its point is: app a's start screen), and ⌥G
    // opens the presenter guide from every app.
    s0 = await at(kind); await p.evaluate(() => { window.__keys.length = 0; });
    s1 = await press('KeyF');
    if (isA) check('⌥F in a captured app zooms to its focus point', s1.zoomed && s1.af === s0.af, JSON.stringify(s1));
    await press('Shift+KeyF'); await p.keyboard.press('Escape'); await settle();
    const got = await p.evaluate(() => window.__keys.slice());
    check(`⌥F and ⌥⇧F in a ${kind} app reach the focus engine`, got.join() === 'next,back', got.join(','));
    if (!isA) check(`⌥F in a ${kind} app moves nothing and types nothing`, same({ ...s1, popups: 0 }, { ...s0, popups: 0 }), `before ${JSON.stringify(s0)} after ${JSON.stringify(s1)}`);
    s0 = await at(kind); s1 = await press('KeyG');
    check(`⌥G in a ${kind} app opens the presenter guide`, s1.popups > s0.popups, JSON.stringify(s1));
    // Any other ⌥ key does nothing: no step, no switch. (In a captured app it types its character into the field
    // she's in, as replicas always have; in a live app the agent turns it away.)
    s0 = await at(kind, isA ? 0 : 1);
    const extra = [], moved = s => isA ? { ...s, af: null } : s;
    for (const c of 'BCDEHIJKLMOQRSTUVWXYZ') {
      if (c === (isA ? 'B' : 'A')) continue;
      const s = await press('Key' + c);
      if (!same(moved(s), moved(s0))) { extra.push(`⌥${c}: ${JSON.stringify(s)}`); s0 = await at(kind, isA ? 0 : 1); }
    }
    for (const k of ['ArrowUp', 'ArrowDown']) { const s = await press(k); if (!same(moved(s), moved(s0))) { extra.push(`⌥${k}: ${JSON.stringify(s)}`); s0 = await at(kind, isA ? 0 : 1); } }
    check(`no other ⌥ key does anything in a ${kind} app`, !extra.length, extra.join(' | '));
  }
} catch (e) {
  check('ran to the end', false, e.stack || e);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
  if (keep || fails.length) console.log(`kept: ${tmp}`); else rmSync(tmp, { recursive: true, force: true });
}
console.log(fails.length ? `${fails.length} FAILED: ${fails.join('; ')}` : 'key contract: all passed');
process.exit(fails.length ? 1 : 0);
