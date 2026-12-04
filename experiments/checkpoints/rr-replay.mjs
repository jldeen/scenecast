// Architecture C (experiment): rrweb's recording of the same take, replayed offline with rrweb's own Replayer, and
// checked at the moment of each of B's checkpoints against the live app's picture of that moment.
//   node experiments/checkpoints/rr-replay.mjs <B replica dir (recorded with --rrweb)> <rrweb dist dir> <port>
import { openCaptureBrowser } from '@stuntdouble/capture/browser.mjs';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from './serve.mjs';
import { scrub } from './scrub.mjs';

const [dirArg, distArg, port] = process.argv.slice(2);
const DIR = resolve(dirArg), DIST = resolve(distArg);
const flow = JSON.parse(readFileSync(join(DIR, 'flow.json'), 'utf8'));
const stats = JSON.parse(readFileSync(join(DIR, 'record-stats.json'), 'utf8'));
// The raw recording and the address map stay beside the replica, never in it (record.mjs writes them to <dir>.private).
const PRIV = DIR + '.private';
const assets = JSON.parse(readFileSync(existsSync(join(PRIV, 'assets.json')) ? join(PRIV, 'assets.json') : join(DIR, 'assets.json'), 'utf8'));
let text = readFileSync(existsSync(join(PRIV, 'rrweb-events.json')) ? join(PRIV, 'rrweb-events.json') : join(DIR, 'rrweb', 'events.json'), 'utf8');

// Every resource the take used, to its local copy (B's files): rrweb keeps absolute addresses.
const t0 = Date.now();
for (const u of Object.keys(assets).sort((a, b) => b.length - a.length)) text = text.split(u).join('../' + assets[u]);
const left = [...new Set([...text.matchAll(/https?:\/\/[^"'\s)\\]+/g)].map(m => m[0]).filter(u => !/w3\.org|xmlns/.test(u)))];
const rewriteMs = Date.now() - t0;
const RR = join(DIR, 'rr');
mkdirSync(RR, { recursive: true });
writeFileSync(join(RR, 'events.json'), scrub(text));
copyFileSync(join(DIST, 'rrweb.umd.min.cjs'), join(RR, 'rrweb.js'));
copyFileSync(join(DIST, 'style.css'), join(RR, 'rrweb.css'));
writeFileSync(join(RR, 'index.html'), `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; style-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; script-src 'self'; frame-src 'self' blob: data: about:">
<link rel="stylesheet" href="rrweb.css"><style>html,body{margin:0;overflow:hidden;background:#fff}.replayer-mouse,.replayer-mouse-tail{display:none!important}.replayer-wrapper iframe{border:0!important;display:block}</style>
</head><body><script src="rrweb.js"></script><script src="replay.js"></script></body></html>`);
writeFileSync(join(RR, 'replay.js'), `fetch('events.json').then(r => r.json()).then(ev => {
  const r = new rrweb.Replayer(ev, { root: document.body, mouseTail: false, showWarning: false, skipInactive: false, triggerFocus: false });
  window.__rr = { r, start: ev[0].timestamp, seek: ms => { r.pause(ms); return true; } };
  r.pause(0);
});`);

const server = await serve(DIR, +port);
const cb = await openCaptureBrowser({ viewport: { width: flow.viewport.width, height: flow.viewport.height, dpr: flow.viewport.dpr }, light: true });
const page = await cb.open('about:blank');
const outside = [];
page.on('request', r => { const u = r.url(); if (!u.startsWith(`http://127.0.0.1:${port}/`) && !/^(data|blob|about):/.test(u)) outside.push(u.slice(0, 120)); });
const tl = Date.now();
await page.goto(`http://127.0.0.1:${port}/rr/index.html`);
await page.waitForFunction(() => window.__rr, null, { timeout: 60000 });
const loadMs = Date.now() - tl;
const diffPage = await cb.open('about:blank');
const diff = (a, b) => diffPage.evaluate(async ([a, b]) => {
  const load = s => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + s; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const W = Math.min(x.width, y.width), H = Math.min(x.height, y.height);
  const px = img => { const c = new OffscreenCanvas(W, H); const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, W, H).data; };
  const p = px(x), q = px(y); let n = 0;
  for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 40 || Math.abs(p[i + 1] - q[i + 1]) > 40 || Math.abs(p[i + 2] - q[i + 2]) > 40) n++;
  return +(100 * n / (W * H)).toFixed(3);
}, [a.toString('base64'), b.toString('base64')]);
const start = await page.evaluate(() => window.__rr.start);
const rows = [];
mkdirSync(join(DIR, 'rr-shots'), { recursive: true });
for (const c of stats.checkpoints.filter(c => c.same === c.id && existsSync(join(DIR, 'ref', c.id + '.png')))) {
  const ms = c.wall - start + 30;
  const ts = Date.now();
  await page.evaluate(ms => window.__rr.seek(ms), ms);
  await page.waitForTimeout(400);
  const shot = await page.screenshot();
  writeFileSync(join(DIR, 'rr-shots', c.id + '.png'), shot);
  rows.push({ id: c.id, atMs: ms, seekMs: Date.now() - ts, pct: await diff(shot, readFileSync(join(DIR, 'ref', c.id + '.png'))) });
}
const pcts = rows.map(r => r.pct).sort((a, b) => a - b);
const out = { events: JSON.parse(text).length, bytes: text.length, rewriteMs, unmapped: left.length, unmappedSample: left.slice(0, 10), loadMs, compared: rows.length,
  pixelsOff: { median: pcts[pcts.length >> 1], max: pcts[pcts.length - 1] }, rows, outsideRequests: outside.length, outsideSample: outside.slice(0, 10) };
writeFileSync(join(DIR, 'rr-report.json'), JSON.stringify(out, null, 1));
console.log(`rrweb replay: ${out.events} events (${(out.bytes / 1e6).toFixed(1)} MB), load ${loadMs} ms; ${rows.length} moments vs live: median ${out.pixelsOff.median}%, max ${out.pixelsOff.max}%; addresses left unmapped ${left.length}; requests outside 127.0.0.1 ${outside.length}`);
console.log(rows.map(r => `${r.id} ${r.pct}%`).join('  '));
await cb.close(); server.close(); process.exit(0);
