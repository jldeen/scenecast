// Window sizes, display densities and browser zoom for the checks: the replica has to lay out the same on her laptop,
// zoomed, and on whatever display the venue plugs in. A size is one row of every check's report.
//   --sizes 1280x720,1454x674@1.1,d3840x2160*2   --zooms 0.9,1.25,1.5   --matrix stage
// Sizes:
//   WxH         a browser window of W×H CSS pixels at 100% zoom, at the demo's density (demo.json viewport.dpr).
//   WxH@Z       what a page reports at Z browser zoom: innerWidth×innerHeight W×H, devicePixelRatio the density × Z
//               (her Chrome at 110% on 127.0.0.1: 1454×674 at 2.2).
//   dWxH*D      a display of W×H device pixels at scale D, full screen as the presenter window opens on stage
//               (serve --open --fullscreen: an app window, --start-fullscreen): CSS W/D × H/D, density D.
// --zooms Z,…: every plain WxH again at each zoom, the way Chrome zooms: the CSS viewport W/Z × H/Z, the density × Z
// (Chrome's page zoom changes nothing else a page sees). Same as a CDP device metrics override with that viewport and
// deviceScaleFactor, which is what the checks use.
// --matrix stage: her laptop (windowed and zoomed), a projector, 1080p and 4K displays at 1x and 2x, full screen.

export const PRESETS = {
  stage: {
    sizes: ['1280x720', '1454x674@1.1', '1454x613@1.1', '1600x1000', '1920x1080', '2560x1440', 'd1920x1080*1', 'd1920x1080*2', 'd3840x2160*1', 'd3840x2160*2', 'd1512x982*2'],
    zooms: [0.9, 1.25, 1.5],
  },
};

// One size, parsed: { label, width, height, dpr, zoom, screen } (width/height: the CSS viewport).
export function parseSize(spec, baseDpr = 1) {
  const s = String(spec).trim();
  let m = /^d(\d+)x(\d+)\*(\d+(?:\.\d+)?)$/.exec(s);
  if (m) { const d = +m[3], w = Math.round(+m[1] / d), h = Math.round(+m[2] / d); return { label: `display ${m[1]}×${m[2]} @${d}x full screen`, spec: s, width: w, height: h, dpr: d, zoom: 1, screen: { width: w, height: h } }; }
  m = /^(\d+)x(\d+)@(\d+(?:\.\d+)?)$/.exec(s);
  if (m) { const z = +m[3]; return { label: `${m[1]}×${m[2]} at ${Math.round(z * 100)}% zoom`, spec: s, width: +m[1], height: +m[2], dpr: +(baseDpr * z).toFixed(3), zoom: z }; }
  m = /^(\d+)x(\d+)$/.exec(s);
  if (m) return { label: `${m[1]}×${m[2]}`, spec: s, width: +m[1], height: +m[2], dpr: baseDpr, zoom: 1 };
  throw new Error(`size "${s}": use WxH, WxH@zoom or dWxH*scale`);
}
// A window W×H at zoom Z, as Chrome lays it out.
export function zoomed(size, z) {
  return { label: `${size.width}×${size.height} window at ${Math.round(z * 100)}% zoom`, spec: `${Math.round(size.width / z)}x${Math.round(size.height / z)}@${z}`, width: Math.round(size.width / z), height: Math.round(size.height / z), dpr: +(size.dpr * z).toFixed(3), zoom: z };
}

const argOf = (args, k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
// The sizes the arguments ask for, or null for none (the demo's own viewport).
export function matrixOf(args, baseDpr = 1) {
  const preset = argOf(args, '--matrix');
  const p = preset ? PRESETS[preset] : null;
  if (preset && !p) throw new Error(`--matrix ${preset}: presets are ${Object.keys(PRESETS).join(', ')}`);
  const sizes = [...(p ? p.sizes : []), ...String(argOf(args, '--sizes') || '').split(',').filter(Boolean)];
  const zooms = [...(p ? p.zooms : []), ...String(argOf(args, '--zooms') || '').split(',').filter(Boolean).map(Number)];
  if (!sizes.length && !zooms.length) return null;
  const parsed = sizes.map(s => parseSize(s, baseDpr));
  const plain = parsed.filter(s => s.zoom === 1 && !s.screen);
  const out = [...parsed];
  for (const z of zooms.filter(z => z !== 1)) for (const s of plain.length ? plain : [parseSize('1600x1000', baseDpr)]) out.push(zoomed(s, z));
  const seen = new Set();
  return out.filter(s => { const k = `${s.width}x${s.height}*${s.dpr}${s.screen ? 's' : ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
}
// The one size a run is at: --size (as above), else the demo's viewport.
export function sizeOf(args, viewport) {
  const s = argOf(args, '--size');
  return s ? parseSize(s, viewport.dpr || 1) : { label: `${viewport.width}×${viewport.height}`, spec: `${viewport.width}x${viewport.height}`, width: viewport.width, height: viewport.height, dpr: viewport.dpr || 1, zoom: 1 };
}
// Browser context options for a size.
export const contextFor = s => ({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dpr, ...(s.screen ? { screen: s.screen } : {}) });
// A size's spec for --size (round trip through parseSize).
export const specOf = s => s.screen ? `d${Math.round(s.width * s.dpr)}x${Math.round(s.height * s.dpr)}*${s.dpr}` : s.zoom !== 1 ? `${s.width}x${s.height}@${s.zoom}` : `${s.width}x${s.height}`;
// Switches a page to another size in place (no reload), as plugging in a display or zooming does: the CDP device
// metrics override is what Chrome applies for both. The session stays attached (detaching drops the override), and
// Playwright's own setViewportSize isn't used: it puts the context's density back.
const cdps = new WeakMap();
export async function resizePage(page, s) {
  let cdp = cdps.get(page);
  if (!cdp) { cdp = await page.context().newCDPSession(page); cdps.set(page, cdp); }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: s.dpr, mobile: false, screenWidth: (s.screen || s).width, screenHeight: (s.screen || s).height });
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [s.width, s.height], { timeout: 5000 }).catch(() => {});
  // Two frames drawn at the new size: the pages' own resize handlers have run, and what they queued for the next
  // frame (the replica lays out again then), so a check right after doesn't read the layout of the size before.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {});
}

// Runs a check once per size: each run its own process with --size and its own output folder (REPLICA_OUT), side by
// side up to `jobs`. Returns [{ size, code, out, dir }]. Used by the checks when given --sizes, --zooms or --matrix.
export async function runPerSize(script, args, sizes, { outBase, jobs = 2 } = {}) {
  const { spawn } = await import('node:child_process');
  const { join } = await import('node:path');
  const strip = ['--sizes', '--zooms', '--matrix', '--size'];
  const rest = []; for (let i = 0; i < args.length; i++) { if (strip.includes(args[i])) { i++; continue; } rest.push(args[i]); }
  const results = []; let next = 0;
  const one = async () => {
    while (next < sizes.length) {
      const s = sizes[next++];
      const dir = join(outBase, 'sizes', specOf(s).replace(/[^\w.@-]+/g, '_'));
      const r = await new Promise(res => {
        const p = spawn(process.execPath, [script, ...rest, '--size', specOf(s)], { env: { ...process.env, REPLICA_OUT: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
        let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d);
        p.on('close', code => res({ code, out: o }));
      });
      results.push({ size: s, dir, ...r });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, sizes.length)) }, one));
  return sizes.map(s => results.find(r => r.size === s));
}
// The per-size table, in Markdown.
export const sizeTable = (rows, cols) => [`| Size | ${cols.join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`, ...rows.map(r => `| ${r.label} | ${r.cells.join(' | ')} |`)].join('\n');

// A check's main, given --sizes, --zooms or --matrix: runs the check once per size (runPerSize), prints the table
// (each size's result and its last line), writes <out>/matrix.json and exits, 1 if any size failed. Returns (does
// nothing) without those arguments.
export async function perSizeMain(script, args, demo, name, { jobs } = {}) {
  const sizes = matrixOf(args, demo.cfg.viewport.dpr || 1);
  if (!sizes) return;
  const { join } = await import('node:path');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const outBase = join(demo.out, name);
  mkdirSync(outBase, { recursive: true });
  console.log(`${name}: ${sizes.length} sizes`);
  const res = await runPerSize(script, args, sizes, { outBase, jobs: jobs || +(argOf(args, '--size-jobs') || 2) });
  const last = o => (o || '').trim().split('\n').filter(Boolean).slice(-1)[0] || '';
  const rows = res.map(r => ({ label: `${r.size.label} (${r.size.width}×${r.size.height} @${r.size.dpr})`, cells: [r.code === 0 ? 'pass' : 'fail', last(r.out).replace(/\|/g, '/').slice(0, 160)] }));
  // The check's own report, for whoever reads it (the checklist, the walk's readiness): all sizes in one, failing if
  // any size fails. Counts add up, lists join (each entry says its size), and the summary has one line per size.
  const { readFileSync } = await import('node:fs');
  const merged = { pass: res.every(r => r.code === 0), sizes: [] };
  for (const r of res) {
    let rep = null; try { rep = JSON.parse(readFileSync(join(r.dir, name, 'report.json'), 'utf8')); } catch (e) { /* none */ }
    merged.sizes.push({ size: specOf(r.size), label: r.size.label, pass: r.code === 0, summary: rep && rep.summary || last(r.out) });
    for (const [k, v] of Object.entries(rep || {})) {
      if (k === 'pass' || k === 'summary') continue;
      if (typeof v === 'number') merged[k] = (merged[k] || 0) + v;
      else if (Array.isArray(v)) (merged[k] || (merged[k] = [])).push(...v.map(x => x && typeof x === 'object' ? { ...x, size: r.size.label, ...(typeof x.line === 'string' ? { line: `[${r.size.label}] ${x.line}` } : {}) } : `[${r.size.label}] ${x}`));
      else if (v && typeof v === 'object' && !(k in merged)) merged[k] = {};
      if (v && typeof v === 'object' && !Array.isArray(v)) for (const [kk, vv] of Object.entries(v)) merged[k][`${r.size.label}: ${kk}`] = vv;
    }
  }
  merged.summary = merged.sizes.map(x => `${x.label}: ${x.pass ? 'pass' : 'FAIL'}: ${x.summary}`).join('\n');
  writeFileSync(join(outBase, 'report.json'), JSON.stringify(merged, null, 1));
  writeFileSync(join(outBase, 'matrix.json'), JSON.stringify(res.map(r => ({ size: r.size, spec: specOf(r.size), pass: r.code === 0, dir: r.dir, out: r.out.slice(-4000) })), null, 1));
  console.log(sizeTable(rows, ['Result', 'Summary']));
  for (const r of res.filter(r => r.code !== 0)) console.log(`\n${r.size.label}:\n` + r.out.trim().split('\n').slice(-15).join('\n'));
  process.exit(res.some(r => r.code !== 0) ? 1 : 0);
}
