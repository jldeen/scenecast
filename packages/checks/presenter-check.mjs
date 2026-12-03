// The presenter leftover scan: every built page, stream frame and hover or click part, run through the same swap the
// replica uses (@stuntdouble/player/app/presenter-swap.js) with a test presenter (presenter.json `now`, else "Avery
// Quinn"). It fails on any recorded name, email, initials as an avatar or photo file that survives, listing the file
// and where; kept names (presenter.json `keep`) are left out. A bare name a kept one shares is ambiguous: listed, not
// failed. Names inside pictures and videos can't be swapped: those are warnings.
//   node checks/presenter-check.mjs --demo <dir> [--name "Avery Quinn"]   → .out/presenter-check.json, exit 1 on a fail
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { presenterSwap, presenterForms, ambiguousForms, formSource, parts } from '@stuntdouble/player/app/presenter-swap.js';
import { readPresenter } from '@stuntdouble/core/lib/presenter.mjs';

const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TEST_NAMES = ['Avery Quinn', 'Robin Vale', 'Morgan Ellery'];

// Who the scan swaps in: who presents now, else a test name that shares no word with the recorded presenter or a kept
// name (so a swapped name can't look like a leftover).
export function testPresenter(pj) {
  const taken = new Set([pj.recorded?.name, ...(pj.keep || [])].flatMap(n => String(n || '').split(/\s+/)).filter(Boolean));
  const now = pj.now?.name && parts(pj.now.name).full !== parts(pj.recorded?.name).full ? pj.now : null;
  if (now && !now.name.split(/\s+/).some(w => taken.has(w))) return now;
  return { name: TEST_NAMES.find(n => !n.split(' ').some(w => taken.has(w))) };
}

// Every built file the replica loads: pages, stream frames, hover and click parts (data/, without the assets).
export function builtFiles(demoDir) {
  const data = join(demoDir, 'data'), out = [];
  if (!existsSync(data)) return out;
  for (const f of readdirSync(data, { recursive: true })) {
    const rel = String(f).split(sep).join('/');
    if (rel.startsWith('assets/') || rel.startsWith('.') || !/\.(html|json)$/.test(rel)) continue;
    out.push({ file: 'data/' + rel, text: readFileSync(join(data, f), 'utf8'), json: rel.endsWith('.json') });
  }
  return out;
}

const around = (t, i, n) => t.slice(Math.max(0, i - 40), i + n + 40).replace(/\s+/g, ' ').trim();

// The scan itself, on files ({ file, text, json }). `swap` is the replica's unless given (a test breaks it on purpose).
export function presenterLeftovers({ files, presenter: pj, name, swap }) {
  const recorded = pj && pj.recorded;
  if (!recorded || !recorded.name) return { skip: 'no recorded presenter (presenter.json)', fails: [], ambiguous: [], warnings: [] };
  const keep = [...(pj.keep || []), ...(recorded.keep || [])];
  const now = name ? { name } : testPresenter(pj);
  const run = swap || presenterSwap({ recorded, now, keep }) || (t => t);
  const forms = presenterForms(recorded, now, keep);
  const amb = ambiguousForms(recorded, keep);
  const re = f => new RegExp(formSource(f), f.kind === 'email' ? 'giu' : 'gu');
  const look = [...forms.map(f => ({ ...f, re: re(f) })), ...(recorded.photos || []).filter(Boolean).map(p => ({ from: p.split('/').pop(), kind: 'photo', re: new RegExp(`(${escRe(p.split('/').pop())})`, 'g') }))];
  const ambRe = amb.map(f => ({ ...f, re: re(f) }));
  // Kept names blanked out first (same length, so places stay right): they're meant to stay.
  const keepRe = keep.length ? new RegExp([...new Set(keep.map(k => parts(k).full))].sort((a, b) => b.length - a.length).map(k => `(?<![\\p{L}\\p{N}_])${escRe(k).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}_])`).join('|'), 'giu') : null;
  const labeled = new RegExp(`(?:alt|aria-label|title)=\\\\?["'][^"']*?(?<![\\p{L}])(?:${[recorded.name, parts(recorded.name).first].filter(Boolean).map(escRe).join('|')})(?![\\p{L}])`, 'u');
  const photoNames = new Set((recorded.photos || []).map(p => p.split('/').pop()));
  const fails = [], ambiguous = [], warnings = [];
  for (const { file, text, json } of files) {
    const t = run(text.replace(/\r\n/g, '\n'), { json });
    const masked = keepRe ? t.replace(keepRe, m => '\u0000'.repeat(m.length)) : t;
    for (const f of look) for (const m of masked.matchAll(f.re)) {
      const i = m.index + m[0].indexOf(m[1] ?? m[0]);
      fails.push({ file, form: f.from, kind: f.kind, context: around(t, i, f.from.length) });
    }
    for (const f of ambRe) for (const m of masked.matchAll(f.re)) ambiguous.push({ file, form: f.from, why: f.why, context: around(t, m.index, f.from.length) });
    // Pictures labeled as the presenter that aren't their photo, and videos: what they show can't be swapped.
    for (const m of text.matchAll(/<(img|video|canvas)\b[^>]*>/gi)) {
      const src = (/\ssrc=\\?["']([^"'\\]+)/.exec(m[0]) || [])[1] || '';
      if (m[1].toLowerCase() === 'video' || (labeled.test(m[0]) && !photoNames.has(src.split('/').pop().split('?')[0])))
        warnings.push({ file, what: m[1].toLowerCase() === 'video' ? 'a video: names in it can\'t be swapped' : 'a picture labeled with the presenter\'s name: its pixels can\'t be swapped', context: m[0].slice(0, 160) });
    }
  }
  return { now: now.name, recorded: recorded.name, keep, fails, ambiguous, warnings };
}

// For the checklist: the scan on a demo folder, as one item.
export function presenterCheck(demoDir, { name } = {}) {
  const pj = readPresenter(demoDir);
  const r = presenterLeftovers({ files: builtFiles(demoDir), presenter: pj, name });
  if (r.skip) return { status: 'skip', detail: r.skip, report: r };
  // Fallback scenes (screenshots, video frames) show the presenter as pictures.
  try {
    const m = JSON.parse(readFileSync(join(demoDir, 'manifest.json'), 'utf8'));
    for (const s of m.graph?.scenes || []) if (!s.live) r.warnings.push({ file: 'manifest.json', what: 'a fallback scene: names in its picture can\'t be swapped', context: String(s.id) });
  } catch (e) { /* no manifest yet */ }
  const line = x => `${x.file}: ${x.form ? `"${x.form}"` : x.what}${x.why ? ` (shares a kept name's ${x.why}: left as recorded)` : ''}: …${x.context}…`;
  const detail = r.fails.length ? `${r.fails.length} left after swapping ${r.recorded} for ${r.now}:\n` + r.fails.slice(0, 40).map(line).join('\n')
    : `${r.recorded} → ${r.now}: nothing left${r.keep.length ? ` (kept: ${r.keep.join(', ')})` : ''}`;
  const more = [...r.ambiguous.slice(0, 20).map(line), ...r.warnings.slice(0, 20).map(line)];
  return { status: r.fails.length ? 'fail' : more.length ? 'warn' : 'pass', detail: detail + (more.length ? '\n' + more.join('\n') : ''), report: r };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2), opt = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; };
  const dir = opt('--demo') || process.cwd();
  const r = presenterCheck(dir, { name: opt('--name') });
  mkdirSync(join(dir, '.out'), { recursive: true });
  writeFileSync(join(dir, '.out', 'presenter-check.json'), JSON.stringify({ status: r.status, ...r.report }, null, 1));
  console.log(`${r.status.toUpperCase()} presenter: ${r.detail}`);
  process.exit(r.status === 'fail' ? 1 : 0);
}
