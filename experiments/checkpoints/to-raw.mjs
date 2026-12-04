// Architecture B (experiment) → checkpoint recording: an experiment replica (record.mjs's cp/, c/, a/, flow.json) as
// the raw folder and recording.json a checkpoint recording writes, so the usual build, player and walk run on real
// pages recorded before checkpoint recording existed. The capture-time marks the experiment didn't write are made as
// the serializer makes them, on each page laid out at the size it was captured at: data-sd-fit (a world or chart
// fitted to its container) and data-sd-anchor (an overlay by the control she used last, by the serializer's rule).
//   node experiments/checkpoints/to-raw.mjs <experiment replica dir> <track demo dir> <out demo dir> [--port 47870] [--replica-port 47871]
import { openCaptureBrowser } from '@stuntdouble/capture/browser.mjs';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { serve } from './serve.mjs';

const [expArg, trackArg, outArg] = process.argv.slice(2);
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const EXP = resolve(expArg), TRACK = resolve(trackArg), OUT = resolve(outArg), PORT = +arg('port', 47870);
// OUT is emptied first: never a folder that is, holds or sits in an input, and never one with files this tool didn't
// write (its demo.json says it did: a ck- demo whose raw folder is its own).
{
  const within = (a, b) => { const r = relative(b, a); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  for (const d of [EXP, TRACK]) if (within(OUT, d) || within(d, OUT)) { console.error(`${OUT} is, holds or is in ${d}: another folder`); process.exit(1); }
  const mine = () => { try { const d = JSON.parse(readFileSync(join(OUT, 'demo.json'), 'utf8')); return /^ck-/.test(d.name || '') && d.raw === join(OUT, 'raw'); } catch (e) { return false; } };
  if (existsSync(OUT) && readdirSync(OUT).length && !mine()) { console.error(`${OUT} has files this tool didn't write: an empty or new folder`); process.exit(1); }
}
const flow = JSON.parse(readFileSync(join(EXP, 'flow.json'), 'utf8'));
const track = JSON.parse(readFileSync(join(TRACK, 'demo.json'), 'utf8'));
const appCfg = track.apps.find(a => a.id === flow.app);
rmSync(OUT, { recursive: true, force: true });
const RAW = join(OUT, 'raw');
for (const d of ['snaps', 'shots', 'blobs', 'streams']) mkdirSync(join(RAW, d), { recursive: true });

// 1 · The marks, measured on each page at its capture size.
const server = await serve(EXP, PORT);
const cb = await openCaptureBrowser({ viewport: flow.viewport, light: true });
const page = await cb.open('about:blank');
const marks = {};
const lastAct = {};
for (let k = 1; k < flow.path.length; k++) { const e = flow.edges.find(x => x.from === flow.path[k - 1].state && x.to === flow.path[k].state && !x.noop); if (e && e.type === 'click') lastAct[flow.path[k].state] = e.act; }
for (const [id, st] of Object.entries(flow.states)) {
  await page.goto(`http://127.0.0.1:${PORT}/${st.file}`);
  await page.waitForTimeout(400);
  marks[id] = await page.evaluate(actSdn => {
    const out = {};
    const px = v => { const m = /^(-?[\d.]+)px$/.exec(v || ''); return m ? +m[1] : null; };
    for (const el of document.querySelectorAll('[data-sdn]')) {
      const tag = el.localName; let a = '';
      if (tag === 'svg' || tag === 'canvas') {
        const w = tag === 'svg' ? px(el.getAttribute('width') + 'px') : el.width / (devicePixelRatio || 1), p = el.parentElement;
        if (w && w >= 120 && p && !el.closest('button,a') && Math.abs(p.clientWidth - el.getBoundingClientRect().width) <= 2) a = ` data-sd-fit="${p.clientWidth} ${p.clientHeight} box"`;
      } else if (/scale|matrix/.test(el.style.transform || '') && px(el.style.width) !== null && px(el.style.height) !== null) {
        for (let c = el.parentElement, up = 1; c && up <= 3; c = c.parentElement, up++) { const o = getComputedStyle(c); if (/hidden|clip|auto|scroll/.test(o.overflowX + o.overflowY)) { if (c.clientWidth > 40 && c.clientHeight > 40) a = ` data-sd-fit="${c.clientWidth} ${c.clientHeight} world ${up}"`; break; } }
      }
      if (a) out[el.getAttribute('data-sdn')] = a;
    }
    // serialize.js's anchorOf, with the control she used last.
    const act = actSdn != null && document.querySelector(`[data-sdn="${actSdn}"]`);
    const POPUP = '[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=tree],[role=grid][aria-label]';
    if (act) {
      const t = act.getBoundingClientRect(), n = x => Math.round(x * 10) / 10;
      for (const el of document.querySelectorAll('[data-sdn]')) {
        if (el === act || el.contains(act) || act.contains(el)) continue;
        const s = el.style;
        if (!(s.top || s.left || s.right || s.bottom || s.transform || s.inset || s.translate)) continue;
        const pos = getComputedStyle(el).position;
        if (pos !== 'fixed' && pos !== 'absolute') continue;
        if (!(el.matches(POPUP) || el.querySelector(POPUP))) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        if (r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top) continue;
        if (Math.max(r.top - t.bottom, t.top - r.bottom, r.left - t.right, t.left - r.right) > 32) continue;
        const k = el.getAttribute('data-sdn');
        out[k] = (out[k] || '') + ` data-sd-anchor="${[actSdn, n(r.left - t.left), n(r.top - t.top), n(r.right - t.right), n(t.width), n(t.height)].join(' ')}"`;
      }
    }
    return out;
  }, lastAct[id] ?? null);
}
await cb.close(); server.close();

// 2 · Each page as the serializer writes it: resources as d1res:// tokens, stylesheets inline, frames by key.
const MIME = { css: 'text/css', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
const urlIndex = {};
const fake = f => `https://checkpoint.invalid/a/${f}`;
function toRaw(html, id, main = true) {
  const urls = [], index = new Map(), inline = {};
  const tok = f => { const u = fake(f); if (!index.has(u)) { index.set(u, urls.length); urls.push(u); if (!urlIndex[u]) { copyFileSync(join(EXP, 'a', f), join(RAW, 'blobs', f)); urlIndex[u] = { file: f, type: MIME[extname(f).slice(1)] || 'application/octet-stream', via: 'convert', bytes: readFileSync(join(EXP, 'a', f)).length }; } } return 'd1res://' + index.get(u); };
  html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '');
  html = html.replace(/<link rel="stylesheet" href="\.\.\/c\/([0-9a-f]+\.css)"( media="[^"]*")? data-sd-style="">/g, (m, f, media) => `<style data-d1-href=""${media || ''}>${readFileSync(join(EXP, 'c', f), 'utf8')}</style>`);
  html = html.replace(/data-d1-canvas="\.\.\/a\/([^"]+)"/g, (m, f) => { const k = 'canvas' + Object.keys(inline).length; inline[k] = `data:${MIME[extname(f).slice(1)] || 'image/png'};base64,` + readFileSync(join(EXP, 'a', f)).toString('base64'); return `data-d1-canvas="${k}"`; });
  html = html.replace(/\.\.\/a\/([0-9a-f]+\.\w+)/g, (m, f) => tok(f));
  html = html.replace(/src="[\w-]+\.(f\d+)\.html"/g, (m, k) => `src="d1frame://${k}"`);
  // Ids are per document: the marks were measured on the main one.
  const mk = main ? marks[id] || {} : {};
  html = html.replace(/ data-sdn="(\d+)"/g, (m, n) => m + (mk[n] || ''));
  return { html, urls, inline };
}
const rec = { kit: 1, recordedAt: new Date().toISOString(), secs: 0, opts: { mode: 'checkpoints', ids: true, auto: false, converted: EXP }, apps: [], viewport: flow.viewport, states: {}, streams: {}, beats: [], path: [], notes: [`converted from the experiment replica ${EXP}`], drags: [], sides: {} };
for (const [id, st] of Object.entries(flow.states)) {
  const main = toRaw(readFileSync(join(EXP, st.file), 'utf8'), id);
  const docs = [{ key: 'main', parent: null, frameUrl: st.url, ...main, pending: [], meta: { url: st.url, title: st.title, viewport: st.viewport, scroll: st.scroll, customElements: [], colorScheme: 'light', theme: 'light', fonts: st.fonts || [], fontFaces: [], fontFiles: [] } }];
  for (const f of readdirSync(join(EXP, 'cp')).filter(f => f.startsWith(id + '.f') && f.endsWith('.html'))) {
    const key = f.slice(id.length + 1, -5);
    docs.push({ key, parent: 'main', frameUrl: '', ...toRaw(readFileSync(join(EXP, 'cp', f), 'utf8'), id, false), pending: [], meta: { url: '', title: '', viewport: st.viewport, scroll: { top: 0, left: 0 }, customElements: [], colorScheme: 'light', theme: 'light', fonts: [], fontFaces: [], fontFiles: [] } });
  }
  writeFileSync(join(RAW, 'snaps', id + '.json'), JSON.stringify({ id, docs, stats: { request: 0, page: 0, cdp: 0, failed: [] }, opts: { clean: true, ids: true }, ms: 0 }));
  if (existsSync(join(EXP, 'ref', id + '.png'))) copyFileSync(join(EXP, 'ref', id + '.png'), join(RAW, 'shots', id + '.png'));
  rec.states[id] = { app: flow.app, snap: id, title: st.title, on: [] };
}
writeFileSync(join(RAW, 'urls.json'), JSON.stringify(urlIndex, null, 1));

// 3 · The recording: the path she took, each step by the node she hit.
const m = e => ({ sel: e.role ? `[role=${e.role}]` : e.tag || '*', sdn: e.act });
const first = flow.path[0].state;
rec.path.push({ app: flow.app, checkpoint: first });
for (let k = 1; k < flow.path.length; k++) {
  const from = flow.path[k - 1].state, to = flow.path[k].state;
  const e = flow.edges.find(x => x.from === from && x.to === to && !x.noop);
  if (!e) { rec.notes.push(`no step from ${from} to ${to}`); continue; }
  if (e.type === 'keydown' && e.key === 'Escape') { rec.states[from].esc = to; rec.path.push({ key: 'Escape', checkpoint: to }); continue; }
  if (e.type === 'keydown' && e.key === 'Enter') { rec.states[from].on.push({ enter: m(e), to }); rec.path.push({ enter: m(e), checkpoint: to }); continue; }
  if (e.type !== 'click') { rec.notes.push(`${e.type} ${e.key || ''} from ${from} left out`); continue; }
  if (!rec.states[from].on.some(t => t.click && t.click.sdn === e.act)) rec.states[from].on.push({ click: m(e), to });
  rec.path.push({ click: m(e), checkpoint: to });
}
const last = flow.path[flow.path.length - 1].state;
rec.apps.push({ id: flow.app, match: appCfg.match, start: first, end: last, viewport: { ...flow.viewport, zoom: 1, browser: 'chrome' } });
rec.beats.push({ label: 'start', active: flow.app, states: { [flow.app]: first } });
writeFileSync(join(RAW, 'recording.json'), JSON.stringify(rec, null, 1));

// 4 · The demo: the track's, on scratch ports, its raw folder this one.
const port = +arg('replica-port', 47871);
const demo = { ...track, name: 'ck-' + (track.name || 'demo'), port, receiverPort: port + 1, raw: RAW, viewport: flow.viewport, apps: [appCfg], recorder: 'checkpoints' };
delete demo.build; delete demo.packs;
writeFileSync(join(OUT, 'demo.json'), JSON.stringify(demo, null, 2));
console.log(`${Object.keys(rec.states).length} screens, ${rec.path.length} steps, ${Object.keys(urlIndex).length} files → ${OUT}`);
for (const n of rec.notes) console.log('note: ' + n);
