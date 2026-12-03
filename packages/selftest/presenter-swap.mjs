// Who's presenting, on the fixture (called by selftest.mjs once the fixture replica is built, or on its own on a kept
// self-test demo): the build found the presenter (the fixture's "Hi Jessica," greeting); ?presenter= in the link swaps
// it in a real page; `scenecast presenter "Name"` swaps it on the next load with no rebuild; a kept story name
// ("Kestrel", the answer's supplier, which a recorded "Jessica Kestrel" would share) is left alone; the checklist's leftover scan passes,
// and fails on a swap broken on purpose. Paths by path.join and arguments as arrays: it runs the same on Windows.
//   node packages/selftest/presenter-swap.mjs <demo dir>      (SCENECAST_BIN, else target/debug/scenecast)
import './reap.mjs';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { freePort } from '@stuntdouble/core/lib/server.mjs';
import { builtFiles, presenterLeftovers } from '@stuntdouble/checks/presenter-check.mjs';
import { selftestGuard } from './guard.mjs';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(KIT, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const binary = () => process.env.SCENECAST_BIN ? resolvePath(process.env.SCENECAST_BIN) : join(ROOT, 'target', 'debug', process.platform === 'win32' ? 'scenecast.exe' : 'scenecast');
const scenecast = (BIN, DEMO, ...args) => new Promise(res => {
  const p = spawn(BIN, args, { cwd: DEMO, env: { ...process.env, REPLICA_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('close', code => res({ code, out }));
});
// Text of the stage as the presenter sees it: the page, its shadow roots and same-origin frames.
const stageText = page => page.evaluate(() => {
  const out = [];
  const walk = root => { for (const e of root.querySelectorAll('*')) { if (e.shadowRoot) walk(e.shadowRoot); if (e.tagName === 'IFRAME') { try { if (e.contentDocument) { out.push(e.contentDocument.body?.innerText || ''); walk(e.contentDocument); } } catch (x) { /* another origin */ } } } };
  out.push(document.body.innerText); walk(document);
  return out.join('\n');
});

export async function presenterSwapTest({ DEMO, check, BIN = binary() }) {
  const t0 = Date.now();
  const pjFile = join(DEMO, 'presenter.json');
  const original = existsSync(pjFile) ? readFileSync(pjFile, 'utf8') : null;
  const pj = () => JSON.parse(readFileSync(pjFile, 'utf8'));
  // 1 · The build found who presented: the fixture greets Jessica.
  check('presenter: the build finds who presented', !!original && pj().recorded?.name === 'Jessica' && pj().recorded.found.some(f => f.startsWith('greeting')), original);
  const start = join(DEMO, 'data', 'snaps', 'chat-start.html');
  const builtAt = statSync(start).mtimeMs;
  const port = await freePort();
  const srv = spawn(process.execPath, [join(KIT, 'player', 'serve.mjs'), '--demo', DEMO, '--port', String(port), '--no-editor'], { cwd: DEMO, stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, REPLICA_NO_OPEN: '1' } });
  const url = `http://127.0.0.1:${port}/`;
  let b = null;
  try {
    for (let i = 0; i < 150; i++) { try { if ((await fetch(url + '__replica/status')).ok) break; } catch (e) { /* not up yet */ } await sleep(100); }
    b = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
    const ctx = await b.newContext({ viewport: { width: 1600, height: 900 } });
    const p = await ctx.newPage();
    const load = async (q = '') => { await p.goto(url + q); await p.waitForFunction(() => window.d1 && window.d1.state.active); await p.evaluate(() => window.d1.idle()); await sleep(300); return stageText(p); };
    // 2 · ?presenter= in the link: a real page shows the new name.
    let text = await load('?presenter=' + encodeURIComponent('Avery Quinn'));
    check('presenter: ?presenter= swaps the greeting in the page', /Hi Avery\b/.test(text) && !/Hi Jessica\b/.test(text), text.slice(0, 300));
    // 3 · `scenecast presenter "Name"` (a name with a space, as one argument), then a plain load: no rebuild.
    let r = await scenecast(BIN, DEMO, 'presenter', 'Robin Vale', '--keep', 'Kestrel');
    text = await load();
    check('presenter: `presenter "Name"` swaps it on the next load, with no rebuild',
      r.code === 0 && pj().now?.name === 'Robin Vale' && /Hi Robin\b/.test(text) && statSync(start).mtimeMs === builtAt && readFileSync(start, 'utf8').includes('Hi Jessica'), r.out + text.slice(0, 300));
    r = await scenecast(BIN, DEMO, 'presenter');
    check('presenter: alone, it prints who recorded and who presents now', r.code === 0 && /Recorded: Jessica/.test(r.out) && /Now: +Robin Vale/.test(r.out) && /Kept: +Kestrel/.test(r.out), r.out);
    // 4 · A story name kept: "Jessica Kestrel" presented, "Kestrel" is the story's supplier. It stays as it is.
    writeFileSync(pjFile, JSON.stringify({ ...pj(), recorded: { ...pj().recorded, name: 'Jessica Kestrel', set: true } }, null, 2) + '\n');
    const cookie = `d1-presenter-${port}=` + encodeURIComponent(JSON.stringify({ name: 'Robin Vale' }));
    const story = builtFiles(DEMO).filter(f => /^data\/(snaps|streams)\//.test(f.file) && f.text.includes('Kestrel moved'));
    const serve = async () => story.length ? (await fetch(url + story[0].file.slice('data/'.length), { headers: { cookie } })).text() : '';
    const kept = await serve();
    // Without keep, the same page would swap it (so the check above can tell).
    const withKeep = readFileSync(pjFile, 'utf8');
    writeFileSync(pjFile, JSON.stringify({ ...pj(), keep: [] }, null, 2) + '\n');
    const unkept = await serve();
    writeFileSync(pjFile, withKeep);
    check('presenter: a kept story name is never swapped', story.length > 0 && kept.includes('Kestrel moved') && !kept.includes('Vale moved') && unkept.includes('Vale moved'), story.map(f => f.file).join(', ') + ' ' + kept.slice(0, 300));
    // 5 · The checklist's leftover scan passes on the replica's swap, and fails on a broken one, naming the file.
    r = await scenecast(BIN, DEMO, 'check', '--only', 'presenter');
    const item = (JSON.parse(readFileSync(join(DEMO, '.out', 'fidelity.json'), 'utf8')).items || []).find(i => i.id === 'presenter') || {};
    check('presenter: the leftover scan passes (kept names left out)', r.code === 0 && ['pass', 'warn'].includes(item.status) && /Robin Vale/.test(item.detail), JSON.stringify(item) + r.out.slice(-400));
    const broken = presenterLeftovers({ files: builtFiles(DEMO), presenter: pj(), swap: t => t });
    check('presenter: the leftover scan fails on a broken swap, naming the file', broken.fails.some(f => f.file === 'data/snaps/chat-start.html' && f.form === 'Jessica'), JSON.stringify(broken.fails.slice(0, 3)));
    // 6 · --clear: back to the recorded presenter.
    writeFileSync(pjFile, original);
    await scenecast(BIN, DEMO, 'presenter', 'Robin Vale');
    r = await scenecast(BIN, DEMO, 'presenter', '--clear');
    text = await load();
    check('presenter: --clear goes back to the recorded presenter', r.code === 0 && pj().now === null && /Hi Jessica\b/.test(text), r.out + text.slice(0, 200));
    await ctx.close();
  } finally {
    if (b) await b.close().catch(() => {});
    srv.kill();
    if (original !== null) writeFileSync(pjFile, original);
  }
  return { secs: Math.round((Date.now() - t0) / 1000) };
}

if (process.argv[1] && process.argv[1].endsWith('presenter-swap.mjs')) {
  const fails = [];
  const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${detail}` : '')); if (!ok) fails.push(name); };
  await selftestGuard({ tmp: dirname(resolvePath(process.argv[2])), kept: [dirname(resolvePath(process.argv[2]))] });
  const t = await presenterSwapTest({ DEMO: process.argv[2], check });
  console.log(`${fails.length ? `${fails.length} FAILED` : 'ALL PASS'} (${JSON.stringify(t)})`);
  process.exit(fails.length ? 1 : 0);
}
