// The capture browser (@stuntdouble/capture/browser.mjs, opt-in): the installed Chrome with its own throwaway
// profile, every window off the screen, on the fixture apps. Nothing shows on the screen and nothing of the
// presenter's is touched. Needs Chrome (or Edge: CAPTURE_CHANNEL=msedge) installed.
//   node packages/selftest/capture-browser.mjs
import './reap.mjs';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openCaptureBrowser, launchRealChrome, browserApp, platformWindow } from '@stuntdouble/capture/browser.mjs';
import { startFixture } from '../../examples/fixture-app/server.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selftestGuard } from './guard.mjs';

await selftestGuard({ tmp: mkdtempSync(join(tmpdir(), 'scenecast-capture-browser-')) });
const channel = process.env.CAPTURE_CHANNEL || 'chrome';
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ': ' + String(detail).slice(0, 400) : ''}`); if (!ok) failed++; };
// macOS and Windows: what the capture browser is for (a Linux runner has no display for a real Chrome's windows).
if (!['darwin', 'win32'].includes(process.platform)) { console.log('SKIP capture browser: macOS and Windows only'); process.exit(0); }
if (!browserApp(channel)) { console.log(`SKIP no ${channel} installed`); process.exit(0); }

// The app in front, as the system says (macOS: its bundle id; Windows: the foreground window's process). The capture
// browser never takes it: Nov 27, it was the front app while Check my script ran, so what she typed went to it.
function frontApp() {
  if (process.platform === 'darwin') {
    const asn = spawnSync('lsappinfo', ['front'], { encoding: 'utf8' }).stdout.trim();
    const i = spawnSync('lsappinfo', ['info', '-only', 'bundleid', asn], { encoding: 'utf8' }).stdout || '';
    return (/"CFBundleIdentifier"="([^"]+)"/.exec(i) || [])[1] || asn;
  }
  const ps = 'Add-Type -Name U -Namespace W -MemberDefinition \'[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);\'; $p = 0; [void][W.U]::GetWindowThreadProcessId([W.U]::GetForegroundWindow(), [ref]$p); if ($p) { (Get-Process -Id $p).ProcessName }';
  return (spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).stdout || '').trim();
}
const BROWSER = /chrome|edge/i, front0 = frontApp();
const fronts = [];
const inFront = what => fronts.push(`${what}: ${frontApp()}`);
const stayedBack = () => BROWSER.test(front0) || fronts.every(f => !BROWSER.test(f.split(': ')[1]));

const fx = startFixture({ chatPort: 47811, adminPort: 47812 });
// A page that sends (POST) and reads (GET), and one with a closed shadow root.
const seen = [];
const side = createServer((q, s) => {
  seen.push(`${q.method} ${q.url}`);
  s.setHeader('content-type', 'text/html');
  // Quick record's background window: on load it reads, writes (fetch, a beacon), sends on a socket and opens a
  // window that writes.
  if (q.url === '/pic.svg') { s.setHeader('content-type', 'image/svg+xml'); s.setHeader('cache-control', 'no-store'); return s.end('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'); }
  if (q.url === '/bg') return s.end(`<title>bg</title><img src="/pic.svg"><script>fetch('/bgread').then(() => fetch('/bgpost', { method: 'POST', body: 'x' })).then(() => { document.title = 'sent'; }, () => { document.title = 'held'; });
try { navigator.sendBeacon('/beacon', 'x'); } catch (e) {}
try { new WebSocket('ws://127.0.0.1:47813/ws').send('x'); } catch (e) {}
window.open('/pop');</script>`);
  // Its workers: a service worker a background page messages into a POST and a socket, a dedicated worker that opens
  // one too; the page tells when it's done.
  if (q.url === '/sw.js') { s.setHeader('content-type', 'text/javascript'); return s.end(`self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('message', e => { fetch('/swpost', { method: 'POST', body: 'x' }).catch(() => {}); try { const w = new WebSocket('ws://127.0.0.1:47813/ws-sw'); w.onopen = () => w.send('x'); } catch (x) {} e.source && e.source.postMessage('done'); });`); }
  if (q.url === '/wk.js') { s.setHeader('content-type', 'text/javascript'); return s.end(`fetch('/wkpost', { method: 'POST', body: 'x' }).catch(() => {}); try { const w = new WebSocket('ws://127.0.0.1:47813/ws-wk'); w.onopen = () => { w.send('x'); postMessage('sent'); }; w.onerror = () => postMessage('error'); } catch (x) { postMessage('threw'); }`); }
  if (q.url === '/workers') return s.end(`<title>workers</title><script>new Worker('/wk.js').onmessage = e => { document.title += ' wk:' + e.data; };
navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(r => { navigator.serviceWorker.onmessage = () => { document.title += ' sw:done'; }; r.active.postMessage('go'); }).catch(e => { document.title += ' sw:' + e.message; });</script>`);
  if (q.url === '/pop') return s.end(`<script>fetch('/poppost', { method: 'POST', body: 'x' });</script>`);
  if (q.url === '/') return s.end(`<button id="send" onclick="fetch('/send',{method:'POST',body:'x'}).then(r=>document.title='sent '+r.status,e=>document.title='held')">Send</button>
<x-closed></x-closed><script>customElements.define('x-closed', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'closed' }).innerHTML = '<b>inside</b>'; } });</script>`);
  s.end('ok');
}).listen(47813, '127.0.0.1');
// A WebSocket endpoint: what opened (path) and every text message that came in.
const sockets = [];
side.on('upgrade', (q, sock) => {
  const key = q.headers['sec-websocket-key'];
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sockets.push({ path: q.url, messages: 0 });
  const me = sockets[sockets.length - 1];
  sock.on('data', d => { if ((d[0] & 0x0f) === 1) me.messages++; });
  sock.on('error', () => {});
});
const SIDE = 'http://127.0.0.1:47813/';
const log = [];
const t0 = Date.now();
const cb = await openCaptureBrowser({ channel, viewport: { width: 1600, height: 900, dpr: 1 }, log: s => log.push(s) });
check('the capture browser starts', !!cb, log.join('\n'));
if (!cb) { fx.close(); side.close(); process.exit(1); }
try {
  const info0 = await cb.info();
  console.log(`capture browser: ${JSON.stringify({ mode: info0.mode, fellBack: info0.fellBack, startMs: info0.startMs, ms: Date.now() - t0 })}`);
  check(`auto picks a mode that draws here (${platformWindow()} first)`, ['minimized', 'offscreen'].includes(info0.mode), JSON.stringify(info0.fellBack));
  check('nothing on the screen', info0.wins.every(w => w.state === 'minimized' || w.left <= -10000), JSON.stringify(info0.wins));
  inFront('started');

  // An app at the demo's viewport, light, drawing, focused, never raised.
  const chat = await cb.open(fx.chat);
  await chat.waitForLoadState('load');
  const p = await cb.probe(chat);
  check('a page draws off the screen (rAF, timers)', p.raf >= 30 && p.timer250 < 400, JSON.stringify(p));
  check('at the demo\'s viewport', p.size[0] === 1600 && p.size[1] === 900 && p.dpr === 1, JSON.stringify(p));
  check('light, visible, focused', !p.dark && !p.hidden && p.focus, JSON.stringify(p));
  inFront('a page open');
  // A shot at the demo's viewport and pixel ratio, whatever the display's; the page keeps its ratio after it.
  const shot = await chat.screenshot();
  const dims = [shot.readUInt32BE(16), shot.readUInt32BE(20)].join('x');
  check('a shot is the demo\'s viewport at its pixel ratio (1600x900)', dims === '1600x900', dims);
  const after = await chat.evaluate(() => devicePixelRatio);
  check('and the page keeps the demo\'s pixel ratio after it', after === 1, String(after));
  // A demo at pixel ratio 2 (as the app makes them: 1920 × 1080 @2) gets its shots at 2, on any display.
  const two = await cb.open(fx.chat, { viewport: { width: 800, height: 450, dpr: 2 } });
  const s2 = await two.screenshot();
  check('a shot at pixel ratio 2 is twice the viewport (1600x900)', [s2.readUInt32BE(16), s2.readUInt32BE(20)].join('x') === '1600x900' && await two.evaluate(() => devicePixelRatio) === 2, `${s2.readUInt32BE(16)}x${s2.readUInt32BE(20)}`);
  await two.close();
  await chat.bringToFront();
  const info1 = await cb.info();
  check('bringToFront leaves it off the screen', info1.wins.every(w => w.state === 'minimized' || w.left <= -10000), JSON.stringify(info1.wins));
  // A menu through CDP input: no pointer of the presenter's, no focus taken.
  await chat.mouse.click(5, 5);
  check('CDP input reaches the page', await chat.evaluate(() => document.readyState === 'complete'));

  // The recorder's zoom sweep ends by clearing the device metrics: the demo's viewport comes back.
  const s = await chat.context().newCDPSession(chat);
  await s.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 450, deviceScaleFactor: 2, mobile: false });
  await s.send('Emulation.clearDeviceMetricsOverride'); await s.detach();
  const back = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  check('a cleared zoom goes back to the demo\'s viewport', back.join() === '1600,900,1', back.join());
  // Mid-zoom, a session that never touched the viewport (a snapshot's, for closed shadow roots) comes and goes: the
  // zoom stays for the capture.
  const z = await chat.context().newCDPSession(chat);
  await z.send('Emulation.setDeviceMetricsOverride', { width: 1067, height: 600, deviceScaleFactor: 1.5, mobile: false });
  const other = await chat.context().newCDPSession(chat); await other.send('DOM.enable'); await other.detach();
  const mid = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  check('another session coming and going leaves a zoom as it is', mid.join() === '1067,600,1.5', mid.join());
  // A shot mid-zoom is the zoomed page, and the zoom stays for what comes after it.
  const zs = await chat.screenshot();
  const zmid = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  check('a shot mid-zoom is the zoomed page (1067 × 600 at 1.5), and leaves the zoom', Math.abs(zs.readUInt32BE(16) - 1600) <= 1 && zs.readUInt32BE(20) === 900 && zmid.join() === '1067,600,1.5', `${zs.readUInt32BE(16)}x${zs.readUInt32BE(20)} ${zmid.join()}`);
  await z.send('Emulation.clearDeviceMetricsOverride'); await z.detach();
  const restored = await chat.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  check('and the zoom\'s own session going puts the viewport back', restored.join() === '1600,900,1', restored.join());

  // Twins: three windows of one app at once, every one drawing.
  const tw = await cb.twins(fx.admin, 3);
  const tp = await Promise.all(tw.map(x => cb.probe(x)));
  check('3 twins, every one drawing', tp.every(x => x.raf >= 30), JSON.stringify(tp.map(x => x.raf)));
  for (const x of tw) await x.close();

  // The context's newPage (the recorder's side pages) gets a window of its own too.
  const extra = await chat.context().newPage();
  check('the context\'s new pages get a window of their own', (await cb.probe(extra)).raf >= 30);
  await extra.close();

  // Signed in? Both fixture apps land on themselves.
  const si = await cb.signedIn([{ id: 'chat', url: fx.chat }, { id: 'admin', url: fx.admin }], { settleMs: 300 });
  check('signedIn: every app on itself', si.ok && si.apps.every(a => a.at === 'app'), JSON.stringify(si.apps));

  // The read-only guard: the page's POST is held before it leaves (a page open before the guard too: a browser-wide
  // Fetch missed those); pass() lets a planned one through; off and on again, it still holds.
  const sp = await cb.open(SIDE);
  await sp.waitForLoadState('load');
  const g = await cb.guard({ local: true });
  await sp.click('#send'); await sp.waitForFunction(() => document.title !== '', null, { timeout: 10000 }).catch(() => {});
  check('the guard holds a POST (from a page open before it)', await sp.title() === 'held' && !seen.includes('POST /send'), `${await sp.title()} ${seen.join(',')}`);
  await g.pass(async () => { await sp.evaluate(() => { document.title = ''; }); await sp.click('#send'); await sp.waitForFunction(() => document.title !== '', null, { timeout: 10000 }).catch(() => {}); }, { hosts: [new URL(SIDE).host] });
  check('pass() lets a planned one through', (await sp.title()).startsWith('sent') && seen.includes('POST /send'), `${await sp.title()} ${seen.join(',')}`);
  check('the guard counts what it held and passed', Object.keys(g.counts()).some(k => k.startsWith('held POST')) && g.held().length === 1, JSON.stringify(g.counts()));
  await g.stop();
  const g2 = await cb.guard({ local: true });
  const sent = seen.filter(x => x === 'POST /send').length;
  await sp.evaluate(() => { document.title = ''; }); await sp.click('#send'); await sp.waitForFunction(() => document.title !== '', null, { timeout: 10000 }).catch(() => {});
  check('off and on again, the guard still holds it', await sp.title() === 'held' && seen.filter(x => x === 'POST /send').length === sent && g2.held().length === 1, `${await sp.title()} ${JSON.stringify(g2.counts())}`);
  await g2.stop();

  // Quick record's background window: off the screen and drawing like the rest, reads go, every write is held (its
  // own, a beacon, a window it opened), a socket's send does nothing; a window beside it still writes.
  const bg = await cb.background();
  // An image a window beside it loaded (never cached by the browser): the background window has it from memory.
  await sp.evaluate(() => new Promise(r => { const i = new Image(); i.onload = i.onerror = r; i.src = '/pic.svg'; document.body.appendChild(i); }));
  await new Promise(r => setTimeout(r, 500));
  await bg.goto(SIDE + 'bg'); await bg.waitForFunction(() => document.title !== 'bg', null, { timeout: 10000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  const bl = cb.backgroundLog();
  check('a background window reads', seen.includes('GET /bgread'), seen.join(','));
  check('and writes nothing (its POST, a beacon, a window it opened)', await bg.title() === 'held' && !seen.some(x => /^POST \/(bgpost|beacon|poppost)/.test(x)) && bl.held.some(h => h.path === '/bgpost') && bl.held.some(h => h.path === '/beacon'), `${await bg.title()} ${seen.join(',')} ${JSON.stringify(bl.held)}`);
  check('an asset already fetched comes from memory, not again from the site', seen.filter(x => x === 'GET /pic.svg').length === 1 && bl.served >= 1 && await bg.evaluate(() => document.images[0].naturalWidth) === 4, `${seen.join(',')} ${JSON.stringify(bl)}`);
  check('a socket\'s send in it does nothing', await bg.evaluate(() => window.__sdSendsDropped) === 1);
  const bgp = await cb.probe(bg), bgw = await cb.info();
  check('a background window draws, off the screen', bgp.raf >= 30 && bgw.wins.every(w => w.state === 'minimized' || w.left <= -10000), JSON.stringify([bgp.raf, bgw.wins]));
  await sp.evaluate(() => { document.title = ''; }); await sp.click('#send'); await sp.waitForFunction(() => document.title !== '', null, { timeout: 10000 }).catch(() => {});
  check('a window beside it still writes', (await sp.title()).startsWith('sent'), await sp.title());
  // Its workers write nothing either: a service worker it messages into a POST and a socket (the browser's own
  // target, with no tab), and a dedicated worker of its own. A page beside it still writes after.
  await bg.goto(SIDE + 'workers');
  await bg.waitForFunction(() => /sw:/.test(document.title) && /wk:/.test(document.title), null, { timeout: 15000 }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  const wl = cb.backgroundLog(), msgs = sockets.reduce((n, x) => n + x.messages, 0);
  console.log(`background workers: ${await bg.title()}; sockets opened ${JSON.stringify(sockets)}; held ${JSON.stringify(wl.held.filter(h => /sw|wk|ws/.test(h.path)))}`);
  check('a service worker a background page messages writes nothing (held, by: service_worker)', !seen.includes('POST /swpost') && wl.held.some(h => h.path === '/swpost' && h.by === 'service_worker'), `${seen.join(',')} ${JSON.stringify(wl.held)}`);
  check('nor does its own worker', !seen.includes('POST /wkpost') && wl.held.some(h => h.path === '/wkpost'), `${seen.join(',')} ${JSON.stringify(wl.held)}`);
  check('and nothing is sent on a socket from either', msgs === 0, JSON.stringify(sockets));
  await bg.close();

  // Closed shadow roots, through the DevTools protocol (the extension's way), for the serializer.
  const EXPOSE = new Function(readFileSync(fileURLToPath(import.meta.resolve('@stuntdouble/capture/cdp-shadow.js')), 'utf8') + '\nreturn EXPOSE_SHADOW;')();
  const n = await EXPOSE(sp);
  check('a closed shadow root handed to the page', n === 1 && await sp.evaluate(() => { const h = document.querySelector('x-closed'); return !!(window.__scShadow && window.__scShadow.get(h)); }), `found ${n}`);
  await sp.close();
  inFront('the guard and a page that sends');
  check(`it never comes to the front (was ${front0})`, stayedBack(), fronts.join('; '));
} catch (e) { check('ran to the end', false, e.stack); }
finally { await cb.close(); }

// The checker's shape (Phase 6's launchRealChrome), from the same launcher.
const rc = await launchRealChrome({ channel });
check('launchRealChrome', !!rc);
if (rc) { const pg = await rc.newPage(); await pg.goto(fx.chat); check('the checker\'s page loads', (await pg.title()) !== null); await rc.close(); }
fx.close(); side.close();
// Every Chrome it started is gone.
await new Promise(r => setTimeout(r, 1000));
const left = process.platform === 'win32' ? '' : (spawnSync('pgrep', ['-f', 'stuntdouble-capture-'], { encoding: 'utf8' }).stdout || '').trim();
check('no capture browser left running', !left, left);
console.log(failed ? `${failed} FAILED` : 'capture browser: all passed');
process.exit(failed ? 1 : 0);
