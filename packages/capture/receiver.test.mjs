import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Its own port, outside the app's receivers (47621–47630), and its own folder.
const RX = 47696;
const tmp = mkdtempSync(join(tmpdir(), 'receiver-'));
const rx = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'receiver.mjs'), join(tmp, 'raw'), String(RX)], { stdio: 'ignore', env: { ...process.env, SCENECAST_TEST_FENCE: tmp } });
after(() => { rx.kill(); rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ping = () => fetch(`http://127.0.0.1:${RX}/ping`).then(r => r.json()).catch(() => null);
const jobs = on => fetch(`http://127.0.0.1:${RX}/job`, { method: 'POST', body: JSON.stringify({ on }) });
// A recorder asking for its next command once (the long poll let go).
const poll = async (agent, browser) => {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 300);
  await fetch(`http://127.0.0.1:${RX}/cmd?agent=${agent}&browser=${browser}&tabs=1`, { signal: c.signal }).catch(() => {});
  clearTimeout(t);
  return (await ping()).agent.id;
};
// A poll left open until it's answered, and a command queued (its id).
const open = (agent, browser) => fetch(`http://127.0.0.1:${RX}/cmd?agent=${agent}&browser=${browser}&tabs=1`).then(r => r.json());
const cmd = op => fetch(`http://127.0.0.1:${RX}/cmd`, { method: 'POST', body: JSON.stringify({ op }) }).then(r => r.json());
const result = id => fetch(`http://127.0.0.1:${RX}/result?id=${id}`).then(r => r.json());
const STANDBY = { op: 'idle', standby: true };

test('in a separate-browser job, the separate browser takes the receiver at once, from her own browser\'s recorder and from its own older start; outside one, it waits', async () => {
  for (let i = 0; i < 50 && !(await ping()); i++) await sleep(100);
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  assert.equal(await poll('capture-a', 'capture'), 'ext-1');
  await jobs(true);
  assert.equal(await poll('capture-a', 'capture'), 'capture-a');
  assert.equal(await poll('ext-1', 'chrome'), 'capture-a');
  assert.equal(await poll('capture-b', 'capture'), 'capture-b');
  assert.equal(await poll('capture-a', 'capture'), 'capture-b');
  await jobs(false);
  assert.equal(await poll('capture-c', 'capture'), 'capture-c');
});

test('at a job\'s end, what was out to the separate browser or waiting for it fails, never reaching her browser, which gets the receiver back', async () => {
  await jobs(true);
  assert.equal(await poll('capture-d', 'capture'), 'capture-d');
  const out = await cmd('snap');
  assert.equal((await open('capture-d', 'capture')).op, 'snap');
  const waiting = await cmd('goto');
  await jobs(false);
  const c = new AbortController(), t = setTimeout(() => c.abort(), 300);
  const got = await fetch(`http://127.0.0.1:${RX}/cmd?agent=ext-1&browser=chrome&tabs=1`, { signal: c.signal }).then(r => r.json()).catch(() => null);
  clearTimeout(t);
  assert.equal(got, null);
  assert.equal((await ping()).agent.id, 'ext-1');
  assert.equal((await result(out.id)).ok, false);
  assert.equal((await result(waiting.id)).ok, false);
  assert.equal(await poll('capture-e', 'capture'), 'ext-1');
});

test('as a job starts, her browser\'s open poll is answered, and nothing sent before the separate browser connects reaches her browser', async () => {
  const ext = open('ext-1', 'chrome');
  await sleep(150);
  await jobs(true);
  assert.deepEqual(await ext, STANDBY);
  const early = await cmd('goto');
  assert.deepEqual(await open('ext-1', 'chrome'), STANDBY);
  assert.equal((await open('capture-f', 'capture')).id, early.id);
  await jobs(false);
});

test('the separate browser takes over from her browser only once her browser has nothing in hand', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const busy = await cmd('front');
  assert.equal((await open('ext-1', 'chrome')).id, busy.id);
  await jobs(true);
  assert.equal(await poll('capture-g', 'capture'), 'ext-1');
  await fetch(`http://127.0.0.1:${RX}/cmd/result`, { method: 'POST', body: JSON.stringify({ id: busy.id, ok: true }) });
  assert.equal(await poll('capture-g', 'capture'), 'capture-g');
  await jobs(false);
});

test('a command her browser lost (it asks again without answering) fails, and doesn\'t keep the separate browser out', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const lost = await cmd('look');
  assert.equal((await open('ext-1', 'chrome')).id, lost.id);
  await jobs(true);
  assert.equal(await poll('capture-h', 'capture'), 'ext-1');
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  assert.equal((await result(lost.id)).ok, false);
  assert.equal(await poll('capture-h', 'capture'), 'capture-h');
  await jobs(false);
});

test('told a job has ended when none is running, the receiver changes nothing', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const queued = await cmd('front');
  await jobs(false);
  assert.equal((await open('ext-1', 'chrome')).id, queued.id);
});

test('credentials a page holds never reach the raw folder or the log, and a scrubbed URL is still found', async () => {
  for (let i = 0; i < 50 && !(await ping()); i++) await sleep(100);
  // Planted here, so this file holds none.
  const r = (n, s) => Array.from({ length: n }, (_, i) => 'Qx7Lm2Pw5RAb3Xk9Tz4Vn8'[(i * s + n) % 22]).join('');
  const bearer = r(44, 3), key = r(32, 5), sig = r(40, 7), cut = r(48, 9);
  const post = (path, body) => fetch(`http://127.0.0.1:${RX}${path}`, { method: 'POST', body: JSON.stringify(body) }).then(x => x.json());
  const url = `https://cdn.example.com/app.css?sv=1&sig=${sig}`;
  const marks = '<div data-sdn="123" data-sd-anchor="12 0 38 0 200 38" data-sd-fit="1107 500 world 2"><img src="d1res://0"><iframe src="d1frame://f0"></iframe></div>';
  await post('/snap', { id: 's1', docs: [{ key: 'main', html: `${marks}<pre>Authorization: Bearer ${bearer}</pre>`, urls: [url], meta: {} }] });
  await post('/frame', { stream: 'st', n: 1, data: JSON.stringify({ headers: { 'x-api-key': key } }) });
  await post('/res', { items: [{ url, type: 'text/css', text: `/* Bearer ${bearer} */ body{}` }] });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('Bearer ' + bearer)]);
  await post('/res', { items: [{ url: 'https://cdn.example.com/note.txt', type: 'text/plain', text: `token: Bearer ${key}` }, { url: 'https://cdn.example.com/page.html', type: 'text/html', text: `<p>Bearer ${sig}</p>` }, { url: 'https://cdn.example.com/i.png', type: 'image/png', b64: png.toString('base64') }] });
  // A driver message cut at 2000 characters right through a token.
  await post('/log', { msg: 'x'.repeat(2000 - ' Bearer '.length - 10) + ' Bearer ' + cut });
  await post('/cmd/result', { id: 'nope', ok: false, error: `fetch failed: ${url}` });
  const failed = `https://cdn.example.com/gone.css?sv=1&sig=${sig}`, latin = Buffer.from('a::after{content:"\xa9"}', 'latin1');
  await post('/res', { items: [{ url: failed, error: `GET ${failed} timed out` }, { url: 'https://cdn.example.com/latin.css', type: 'text/css', b64: latin.toString('base64') }] });
  assert.deepEqual((await post('/have', { urls: [url] })).missing, []);
  const raw = join(tmp, 'raw'), files = [];
  (function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(raw);
  // Binary blobs are kept byte for byte (the secret scan skips them too); every text file is checked.
  const text = files.filter(f => !f.endsWith('.png')), all = text.map(f => readFileSync(f, 'latin1')).join('\n');
  assert.ok(all.includes('Bearer ') && all.includes('fetch failed'));
  for (const v of [bearer, key, sig, cut]) assert.ok(!all.includes(v.slice(0, 10)) && !all.includes(v.slice(-10)), 'a part of a credential was written: ' + [bearer, key, sig, cut].indexOf(v) + ' ' + text.filter(f => readFileSync(f, 'latin1').includes(v.slice(0, 10)) || readFileSync(f, 'latin1').includes(v.slice(-10))).map(f => f.slice(raw.length)));
  assert.doesNotMatch(all, /redacted/i);
  // An id that looks like a credential is refused, with nothing written under it or any other name.
  const odd = 'sk-' + '_'.repeat(32);
  const before = readdirSync(join(raw, 'snaps')).length;
  const refused = await fetch(`http://127.0.0.1:${RX}/snap`, { method: 'POST', body: JSON.stringify({ id: odd, docs: [] }) });
  assert.equal(refused.status, 400);
  assert.ok(!(await refused.text()).includes(odd));
  assert.equal(readdirSync(join(raw, 'snaps')).length, before);
  // Her ids and marks are as they came; the address in the snap is the address urls.json keeps; a binary blob is as it came.
  const snap = JSON.parse(readFileSync(join(raw, 'snaps', 's1.json'), 'utf8'));
  assert.ok(snap.docs[0].html.startsWith(marks));
  // Bytes that aren't UTF-8 are kept as they came.
  const index = JSON.parse(readFileSync(join(raw, 'urls.json'), 'utf8'));
  assert.deepEqual(readFileSync(join(raw, 'blobs', index['https://cdn.example.com/latin.css'].file)), latin);
  assert.ok(index[snap.docs[0].urls[0]] && index[snap.docs[0].urls[0]].file, 'the snap\'s address is a urls.json key');
  assert.deepEqual(readFileSync(join(raw, 'blobs', index['https://cdn.example.com/i.png'].file)), png);
  // What the scrub made is recorded for the build's leak scans.
  const made = JSON.parse(readFileSync(join(raw, '.scrub-made.json'), 'utf8'));
  const captured = text.filter(f => !f.endsWith('.scrub-made.json')).map(f => readFileSync(f, 'latin1')).join('\n');
  const shown = /Bearer (\S+?)<\/pre>/.exec(snap.docs[0].html)[1];
  assert.ok(made.includes(shown) && made.some(v => captured.includes(v) && v !== shown), 'the values in the captures are in the record');
});
