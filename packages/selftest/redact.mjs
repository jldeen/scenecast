// Redaction end to end, headless, on macOS, Windows and Linux: a capture of the fixture product's chat screen
// (examples/fixture-app: the sidebar with its logo and Projects, Jessica's greeting, the supplier and the PO, a streamed
// answer cut mid-word) is built; in the editor (scenecast edit) a text, an element with an aria-label and a region
// over the logo are marked; the build again. Then: no form of any original in any built file or in an export (as
// written in any case, URL-encoded, HTML-escaped, JSON-escaped, base64), the text has the same shape, the block has the
// element's size in the replica, the logo's pixels under the region are solid in the image itself, the check fails on
// a planted original without printing it, and redact.json is never exported.
//   node packages/selftest/redact.mjs [--keep]
import './reap.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium } from 'playwright-core';
import { selftestGuard } from './guard.mjs';
import { shape, neutral } from '@stuntdouble/core/lib/redact.mjs';
import { has } from '@stuntdouble/core/lib/at.mjs';

const temp = mkdtempSync(join(tmpdir(), 'scenecast-redact-'));
await selftestGuard({ tmp: temp });
const keep = process.argv.includes('--keep');
const demo = join(temp, 'fixture'), raw = join(temp, 'raw');
const binary = process.env.SCENECAST_BIN ? resolve(process.env.SCENECAST_BIN) : resolve('target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
const env = { ...process.env, REPLICA_RAW: raw, STUNTDOUBLE_PACKS: '', REPLICA_NO_OPEN: '1', SCENECAST_SCRUB_CACHE: 'off' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = (args, ok = true) => {
  const r = spawnSync(binary, args, { env, encoding: 'utf8', timeout: 180000 });
  if (ok) assert.equal(r.status, 0, `scenecast ${args.join(' ')}: ${r.stderr}\n${r.stdout}`);
  return r;
};
const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const files = root => statSync(root).isFile() ? [root] : readdirSync(root).flatMap(f => files(join(root, f)));
const PASS = m => console.log('PASS ' + m);

// The fixture's logo, bigger (40×40, a solid teal), so a region can cover part of it.
function png(w, h, rgba) {
  const chunk = (type, data) => { const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from(rgba)))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const TEAL = [0, 128, 128, 255];
const TEXT = 'Contoso 4471', LABEL = 'Projects';
// A portal link as Azure writes it: an encoded subscription id in the path (marked while recording), a tenant id (shown
// text: never changed unless marked) and a signature (a secret: swapped for a value of the same shape) in the query.
// And her own account in the user menu: personal data, left exactly as captured.
const SEG = '4l4JyRSjQx6bchkWNEKU0w', TID = '72f988bf-86f1-41af-91ab-2d7cd011db47', SIG = 'q8ZtR2mVx0LkP4nYw7Hs3JcB';
const ME = 'jessica@caldova.com';
const PORTAL = `https://portal.example/#@fixture/resource/subscriptions/${SEG}/overview?tid=${TID}&amp;sig=${SIG}`;

let srv = null, browser = null;
const stop = () => { if (!srv) return; if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(srv.pid), '/T', '/F'], { stdio: 'ignore' }); else srv.kill(); srv = null; };
async function serve(args) {
  const port = await freePort();
  srv = spawn(binary, [...args, '--demo', demo, '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 200; i++) { try { if ((await fetch(url)).ok) return url; } catch (e) {} await sleep(100); }
  throw new Error('the replica server didn\'t start: ' + out);
}
async function open(url) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
  await page.goto(url);
  await page.waitForFunction(() => window.d1 && window.d1.state.active && window.d1.doc('app') && window.d1.doc('app').body);
  return page;
}
// Where an element of the app's page is, in the window.
const boxOf = (page, sel) => page.evaluate(sel => { const d = window.d1.doc('app'), e = d.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(), f = d.defaultView.frameElement.getBoundingClientRect(); return { x: f.x + r.left, y: f.y + r.top, w: r.width, h: r.height }; }, sel);

try {
  run(['new', 'fixture', '--dir', temp, '--app', 'app=https://fixture.invalid']);
  for (const dir of ['blobs', 'snaps', 'streams']) mkdirSync(join(raw, dir), { recursive: true });
  const logo = png(40, 40, TEAL), logoFile = createHash('sha256').update(logo).digest('hex').slice(0, 24) + '.png';
  writeFileSync(join(raw, 'blobs', logoFile), logo);
  writeFileSync(join(raw, 'urls.json'), JSON.stringify({ 'https://fixture.invalid/icon.png': { file: logoFile } }));
  // The chat screen as the fixture product shows it (examples/fixture-app/server.mjs), the sensitive parts in places
  // a text can hide: across tags, in attributes, in a link's query, in the page's title.
  writeFileSync(join(raw, 'snaps', 'chat.json'), JSON.stringify({ docs: [{
    key: 'main', parent: null, frameUrl: '', urls: ['https://fixture.invalid/icon.png'], inline: {},
    meta: { title: `${TEXT} · Fixture`, url: 'https://fixture.invalid/', viewport: { w: 1200, h: 800, dpr: 1 }, colorScheme: 'light', customElements: [] },
    html: `<!doctype html><html><head><style>body{margin:0;font:16px/1.4 Arial,sans-serif}.side{padding:20px}.brand img{display:block}.sec{font:inherit;padding:4px 12px}</style></head><body><nav aria-label="Sidebar" class="side"><div class="brand"><img src="d1res://0" alt="" width="40" height="40"> <span class="label">Fixture</span></div><button class="sec label" aria-expanded="true" aria-label="${LABEL}">${LABEL}</button><ul class="proj"><li>Kestrel</li><li>${TEXT}</li></ul></nav><main><h1 class="hello">Hi Jessica, what are we working on?</h1><p title="${TEXT.toUpperCase()}">Supplier <b>Contoso</b> 4471 moved the ship date.</p><a href="https://fixture.invalid/po?vendor=${encodeURIComponent(TEXT)}">PO-450101</a><p data-vendor="${TEXT.toLowerCase()}">${TEXT}</p> <div id="me" title="${ME}">Jessica · ${ME}</div><a id="portal" href="${PORTAL}" title="Subscription ${SEG}" style="background:url(/x/${SEG}.png) no-repeat">Open in the portal</a></main></body></html>`,
  }] }));
  mkdirSync(join(raw, 'streams', 'answer'));
  ['Kestrel moved the date for Cont', `Kestrel moved the date for ${TEXT} by six days. See subscription ${SEG}.`].forEach((t, n) => writeFileSync(join(raw, 'streams', 'answer', `${n}.json`), JSON.stringify({ n, t: n * 100, urls: [], inline: {}, html: `<body><div class="msg-ai"><p>${t}</p></div></body>` })));
  writeFileSync(join(demo, 'recording.json'), JSON.stringify({ states: { chat: { app: 'app', snap: 'chat' } }, streams: { answer: { to: 'chat', frames: [0, 1] } }, beats: [{ label: 'Chat', active: 'app', states: { app: 'chat' } }] }));
  // A signature in a raw capture stops the build until it's redacted: same shape, never a marker.
  assert.equal(run(['build', '--demo', demo, '--force'], false).status, 1);
  run(['scrub', raw, '--redact']);
  const rawSnap = readFileSync(join(raw, 'snaps', 'chat.json'), 'utf8');
  assert.ok(rawSnap.includes(`sig=${neutral(SIG)}`) && !/redacted/i.test(rawSnap), 'the raw signature is neutral');
  run(['build', '--demo', demo, '--force']);
  assert.match(readFileSync(join(demo, 'data', 'snaps', 'chat.html'), 'utf8'), /Contoso/, 'the first build has the text (nothing marked yet)');

  // ---- marked while recording: a URL path segment ----
  const rec = run(['record', 'redact', SEG, '--demo', demo]);
  assert.match(rec.stdout, /"added":\s*true/, rec.stdout);

  // ---- marked in the editor (Scenecast's), or as the editor writes them (StuntDouble on its own) -------------------
  browser = await chromium.launch({ headless: true });
  let url, page, button, img;
  if (has('editor')) {
    url = await serve(['edit', '--no-open']);
    page = await open(url + '?edit=1');
    await page.waitForFunction(() => window.d1.editor && window.d1.editor.on);
    button = await boxOf(page, 'button[aria-label="Projects"]'); img = await boxOf(page, '.brand img');
    assert.ok(button && button.w > 20 && img && img.w === 40, JSON.stringify({ button, img }));
    const d1 = (fn, arg) => page.evaluate(fn, arg);
    const r1 = await d1(t => window.d1.editor.redactText(t), TEXT);
    assert.equal(r1 && r1.shape, shape(TEXT));
    const r2 = await d1(([x, y]) => window.d1.editor.redactElementAt(x, y), [button.x + button.w / 2, button.y + button.h / 2]);
    assert.ok(r2 && r2.ok, 'element marked');
    // The region: the logo's top-left quarter (the image stays; its pixels under the box are painted).
    const r3 = await d1(b => window.d1.editor.redactRegion(b), { x: img.x - 4, y: img.y - 4, w: 24, h: 24 });
    assert.ok(r3 && r3.ok, 'region marked');
    const marks = JSON.parse(readFileSync(join(demo, 'redact.json'), 'utf8'));
    assert.deepEqual(marks.text.map(t => t.from), [SEG, TEXT]);
    assert.equal(marks.elements[0].snap, 'chat');
    assert.equal(marks.elements[0].selector, 'button[aria-label="Projects"]');
    assert.deepEqual(marks.elements[0].texts, [LABEL]);
    assert.equal(marks.regions[0].images.length, 1);
    assert.ok(Math.abs(marks.regions[0].images[0].w - 20) < 0.5 && Math.abs(marks.regions[0].images[0].x) < 0.5, JSON.stringify(marks.regions[0]));
    assert.equal(await d1(() => window.d1.doc('app').querySelectorAll('[data-sc-redacted]').length), 1, 'the element is blocked at once');
    PASS('a text, an element and a region marked in the editor, saved to redact.json');
    await page.close(); stop();
  } else {
    url = await serve(['serve']);
    page = await open(url);
    button = await boxOf(page, 'button[aria-label="Projects"]'); img = await boxOf(page, '.brand img');
    const src = await page.evaluate(() => window.d1.doc('app').querySelector('.brand img').getAttribute('src'));
    const v = JSON.parse(readFileSync(join(demo, 'redact.json'), 'utf8'));
    v.text.push({ from: TEXT });
    const d = await page.evaluate(() => getComputedStyle(window.d1.doc('app').querySelector('button[aria-label="Projects"]')).display);
    v.elements = [{ snap: 'chat', selector: 'button[aria-label="Projects"]', nth: 0, w: button.w, h: button.h, d, texts: [LABEL] }];
    v.regions = [{ snap: 'chat', rect: { x: img.x - 4, y: img.y - 4, w: 24, h: 24 }, elements: [], texts: [], images: [{ src: new URL(src, url).pathname, x: 0, y: 0, w: 20, h: 20 }] }];
    writeFileSync(join(demo, 'redact.json'), JSON.stringify(v, null, 2));
    console.log('SKIP the editor\'s Redact (@scenecast/editor isn\'t installed): marks written as it writes them');
    await page.close(); stop();
  }

  // ---- built ------------------------------------------------------------------------------------------------------
  const built = run(['build', '--demo', demo]);
  assert.match(built.stdout, /redact: 3 mark\(s\), 1 image region\(s\): none of it in the build/, built.stdout);
  const originals = [TEXT, LABEL, SEG, SIG];
  const forms = o => [o, o.toLowerCase(), o.toUpperCase(), encodeURIComponent(o), o.replace(/ /g, '+'), JSON.stringify(o).slice(1, -1), Buffer.from(o).toString('base64').slice(0, 12)];
  const absent = (root, what) => {
    for (const f of files(root)) {
      const text = readFileSync(f).toString('latin1');
      for (const o of originals) for (const v of forms(o)) assert.ok(!text.toLowerCase().includes(v.toLowerCase()), `${what}: ${f.slice(root.length)} has a form of ${o[0]}…`);
    }
  };
  absent(join(demo, 'data'), 'data'); absent(join(demo, 'manifest.json'), 'manifest');
  const report = readFileSync(join(demo, '.out', 'redact-report.json'), 'utf8');
  assert.ok(!/contoso|projects/i.test(report) && JSON.parse(report).leaks.length === 0, report);
  PASS('no form of any original in any built file, nor in the check\'s report');

  const html = readFileSync(join(demo, 'data', 'snaps', 'chat.html'), 'utf8');
  const to = shape(TEXT);
  assert.match(to, /^[A-Z][a-z]{6} \d{4}$/);
  assert.ok(html.includes(`<li>${to}</li>`) && html.includes(`title="${to.toUpperCase()}"`) && html.includes(`data-vendor="${to.toLowerCase()}"`) && html.includes(encodeURIComponent(to)), html);
  assert.ok(html.replace(/<[^>]+>/g, '').includes(to), 'across tags');
  const frames = readdirSync(join(demo, 'data', 'streams', 'answer')).filter(f => f.endsWith('.html')).map(f => readFileSync(join(demo, 'data', 'streams', 'answer', f), 'utf8'));
  assert.ok(frames.some(f => f.includes(`for ${to.slice(0, 4)}</p>`)) && frames.some(f => f.includes(`for ${to} by six days`)), frames.join('\n'));
  PASS('the text has the same shape everywhere it was (attributes, query, any case), and a frame cut mid-word too');

  // The portal link stays believable: the segment is a segment of the same shape, the tenant id a GUID, the signature a
  // signature; no marker anywhere (a hover shows the href in the status bar).
  const href = /<a id="portal" href="([^"]*)"/.exec(html)[1];
  assert.equal(href, `https://portal.example/#@fixture/resource/subscriptions/${shape(SEG)}/overview?tid=${TID}&amp;sig=${neutral(SIG)}`);
  assert.ok(html.includes(`<div id="me" title="${ME}">Jessica · ${ME}</div>`), 'her account, as captured');
  assert.match(shape(SEG), /^\d[a-z]\d[A-Za-z]{7}\d[A-Za-z]{9}\d[a-z]$/);
  assert.ok(html.includes(`url(/x/${shape(SEG)}.png)`) && frames.some(f => f.includes(`subscription ${shape(SEG)}.`)), 'css url() and a frame');
  for (const f of files(join(demo, 'data'))) assert.ok(!/redacted\]|\[redacted|removed\]/i.test(readFileSync(f, 'latin1')), f);
  const repl = JSON.parse(readFileSync(join(demo, '.out', 'replacements.json'), 'utf8'));
  assert.equal(repl.automatic.shownText, 0);
  assert.ok(repl.reportedOnly.personalData >= 2 && repl.marked.texts === 3, JSON.stringify(repl));
  PASS('only what was marked changed: the path segment has the same shape; the tenant id and her email are as captured; no marker; nothing automatic in shown text');

  // ---- in the replica: the block's box, the logo's pixels ---------------------------------------------------------
  url = await serve(['serve']);
  page = await open(url);
  const block = await boxOf(page, '[data-sc-redacted]');
  const inside = await page.evaluate(() => { const e = window.d1.doc('app').querySelector('[data-sc-redacted]'); return { text: e.textContent, attrs: [...e.attributes].map(a => a.name).sort() }; });
  assert.ok(Math.abs(block.w - button.w) < 0.6 && Math.abs(block.h - button.h) < 0.6, JSON.stringify({ block, button }));
  assert.deepEqual(inside, { text: '', attrs: ['aria-hidden', 'class', 'data-sc-redacted', 'style'] });
  const px = await page.evaluate(async () => {
    const im = window.d1.doc('app').querySelector('.brand img');
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
    const blob = await (await fetch(new URL(im.getAttribute('src'), location.href))).blob();
    const bmp = await createImageBitmap(blob); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
    const at = (x, y) => [...g.getImageData(x, y, 1, 1).data];
    return { size: [im.naturalWidth, im.naturalHeight], painted: [at(0, 0), at(10, 10), at(19, 19)], kept: [at(21, 21), at(39, 39), at(30, 5)] };
  });
  assert.deepEqual(px.size, [40, 40]);
  assert.ok(px.painted.every(p => p.join() === '27,27,27,255'), JSON.stringify(px));
  assert.ok(px.kept.every(p => p.join() === TEAL.join()), JSON.stringify(px));
  PASS('the block has the element\'s size and nothing of it; the logo\'s pixels under the region are solid in the image itself');
  await page.close(); stop();

  // ---- exported, and the check ------------------------------------------------------------------------------------
  const out = join(temp, 'export');
  run(['export-html', demo, out]);
  absent(out, 'export');
  assert.ok(!files(out).some(f => /redact\.json$/.test(f)), 'redact.json is never exported');
  const ok = run(['redact', '--demo', demo, 'check', out]);
  assert.match(ok.stdout, /none of it in/);
  // An original planted in a copy of the export: the check fails, says where, never what.
  const planted = join(temp, 'planted');
  cpSync(out, planted, { recursive: true });
  writeFileSync(join(planted, 'assets', 'leak.txt'), `x ${TEXT.toLowerCase()} y ${Buffer.from('::' + LABEL).toString('base64')} <a href="?tid=[REDACTED]">`);
  const bad = run(['redact', '--demo', demo, 'check', planted], false);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /planted\/assets\/leak\.txt:2 C… \(12 chars, #[0-9a-f]{8}\) \(text\)/);
  assert.match(bad.stderr, /leak\.txt:\d+ P… \(8 chars, #[0-9a-f]{8}\) \(base64\)/);
  assert.match(bad.stderr, /leak\.txt:\d+ a redaction marker \(marker\)/);
  assert.ok(!/contoso|projects/i.test(bad.stdout + bad.stderr + readFileSync(join(demo, '.out', 'redact-report.json'), 'utf8')));
  PASS('the export has none of it; the check fails on a planted original by file:offset, never showing it');

  // A marker in a capture (a page that showed "[REDACTED]" itself, or an old recorder's): the build fails, saying where.
  const snapFile = join(raw, 'snaps', 'chat.json');
  writeFileSync(snapFile, readFileSync(snapFile, 'utf8').replace('Open in the portal', 'Open [REDACTED]'));
  const marked = run(['build', '--demo', demo], false);
  assert.equal(marked.status, 1, marked.stdout + marked.stderr);
  assert.match(marked.stderr, /data\/snaps\/chat\.html:\d+ a redaction marker \(marker\)/);
  writeFileSync(snapFile, readFileSync(snapFile, 'utf8').replace('Open [REDACTED]', 'Open in the portal'));
  run(['build', '--demo', demo]);
  PASS('a [REDACTED] marker in built output fails the build');

  // The quick check's item.
  const quick = spawnSync(binary, ['quick', '--demo', demo, '--only', 'redact'], { env, encoding: 'utf8', timeout: 300000 });
  const q = JSON.parse(readFileSync(join(demo, '.out', 'quick.json'), 'utf8')).items.find(i => i.id === 'redact');
  assert.ok(q && q.status === 'pass', quick.stdout.slice(-1500) + quick.stderr.slice(-1500));
  PASS('scenecast quick: Redacted for good');
  console.log('redaction: all passed');
} finally {
  stop();
  if (browser) await browser.close().catch(() => {});
  if (keep) console.log('kept: ' + temp); else rmSync(temp, { recursive: true, force: true });
}
