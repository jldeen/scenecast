// Capture receiver: a local HTTP endpoint the capture driver (running inside playwright-chrome) posts to.
// Raw captures hold real URLs (some with sign-in tokens), so they're written outside the repo (the demo's raw
// folder, ~/.scenecast/<demo>/raw by default). It also queues remote-control commands for the driver's command
// loop (GET /cmd, POST /cmd/result), and keeps the recorder's recording (recording.json).
//   node capture/receiver.mjs --demo <dir>        or        node capture/receiver.mjs <rawDir> [port]
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, readFileSync, existsSync, appendFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { loadDemo } from '@stuntdouble/core/lib/demo.mjs';
import { fencePort, fencePath } from '@stuntdouble/core/lib/test-fence.mjs';
import { scrubSecrets, recordMade, MADE_FILE } from '@stuntdouble/core/lib/scrub-secrets.mjs';

const argv = process.argv.slice(2);
const demo = argv.includes('--demo') || !argv[0] ? loadDemo(argv) : null;
let RAW = demo ? demo.raw : argv[0];
const PORT = +(demo ? (process.env.REPLICA_RX_PORT || demo.cfg.receiverPort) : (argv[1] || 47621));
fencePort(PORT); fencePath(RAW, 'raw folder');
for (const d of ['snaps', 'streams', 'shots', 'blobs']) mkdirSync(join(RAW, d), { recursive: true });
let URLS = join(RAW, 'urls.json');
let urlIndex = existsSync(URLS) ? JSON.parse(readFileSync(URLS, 'utf8')) : {};
const saveIndex = () => writeFileSync(URLS, JSON.stringify(urlIndex, null, 1));
// Credentials never reach the raw folder or the log: every file and log line is scrubbed before it's written, and a
// value before it's cut short (a cut token would no longer look like one). A URL is kept by its scrubbed form, the
// same text the snapshots that use it hold.
// What it made is kept in the raw folder's .scrub-made.json, so the build's leak scans know those values.
// The record so far is known: a value it holds was made by a scrub, so it's left as it is when it comes again.
const knownIn = raw => { try { const v = JSON.parse(readFileSync(join(raw, MADE_FILE), 'utf8')); return new Set(Array.isArray(v) ? v : []); } catch (e) { return new Set(); } };
const MADE = { made: new Set(), known: knownIn(RAW) }; let madeSaved = 0;
// Counted as saved only once written: a write that fails is tried again with the next.
const clean = s => {
  const t = scrubSecrets(String(s), MADE);
  if (MADE.made.size !== madeSaved) {
    // A record that can't be written doesn't stop the capture (its values are neutral anyway): the build then stops on
    // them, which is safe. Tried again with the next new value.
    try { recordMade(RAW, MADE); madeSaved = MADE.made.size; } catch (e) { console.log(`${new Date().toISOString()} the scrub record couldn't be written (${e.code || 'error'})`); }
  }
  return t;
};
// An id names a file and is referred to by the recording: one the scrub would change (it looks like a credential) is
// refused before anything is written, so a file is never named other than its id. The id isn't echoed.
const badId = (...ids) => ids.some(id => id !== undefined && scrubSecrets(String(id)) !== String(id));
const refuse = res => json(res, 400, { error: 'This capture id looks like a credential, so it was not saved. Use another id.' });
const save = (p, v, ...json) => writeFileSync(p, clean(JSON.stringify(v, ...json)));
// A receiver kept running (the desktop app's) follows demo.json: a raw folder changed there is where captures go.
let cfgAt = demo ? statSync(join(demo.dir, 'demo.json')).mtimeMs : 0;
function follow() {
  if (!demo) return;
  let at; try { at = statSync(join(demo.dir, 'demo.json')).mtimeMs; } catch (e) { return; }
  if (at === cfgAt) return;
  cfgAt = at;
  let raw; try { raw = loadDemo(demo.dir).raw; } catch (e) { return; }
  if (raw === RAW) return;
  RAW = raw; MADE.made = new Set(); MADE.known = knownIn(RAW); madeSaved = 0;
  for (const d of ['snaps', 'streams', 'shots', 'blobs']) mkdirSync(join(RAW, d), { recursive: true });
  URLS = join(RAW, 'urls.json');
  urlIndex = existsSync(URLS) ? JSON.parse(readFileSync(URLS, 'utf8')) : {};
  log(`raw folder now ${RAW} (demo.json changed)`);
}
const log = s => { const l = `${new Date().toISOString()} ${clean(s)}`; console.log(l); appendFileSync(join(RAW, 'receiver.log'), l + '\n'); };

const EXT = { 'text/css': 'css', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/webp': 'webp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'application/font-woff2': 'woff2', 'application/font-woff': 'woff', 'application/x-font-woff': 'woff', 'font/otf': 'otf', 'application/json': 'json', 'image/avif': 'avif' };
function storeBlob(buf, type, url) {
  let ext = EXT[(type || '').split(';')[0].trim().toLowerCase()];
  if (!ext) { const m = (url || '').split(/[?#]/)[0].match(/\.(woff2?|ttf|otf|png|jpe?g|gif|svg|webp|ico|css|avif)$/i); ext = m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'bin'; }
  // Text is scrubbed, and rewritten only when that changed it, in the encoding it came in.
  if (['css', 'svg', 'json'].includes(ext) || (ext === 'bin' && /^text\//i.test(type || ''))) {
    // Read as Latin-1 when it isn't UTF-8: one character a byte, so what isn't changed is written back as it came.
    const enc = Buffer.from(buf.toString('utf8'), 'utf8').equals(buf) ? 'utf8' : 'latin1';
    const s = buf.toString(enc), c = clean(s); if (c !== s) buf = Buffer.from(c, enc);
  }
  const sha = createHash('sha256').update(buf).digest('hex').slice(0, 24);
  const file = `${sha}.${ext}`;
  const p = join(RAW, 'blobs', file);
  if (!existsSync(p)) writeFileSync(p, buf);
  return file;
}
const fromDataUrl = d => { const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(d || ''); if (!m) return null; return { type: m[1], buf: m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])) }; };

const cmds = []; const waiters = []; const drop = w => { const i = waiters.indexOf(w); if (i >= 0) waiters.splice(i, 1); }; let agentAt = 0; const results = {};
// One recorder per receiver. Every copy of the recorder that finds this receiver says who it is (a browser with the
// extension, another browser or profile with it too, a test's browser): the first one is this receiver's, and only it
// gets commands, so a check and the recording that follows always run in the same browser. The others wait (standby)
// and are listed by /ping, so the app can say there are two. One that's gone (no poll for 30 s, nothing in hand) gives
// its place to the next. While the app runs a separate-browser job on this demo (POST /job: a check, a recording), only
// the separate browser gets commands: it takes the place at once from its own older start (a check, then the run it
// starts), and from the recorder in her own browser once that has nothing in hand (or hasn't asked for 30 s: closed
// mid-command). Outside a job (one left running by a readiness check), it waits.
const agents = new Map(); let bound = null; const inHand = new Set(); let job = false;
const ALIVE_MS = 30000;
const alive = id => { const a = agents.get(id); return !!a && (Date.now() - a.at < ALIVE_MS || (id === bound && inHand.size > 0)); };
function agentOf(u) {
  const id = u.searchParams.get('agent') || 'unnamed';
  const a = agents.get(id) || { id, first: Date.now() };
  Object.assign(a, { at: Date.now(), browser: u.searchParams.get('browser') || a.browser || '', tabs: +(u.searchParams.get('tabs') || a.tabs || 0), version: u.searchParams.get('v') || a.version || '' });
  agents.set(id, a);
  const b = agents.get(bound), takes = job && !!b && a.browser === 'capture' && (b.browser === 'capture' ? a.first > b.first : !inHand.size || Date.now() - b.at >= ALIVE_MS);
  if (!bound || (bound !== id && (!alive(bound) || takes))) { if (bound !== id) log(`recorder ${id} (${a.browser}, ${a.tabs} tabs) is this receiver's${bound ? ` (${bound} ${takes ? 'makes way for the separate browser' : 'is gone'})` : ''}`); bound = id; failAll([...inHand]); inHand.clear(); retire(x => x === id); }
  return a;
}
// The polls still open for the recorders that aren't to get commands now (keep: the ones that are): answered at once.
const retire = (keep = () => false) => { for (const w of waiters.filter(x => !keep(x.agent))) w({ op: 'idle', standby: true }); };
const isCapture = id => (agents.get(id) || {}).browser === 'capture';
// Commands the recorder they went to, or were waiting for, will never answer: failed, so no one waits them out.
const failAll = (ids, error = 'the separate browser closed') => { for (const id of ids) results[id] = { id, ok: false, error }; };
const others = () => [...agents.values()].filter(a => a.id !== bound && Date.now() - a.at < ALIVE_MS).map(a => ({ id: a.id, browser: a.browser, tabs: a.tabs, secsAgo: Math.round((Date.now() - a.at) / 1000) }));
const SINCE = Date.now(), OWNER = process.env.SCENECAST_RX_OWNER || 'cli', DEMO = demo ? demo.dir : null;
// Started by the desktop app: go when the app does (it stops this receiver when it quits; this covers a crash).
const PARENT = +process.env.SCENECAST_RX_PARENT || 0;
if (PARENT) setInterval(() => { try { process.kill(PARENT, 0); } catch (e) { if (e.code !== 'EPERM') process.exit(0); } }, 3000).unref();
function body(req) { return new Promise((res, rej) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => res(Buffer.concat(c))); req.on('error', rej); }); }
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(obj)); };

const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function setupPage(browser, dir) {
  const edge = browser === 'edge', page = edge ? 'edge://extensions' : 'chrome://extensions', mac = process.platform === 'darwin';
  return `<!doctype html><meta charset="utf-8"><title>Install the Scenecast recorder</title>
<style>body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:720px;margin:48px auto;padding:0 24px;color:#1b1b1f}
h1{font-size:24px}ol{padding-left:22px}li{margin:14px 0}code{background:#f2f2f4;padding:2px 6px;border-radius:5px;font-size:14px}
button{font:inherit;padding:6px 14px;border-radius:7px;border:1px solid #c9c9cf;background:#fff;cursor:pointer}button.primary{background:#0f6cbd;color:#fff;border-color:#0f6cbd}
.state{padding:12px 16px;border-radius:9px;background:#ebf3fc;margin:20px 0}.state.ok{background:#e7f4e6;color:#0e7a0d;font-weight:600}</style>
<h1>Install the Scenecast recorder</h1>
<div class="state" id="state">Waiting for the recorder… this page turns green when it connects.</div>
<ol>
<li><strong>Open ${page}</strong>: click the address bar (${mac ? '⌘L' : 'Ctrl+L'}), paste (${mac ? '⌘V' : 'Ctrl+V'}) and press Enter. Scenecast already copied it.
 <button class="primary" id="copy">Copy ${page} again</button></li>
<li><strong>Turn on Developer mode</strong> (${edge ? 'bottom of the left side of the page' : 'top right of the page'}).</li>
<li><strong>Drag the Recorder Extension folder onto that page</strong> from the ${mac ? 'Finder' : 'File Explorer'} window Scenecast opened, or click <strong>Load unpacked</strong> and pick it:<br><code>${escHtml(dir)}</code></li>
</ol>
<script>
document.getElementById('copy').onclick = () => navigator.clipboard.writeText(${JSON.stringify(page)}).then(() => { document.getElementById('copy').textContent = 'Copied'; });
setInterval(async () => {
  const p = await fetch('/ping').then(r => r.json()).catch(() => null);
  const on = p && p.agent && (p.agent.polling || p.agent.busy || (p.agent.secsAgo !== null && p.agent.secsAgo < 30));
  const el = document.getElementById('state');
  el.className = 'state' + (on ? ' ok' : '');
  el.textContent = on ? '✓ The recorder is connected. You can close this tab.' : 'Waiting for the recorder… this page turns green when it connects.';
}, 1500);
</script>`;
}

// Coach me's window (the AI's coach posts here): the next step and the line to say, big, for the laptop screen.
let coachNow = null;
const COACH_PAGE = `<!doctype html><meta charset="utf-8"><title>Scenecast coach</title>
<style>body{font:18px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:28px 32px;color:#1b1b1f;background:#fafafa}
.k{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#6b6b75;margin:18px 0 6px}.next{font-size:30px;font-weight:600}
.say{font-size:24px;color:#0f548c;border-left:4px solid #0f6cbd;padding-left:14px}.bar{height:6px;background:#e6e6ea;border-radius:3px;margin-top:22px}
.bar div{height:6px;background:#0f6cbd;border-radius:3px}.muted{color:#6b6b75;font-size:15px}.off{color:#8a5300}</style>
<div class="muted" id="beat">Waiting for the coach…</div>
<div class="k">Next</div><div class="next" id="next">—</div>
<div class="k">Say</div><div class="say" id="say">—</div>
<div class="bar"><div id="prog" style="width:0"></div></div><p class="muted" id="state"></p>
<script>
setInterval(async () => {
  const c = await fetch('/coach.json', { cache: 'no-store' }).then(r => r.json()).catch(() => null);
  if (!c || !c.at) return;
  document.getElementById('beat').textContent = c.finished ? 'That was the whole plan. Stop recording in Scenecast when you are done.' : 'Beat ' + (c.beat + 1) + ': ' + c.beatTitle + (c.offPlan ? ' (off the plan: a suggestion)' : '');
  document.getElementById('beat').className = c.offPlan ? 'muted off' : 'muted';
  document.getElementById('next').textContent = c.next || '—';
  document.getElementById('say').textContent = c.say || '—';
  document.getElementById('prog').style.width = (c.of ? Math.round(100 * c.done / c.of) : 0) + '%';
  document.getElementById('state').textContent = !c.recording ? 'Not recording yet: press Start recording in Scenecast.' : c.busy ? 'Hold on: capturing this screen…' : 'Ready for your next step.';
}, 700);
</script>`;

createServer(async (req, res) => {
  try {
    follow();
    const u = new URL(req.url, 'http://x');
    // Only the recorder (an extension, or a local tool with no Origin) talks to the receiver: never a web page.
    const origin = req.headers.origin;
    if (origin && !/^(chrome|moz)?-?extension:\/\//.test(origin) && origin !== `http://127.0.0.1:${PORT}`) { res.writeHead(403); return res.end(); }
    // Install recorder's page, opened in the presenter's browser and profile: the steps, and a tick when it connects.
    if (req.method === 'GET' && u.pathname === '/setup') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(setupPage(u.searchParams.get('browser'), u.searchParams.get('dir'))); }
    if (req.method === 'GET' && u.pathname === '/coach') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(COACH_PAGE); }
    if (req.method === 'GET' && u.pathname === '/coach.json') return json(res, 200, coachNow || {});
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-private-network': 'true' }); return res.end(); }
    // agent: whether the recorder (extension or agent) is polling now, and when it last asked for a command or answered.
    if (req.method === 'GET' && u.pathname === '/ping') { const b = agents.get(bound) || {}; return json(res, 200, { ok: true, scenecast: 'receiver', pid: process.pid, owner: OWNER, since: SINCE, port: PORT, demo: DEMO, raw: RAW, job, urls: Object.keys(urlIndex).length, agent: { polling: waiters.length > 0, busy: inHand.size > 0, secsAgo: agentAt ? Math.round((Date.now() - agentAt) / 1000) : null, id: bound, browser: b.browser, tabs: b.tabs, others: others() } }); }
    // The recorder's checkpoint, for record start --resume.
    if (req.method === 'GET' && u.pathname === '/recording-partial') { const f = join(RAW, 'recording-partial.json'); return existsSync(f) ? json(res, 200, JSON.parse(readFileSync(f, 'utf8'))) : json(res, 404, { error: 'no checkpoint' }); }
    // Remote control: the driver long-polls for its next command.
    if (req.method === 'GET' && u.pathname === '/cmd') {
      const a = agentOf(u);
      // A recorder asks for its next command only once it has answered the last one: what the bound one still has in
      // hand was lost on the way (her browser quit mid-command, its answer didn't arrive).
      if (a.id === bound && inHand.size) { failAll([...inHand], 'the recorder never answered it'); inHand.clear(); }
      // Another recorder: no commands, and back in a few seconds (it's listed by /ping).
      if (a.id !== bound || (job && a.browser !== 'capture')) { const t = setTimeout(() => json(res, 200, { op: 'idle', standby: true }), 5000); res.on('close', () => clearTimeout(t)); return; }
      agentAt = Date.now();
      if (cmds.length) { const c = cmds.shift(); inHand.add(c.id); return json(res, 200, c); }
      // Each waiting recorder in turn; a command goes to the one that asked last (two copies of the extension
      // loaded can't strand a command on a poll that's gone).
      const w = c => { clearTimeout(t); drop(w); if (c.id) inHand.add(c.id); json(res, 200, c); };
      w.agent = a.id;
      const t = setTimeout(() => w({ op: 'idle' }), 20000);
      waiters.push(w);
      res.on('close', () => { if (!res.writableEnded) { clearTimeout(t); drop(w); } });
      return;
    }
    const buf = await body(req);
    const data = buf.length ? JSON.parse(buf.toString('utf8')) : {};
    switch (u.pathname) {
      // Another receiver wants this port (the desktop app, for the demo that's open): this one makes way.
      case '/quit': json(res, 200, { ok: true, pid: process.pid }); log('quit (asked to make way)'); setTimeout(() => process.exit(0), 100); return;
      // The app's separate-browser job on this demo starts ({ on: true }: her browser's open poll is answered, so it gets
      // nothing meant for the separate browser) or ends. At its end the separate browser has closed: what was waiting for
      // it, or out to it, fails (never run in her own browser), and its place goes to the next recorder to ask.
      case '/job': {
        const was = job;
        job = !!data.on;
        if (job === was) return json(res, 200, { ok: true });
        if (job) retire(isCapture);
        else {
          failAll(cmds.splice(0).map(c => c.id));
          if (isCapture(bound)) { failAll([...inHand]); bound = null; inHand.clear(); }
          retire();
        }
        log(`separate-browser job ${job ? 'started' : 'ended'}`);
        return json(res, 200, { ok: true });
      }
      case '/cmd': { // queue a command (from bash) → returns its id; read the result with GET /result?id=
        const c = { id: data.id || ('c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), ...data };
        if (waiters.length) waiters[waiters.length - 1](c); else cmds.push(c);
        return json(res, 200, { id: c.id });
      }
      case '/cmd/result': agentAt = Date.now(); inHand.delete(data.id); results[data.id] = data; log(`result ${data.id} ${String(data.ok)} ${clean(data.error || '').slice(0, 200)}`); return json(res, 200, { ok: true });
      case '/result': { const id = u.searchParams.get('id') || data.id; return json(res, 200, results[id] || { pending: true }); }
      case '/have': return json(res, 200, { missing: (data.urls || []).filter(x => !urlIndex[clean(x)] || urlIndex[clean(x)].error) });
      case '/res': {
        for (const it of data.items || []) {
          it.url = clean(it.url);
          if (it.error && urlIndex[it.url] && !urlIndex[it.url].error) continue;
          if (it.error) { urlIndex[it.url] = { error: clean(it.error), via: it.via }; continue; }
          const d = it.dataUrl ? fromDataUrl(it.dataUrl) : it.text !== undefined ? { type: it.type || 'text/plain', buf: Buffer.from(it.text, 'utf8') } : { type: it.type, buf: Buffer.from(it.b64 || '', 'base64') };
          if (!d) { urlIndex[it.url] = { error: 'bad data' }; continue; }
          urlIndex[it.url] = { file: storeBlob(d.buf, it.type || d.type, it.url), type: it.type || d.type, via: it.via, bytes: d.buf.length };
        }
        saveIndex();
        return json(res, 200, { ok: true, n: (data.items || []).length });
      }
      case '/snap': {
        if (badId(data.id)) return refuse(res);
        save(join(RAW, 'snaps', data.id + '.json'), data);
        const sizes = (data.docs || []).map(d => `${d.key}:${Math.round(d.html.length / 1024)}KB/${d.urls.length}u`);
        log(`snap ${data.id} ${sizes.join(' ')}`);
        return json(res, 200, { ok: true });
      }
      case '/frame': {
        if (badId(data.stream)) return refuse(res);
        const dir = join(RAW, 'streams', data.stream); mkdirSync(dir, { recursive: true });
        save(join(dir, String(data.n).padStart(4, '0') + '.json'), data);
        return json(res, 200, { ok: true });
      }
      case '/hover': { // one hover from the hover audit, and its picture
        if (badId(data.page)) return refuse(res);
        const dir = join(RAW, 'hovers', data.page); mkdirSync(dir, { recursive: true });
        const name = String(data.n).padStart(4, '0');
        if (data.shot) writeFileSync(join(dir, name + '.png'), Buffer.from(data.shot, 'base64'));
        delete data.shot;
        save(join(dir, name + '.json'), data);
        log(`hover ${data.page} ${name} ${clean(data.cand && data.cand.text || '').slice(0, 50)} ${data.res && data.res.portals ? 'portal' : ''}${data.res && data.res.ops ? ' inplace' : ''}`);
        return json(res, 200, { ok: true });
      }
      case '/shot': {
        if (badId(data.id)) return refuse(res);
        writeFileSync(join(RAW, 'shots', data.id + '.png'), Buffer.from(data.b64, 'base64'));
        log(`shot ${data.id}`);
        return json(res, 200, { ok: true });
      }
      case '/recording-partial': save(join(RAW, 'recording-partial.json'), data); return json(res, 200, { ok: true });
      case '/recording': {
        save(join(RAW, 'recording.json'), data, null, 1);
        // The window it was recorded in, on its own (small, read by every tool that loads the demo).
        if (data.viewport) save(join(RAW, 'viewport.json'), data.viewport);
        rmSync(join(RAW, 'recording-partial.json'), { force: true });
        log(`recording: ${Object.keys(data.states || {}).length} states, ${Object.keys(data.streams || {}).length} streams, ${(data.path || []).length} steps`);
        return json(res, 200, { ok: true });
      }
      case '/coach': coachNow = data; return json(res, 200, { ok: true });
      case '/log': log('driver: ' + clean(data.msg).slice(0, 2000)); return json(res, 200, { ok: true });
      default: return json(res, 404, { error: 'not found' });
    }
  } catch (e) { log('error ' + e.stack); json(res, 500, { error: String(e) }); }
}).on('error', e => { console.error(`receiver: ${e.code === 'EADDRINUSE' ? `port ${PORT} is in use (another receiver?)` : e.message}`); process.exit(1); })
  // Idle connections kept 65 s, not Node's 5: a caller busy for a few seconds between two commands (building the
  // offline walker under load) reused one this end had just closed, and its command failed ("other side closed").
  .listen(PORT, '127.0.0.1', function () { this.keepAliveTimeout = 65000; this.headersTimeout = 66000; log(`receiver on http://127.0.0.1:${PORT} → ${RAW}`); });
