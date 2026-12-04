// The live-app step agent's clicks leave nothing behind that the app would show (packages/player/app/live-agent.js):
// after steps done out of sight (⌥P builds the screen in a hidden frame with fast steps, then shows it and gives it
// focus) no control holds focus, so none gets a focus with no pointer down, which an app takes for the keyboard (its
// tooltip opens: "Toggle sidebar ⌘B"). A field to type in keeps it. A click in the shown frame (⌥N) focuses its control
// with the pointer down, as a real click does.
//   node packages/selftest/live-agent.mjs
import './reap.mjs';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { selftestGuard } from './guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = 47897;
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-live-agent-'));
await selftestGuard({ tmp, ports: [WEB] });
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${detail}` : '')); if (!ok) fails.push(name); };

const AGENT = readFileSync(join(HERE, '..', 'player', 'app', 'live-agent.js'), 'utf8');
// The app: a button whose tooltip opens on a focus with no pointer down (as Radix's does), and counts it.
const APP = `<!doctype html><script src="/agent.js"></script><button id="t" aria-label="Toggle sidebar">▤</button><input id="f">
<script>let down = false; window.tips = 0; const t = document.getElementById('t');
t.addEventListener('pointerdown', () => { down = true; }); document.addEventListener('pointerup', () => setTimeout(() => { down = false; }));
t.addEventListener('focus', () => { if (!down) window.tips++; });
window.keys = []; t.addEventListener('keydown', e => window.keys.push(e.key));</script>`;
// The player: the app in a frame on another site, hidden while a step is done there, then shown and given focus.
const PLAYER = `<!doctype html><iframe id="a" src="http://localhost:${WEB}/app" style="width:400px;height:200px"></iframe>
<script>const a = document.getElementById('a'); let id = 0; const waits = {};
addEventListener('message', e => { const m = e.data || {}; if (m.d1live === 'ready') window.ready = true; if (m.d1live === 'done' && waits[m.id]) waits[m.id](m); });
window.step = (step, hidden) => { a.style.visibility = hidden ? 'hidden' : 'visible'; return new Promise(r => { waits[++id] = r; a.contentWindow.postMessage({ d1live: 'step', id, step, fast: hidden }, '*'); }); };
window.stop = () => a.contentWindow.postMessage({ d1live: 'stop' }, '*');
window.show = () => { a.style.visibility = 'visible'; a.contentWindow.focus(); };</script>`;
const srv = createServer((q, r) => {
  const body = q.url === '/agent.js' ? AGENT : q.url === '/app' ? APP : PLAYER;
  r.writeHead(200, { 'content-type': q.url === '/agent.js' ? 'text/javascript' : 'text/html' }); r.end(body);
}).listen(WEB, '127.0.0.1');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const [name, hidden] of [['out of sight (⌥P)', true], ['on screen (⌥N)', false]]) {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${WEB}/`);
    await page.waitForFunction(() => window.ready, null, { timeout: 10000 });
    if (!hidden) await page.evaluate(() => document.getElementById('a').contentWindow.focus());
    const done = await page.evaluate(h => window.step({ click: 'Toggle sidebar' }, h), hidden);
    await page.evaluate(() => window.show());
    await page.waitForTimeout(300);
    const app = page.frames().find(f => f.url().includes('/app'));
    const tips = await app.evaluate(() => window.tips), held = await app.evaluate(() => document.activeElement.id);
    check(`a click ${name} is done and leaves no keyboard focus (no tooltip)`, done.ok && tips === 0, `ok ${done.ok}, tooltips ${tips}`);
    if (hidden) check('after steps out of sight, no control holds focus', held !== 't', `focus on #${held}`);
    if (!hidden) check('a click on screen focuses its control, as a real click does', await app.evaluate(() => document.activeElement.id) === 't');
    // A field to type in takes focus out of sight too: typing needs it.
    if (hidden) { await page.evaluate(() => window.step({ click: { sel: '#f' } }, true)); check('a click out of sight still focuses a field to type in', await app.evaluate(() => document.activeElement.id) === 'f'); }
    await page.close();
  }
  // After a rewind (fast steps out of sight), a key step that follows a click still reaches the control it clicked.
  {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${WEB}/`);
    await page.waitForFunction(() => window.ready, null, { timeout: 10000 });
    await page.evaluate(() => window.step({ click: 'Toggle sidebar' }, true));
    const done = await page.evaluate(() => window.step({ press: 'Enter' }, true));
    await page.evaluate(() => window.show());
    await page.waitForTimeout(300);
    const app = page.frames().find(f => f.url().includes('/app'));
    const [keys, held] = await app.evaluate(() => [window.keys, document.activeElement.id]);
    check('after a rewind, a key step after a click reaches the clicked control, and no control holds focus after', done.ok && keys.includes('Enter') && held !== 't', `keys ${JSON.stringify(keys)}, focus on #${held}`);
    await page.close();
  }
  // ⌥P during a long step: the player calls it off, and the typing stops at once (not after the whole text).
  {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${WEB}/`);
    await page.waitForFunction(() => window.ready, null, { timeout: 10000 });
    const t0 = Date.now();
    const done = page.evaluate(() => window.step({ type: 'x'.repeat(200), ms: 40, into: { sel: '#f' } }, false));
    await page.waitForTimeout(400); await page.evaluate(() => window.stop());
    const r = await done, ms = Date.now() - t0;
    const app = page.frames().find(f => f.url().includes('/app'));
    const typed = await app.evaluate(() => document.getElementById('f').value.length);
    check('a step called off stops at once', !r.ok && ms < 1500 && typed < 100, `ok ${r.ok}, ${ms} ms, ${typed} typed`);
    await page.close();
  }
} finally { await browser.close(); srv.close(); rmSync(tmp, { recursive: true, force: true }); }
console.log(fails.length ? `live agent: ${fails.length} failed` : 'live agent: all passed');
process.exit(fails.length ? 1 : 0);
