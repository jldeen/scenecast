// A combobox that is a text box (Fluent's fui-Combobox, as Foundry has it: <input role="combobox" aria-expanded
// placeholder>), recorded through the extension:
//   1. the side-state sweep opens it as a trigger (its listbox captured, as a menu's is);
//   2. her click on it is a step of the path (it opened the listbox), so her click on an option comes from that screen.
//   node packages/selftest/combobox.mjs
import './reap.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildExtension } from '@stuntdouble/capture/build.mjs';
import { send } from '@stuntdouble/capture/cli.mjs';
import { selftestGuard } from './guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT = join(HERE, '..', 'core', 'bin', 'engine.mjs');
const RX = 47694, WEB = 47894;
const tmp = mkdtempSync(join(tmpdir(), 'scenecast-combobox-'));
await selftestGuard({ tmp, receivers: [RX], extensions: [RX] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? `: ${String(detail).slice(0, 1500)}` : '')); if (!ok) fails.push(name); };
const ping = () => fetch(`http://127.0.0.1:${RX}/ping`).then(r => r.json()).catch(() => null);

// The product: a deployment picker as Fluent draws it. A click on the text box opens its listbox; an option fills it.
const PAGE = `<!doctype html><title>Models</title><style>body{font:14px sans-serif;margin:24px}.fui-Combobox{display:inline-block;position:relative}
input{width:260px;padding:6px}[role=listbox]{position:absolute;top:34px;left:0;width:272px;background:#fff;border:1px solid #ccc;box-shadow:0 4px 12px rgba(0,0,0,.15)}
[role=option]{padding:6px 10px}[role=option]:hover{background:#eef}</style>
<h1>Playground</h1><div class="fui-Combobox"><input class="fui-Combobox__input" role="combobox" aria-expanded="false" aria-autocomplete="list" placeholder="Select a deployment" autocomplete="off"></div>
<p id="picked">No deployment</p>
<script>
const box = document.querySelector('input'), wrap = box.parentElement;
const close = () => { const l = document.querySelector('[role=listbox]'); if (l) l.remove(); box.setAttribute('aria-expanded', 'false'); };
const open = () => { if (document.querySelector('[role=listbox]')) return; box.setAttribute('aria-expanded', 'true');
  wrap.insertAdjacentHTML('beforeend', '<div role="listbox" aria-label="Deployments">' + ['gpt-4o', 'gpt-4o-mini', 'o3'].map(n => '<div role="option" aria-selected="false">' + n + '</div>').join('') + '</div>'); };
box.addEventListener('click', () => box.getAttribute('aria-expanded') === 'true' ? close() : open());
document.addEventListener('click', e => { const o = e.target.closest('[role=option]'); if (o) { box.value = o.textContent; document.getElementById('picked').textContent = 'Deployment: ' + o.textContent; close(); } else if (!e.target.closest('.fui-Combobox')) close(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
</script>`;
const web = createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(PAGE); }).listen(WEB, '127.0.0.1');

const dir = join(tmp, 'demo');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'combobox', title: 'combobox', port: 47895, receiverPort: RX, raw: join(tmp, 'raw'), chrome: { browser: 'chrome' },
  record: { settleMs: 1000, everyMs: 250, auto: { hovers: false, groups: false, chips: false, lists: false, drags: false, zoom: false, clicks: true } },
  apps: [{ id: 'foundry', url: `http://127.0.0.1:${WEB}/`, match: `127.0.0.1:${WEB}` }] }, null, 2) + '\n');
const engine = args => new Promise(done => {
  const k = spawn(process.execPath, [KIT, ...args, '--demo', dir], { env: { ...process.env, REPLICA_RX_PORT: String(RX), REPLICA_NO_OPEN: '1' } });
  let out = '', err = '';
  k.stdout.on('data', d => { out += d; }); k.stderr.on('data', d => { err += d; });
  const t = setTimeout(() => k.kill(), 300000);
  k.on('close', () => { clearTimeout(t); try { done(JSON.parse(out.slice(out.indexOf('{')))); } catch (e) { done({ error: `no answer: ${out}\n${err}` }); } });
});
const settled = async () => { await sleep(400); for (let i = 0, ok = 0; i < 400; i++) { const s = await send({ op: 'recordStatus' }, 30, RX); if (s.ok && !s.value.busy) { if (++ok >= 2) return; } else ok = 0; await sleep(250); } throw new Error('the recorder never settled'); };

const rx = spawn(process.execPath, [join(HERE, '..', 'capture', 'receiver.mjs'), join(tmp, 'raw'), String(RX)], { stdio: 'ignore', env: { ...process.env, SCENECAST_RX_OWNER: 'cli' } });
let ctx;
try {
  buildExtension(join(tmp, 'ext'), RX);
  for (let i = 0; i < 50 && !(await ping()); i++) await sleep(100);
  ctx = await chromium.launchPersistentContext(join(tmp, 'profile'), { channel: 'chromium', headless: true, viewport: { width: 1200, height: 800 }, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--silent-debugger-extension-api', '--disable-features=DisableLoadExtensionCommandLineSwitch', `--disable-extensions-except=${join(tmp, 'ext')}`, `--load-extension=${join(tmp, 'ext')}`] });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${WEB}/`);
  for (let i = 0; i < 80; i++) { const p = await ping(); if (p && p.agent && p.agent.id) break; await sleep(250); }
  const r = await engine(['record', 'start']);
  check('record start', r.recording === true, JSON.stringify(r));
  await settled();
  await page.click('input[role=combobox]'); await settled();
  await page.click('[role=option]:text-is("gpt-4o-mini")'); await settled();
  const s = await engine(['record', 'stop']);
  check('record stop', s.states >= 3, JSON.stringify(s));
  const rec = JSON.parse(readFileSync(join(tmp, 'raw', 'recording.json'), 'utf8'));
  const clicks = (rec.sides.clicks || []).flatMap(c => c.results.filter(x => x.restore).map(x => x.name));
  check('the sweep opens the combobox as a trigger, its listbox captured', clicks.includes('Select a deployment'), JSON.stringify(rec.sides.clicks));
  const steps = rec.path.filter(x => x.click);
  const opened = steps.find(x => /combobox|Select a deployment/.test(JSON.stringify(x.click)));
  const picked = steps.find(x => x.click.text === 'gpt-4o-mini');
  check('her click on the combobox is a step: it opened the listbox', !!opened && opened.checkpoint !== 'foundry-start' && !!rec.states[opened.checkpoint] && rec.states['foundry-start'].on.some(t => t.to === opened.checkpoint), JSON.stringify(rec.path));
  check('and the option is picked from that screen', !!picked && rec.states[opened.checkpoint].on.some(t => t.to === picked.checkpoint) && rec.path.indexOf(picked) > rec.path.indexOf(opened), JSON.stringify(rec.path));
  check('no note says the combobox changed nothing', !(rec.notes || []).some(n => /Select a deployment.*changed nothing/.test(n)), JSON.stringify(rec.notes));
} catch (e) {
  check('ran', false, e.stack || e);
} finally {
  if (fails.length) try { console.log(readFileSync(join(tmp, 'raw', 'receiver.log'), 'utf8').split('\n').filter(l => /rec:|error/i.test(l)).slice(-40).join('\n')); } catch (e) {}
  await send({ op: 'recordAbort' }, 30, RX).catch(() => {});
  await ctx?.close().catch(() => {});
  rx.kill(); web.close();
  try { rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}
console.log(fails.length ? `combobox: ${fails.length} failed` : 'combobox: all pass');
process.exit(fails.length ? 1 : 0);
