// Diff reference: a replica (or its raw recording) next to its reference, before the build and the checks, so a gap
// (another PR number, a missing table header, a model missing from a picker, a missing tab) shows up on day one.
//   node packages/checks/diff-reference.mjs --demo <dir> [--video ref.mp4] [--script talk-track.md]
// The reference's scenes: a frame at each scene change of the video (ffmpeg), its words read by macOS Vision
// (ocr.swift), and/or the script's beats. Each is matched to the replica screen it shares the most rare words with.
// Writes <out>/diff-reference.md and .json, and the frames under <out>/diff-reference/ (.out is never committed).
// Exits 1 when a scene has no match or a matched screen lacks the reference's text.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDemo, arg } from '@stuntdouble/core/lib/demo.mjs';
import { has, at } from '@stuntdouble/core/lib/at.mjs';

// Scenecast's reader and text rules (@scenecast/script): the engine on its own doesn't have them.
const script = has('script') ? {
  ...(await import(pathToFileURL(at('script', 'html.mjs')).href)),
  ...(await import(pathToFileURL(at('script', 'match.mjs')).href)),
  ...(await import(pathToFileURL(at('script', 'talk.mjs')).href)),
} : null;
const need = () => { if (!script) throw new Error('diff-reference needs @scenecast/script, which isn\'t installed'); return script; };

// ---- what's worth checking ----------------------------------------------------------------------------------------
// From a reference's text: every number or code (#39, INV-2026-08034, gpt-4.1), each short line that starts with a
// capital (a heading, a tab, a table header, a name), and the names and numbers a sentence states. sentences: every
// line is a sentence (a script's Say and Do lines: "Click Pull requests" is a cue, not a tab).
export function notable(text, { sentences = false } = {}) {
  const { facts } = need();
  const out = [];
  for (const line of String(text || '').split('\n').map(l => l.trim()).filter(Boolean)) {
    const tokens = line.split(/\s+/);
    for (const t of tokens) if (/\d/.test(t)) out.push(t.replace(/^[(\[{"'“]+|[)\]}"'”,.:;!?]+$/g, ''));
    const rest = tokens.filter(t => !/\d/.test(t));
    if (tokens.length <= 4 && !sentences) { if (rest.length && /^[A-Z]/.test(rest[0])) out.push(rest.join(' ')); }
    else for (const f of facts(line)) if (!/\d/.test(f.text)) out.push(f.text);
  }
  return [...new Set(out.filter(t => need().words(t).length))];
}

// What of a notable text a screen doesn't show: the whole of it when it's one word or a number, else the words of it
// that are missing ("Status Owner Due Priority" on a table without Priority: "Priority").
function missingOf(t, seen) {
  const { words } = need();
  const parts = t.split(/\s+/).filter(p => words(p).length);
  const gone = parts.filter(p => !words(p).every(w => seen.has(w)));
  return gone.length ? gone.join(' ') : null;
}

// ---- matching -----------------------------------------------------------------------------------------------------
// refs, screens: [{ id, text }] (a screen with kind 'step' is a live app's step: matched by its words only).
// → { scenes: [{ ref, screen, score, missing }], unmatched: [ref id], unshown: [screen id] }
export function compareReference(refs, screens, { min = 0.3 } = {}) {
  const { words } = need();
  const sets = screens.map(s => new Set(words(s.text)));
  const df = new Map();
  for (const s of sets) for (const w of s) df.set(w, (df.get(w) || 0) + 1);
  const idf = w => Math.log(1 + screens.length / (1 + (df.get(w) || 0)));
  const scenes = [], shown = new Set();
  for (const ref of refs) {
    const rw = [...new Set(words(ref.text))];
    const total = rw.reduce((a, w) => a + idf(w), 0) || 1;
    let best = -1, score = 0;
    const rs = new Set(rw);
    sets.forEach((s, i) => {
      // A step is shown when a scene has all its words; a screen when it's matched well enough to a scene.
      if (screens[i].kind === 'step') { if (s.size && [...s].every(w => rs.has(w))) shown.add(i); return; }
      const k = rw.reduce((a, w) => a + (s.has(w) ? idf(w) : 0), 0) / total;
      if (k >= min) shown.add(i);
      if (k > score) { best = i; score = k; }
    });
    const ok = best >= 0 && score >= min;
    scenes.push({
      ref: ref.id, ...(ref.at !== undefined ? { at: ref.at } : {}), ...(ref.frame ? { frame: ref.frame } : {}),
      screen: ok ? screens[best].id : null, score: +score.toFixed(2),
      missing: ok ? (ref.notable || notable(ref.text)).map(t => missingOf(t, sets[best])).filter(Boolean) : [],
    });
  }
  return { scenes, unmatched: scenes.filter(s => !s.screen).map(s => s.ref), unshown: screens.filter((s, i) => !shown.has(i)).map(s => s.id) };
}

// ---- the replica's side -------------------------------------------------------------------------------------------
// Its screens on the recorded path, in order: built captures (data/snaps: the page and its frames) when there are,
// else the raw recording's. Then each live app's steps file (demo.json liveApps.<app>.steps), a step a screen.
export function replicaScreens(dir) {
  const { readScreen } = need();
  const demo = loadDemo(dir);
  // A take recorded since the last build is the one to compare (as the build's flow step takes it).
  const rawRec = join(demo.raw, 'recording.json');
  const newerTake = existsSync(rawRec) && existsSync(demo.flowPath) && statSync(rawRec).mtimeMs > statSync(demo.flowPath).mtimeMs;
  const built = !newerTake && existsSync(demo.flowPath) && existsSync(join(demo.data, 'snaps'));
  const flowFile = built ? demo.flowPath : rawRec;
  if (!existsSync(flowFile)) throw new Error(`${demo.dir} has no recording yet (no flow.json, nor ${relative(demo.dir, flowFile)})`);
  const flow = JSON.parse(readFileSync(flowFile, 'utf8'));
  const ids = [...new Set((flow.path || []).map(p => p.checkpoint).filter(id => flow.states[id]))];
  const order = ids.length ? ids : Object.keys(flow.states);
  const snaps = built ? join(demo.data, 'snaps') : join(demo.raw, 'snaps');
  const files = built ? readdirSync(snaps) : [];
  const docsOf = snap => {
    if (!built) { const f = join(snaps, `${snap}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).docs : []; }
    const main = join(snaps, `${snap}.html`);
    const frames = files.filter(f => f.startsWith(`${snap}.f`) && /\.f\d+\.html$/.test(f)).sort((a, b) => parseInt(a.slice(snap.length + 2)) - parseInt(b.slice(snap.length + 2)));
    return [...(existsSync(main) ? [{ key: 'main', html: readFileSync(main, 'utf8') }] : []), ...frames.map(f => ({ key: f.slice(snap.length + 1, -5), html: readFileSync(join(snaps, f), 'utf8') }))];
  };
  const out = order.map(id => {
    const st = flow.states[id], r = readScreen(docsOf(st.snap || id));
    return { id, app: st.app, text: [st.title, ...r.headings, r.text, ...r.controls.map(c => c.name)].filter(Boolean).join('\n') };
  });
  for (const [app, live] of Object.entries(demo.cfg.liveApps || {})) {
    if (!live.steps || !existsSync(join(demo.dir, live.steps))) continue;
    const steps = JSON.parse(readFileSync(join(demo.dir, live.steps), 'utf8')).steps || [];
    steps.forEach((s, i) => {
      const act = s.click ?? s.type ?? s.hover;
      const text = typeof act === 'string' ? act : act ? act.name || act.text || '' : '';
      if (text) out.push({ id: `${app} step ${i + 1}`, app, kind: 'step', text });
    });
  }
  return out;
}

// ---- the reference's side -----------------------------------------------------------------------------------------
// A script's beats: their title, what's on screen, what to do and what's said.
export function scriptScenes(file) {
  const { readTalkTrack } = need();
  const t = readTalkTrack(file);
  const doText = d => typeof d === 'string' ? d : d.text;
  return t.beats.map(b => {
    const shown = [b.title, b.screen, ...b.lines.map(l => l.screen)].filter(Boolean).join('\n');
    const said = [...(b.do || []).map(doText), ...b.lines.flatMap(l => [l.say, ...(l.do || []).map(doText)])].filter(Boolean).join('\n');
    return { id: `beat ${b.label || b.n}${b.title ? ` · ${b.title}` : ''}`, text: `${shown}\n${said}`, notable: [...new Set([...notable(shown), ...notable(said, { sentences: true })])] };
  });
}

// Why a video can't be read here, or null.
export function videoBlocker() {
  if (process.platform !== 'darwin') return 'video compare needs macOS (it reads frames with macOS Vision); use --script';
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) return 'video compare needs ffmpeg on PATH (brew install ffmpeg); use --script';
  if (spawnSync('swift', ['--version'], { stdio: 'ignore' }).status !== 0) return 'video compare needs swift (xcode-select --install); use --script';
  return null;
}

// A frame at each scene change (and the first), with its time and its words.
export function videoScenes(file, dir, { change = 0.3 } = {}) {
  const why = videoBlocker();
  if (why) throw new Error(why);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ff = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-vf', `select='eq(n,0)+gt(scene,${change})',showinfo,scale='min(1600,iw)':-2`, '-vsync', 'vfr', join(dir, '%03d.png')], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (ff.status !== 0) throw new Error(`ffmpeg couldn't read ${file}: ${(ff.stderr || '').trim().split('\n').pop()}`);
  const times = [...ff.stderr.matchAll(/pts_time:\s*([\d.]+)/g)].map(m => +m[1]);
  const frames = readdirSync(dir).filter(f => /^\d+\.png$/.test(f)).sort().map(f => join(dir, f));
  if (!frames.length) return [];
  const ocr = spawnSync('swift', [at('checks', 'ocr.swift'), ...frames], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (ocr.status !== 0) throw new Error(`macOS Vision couldn't read the frames: ${(ocr.stderr || '').trim().split('\n').pop()}`);
  const lines = JSON.parse(ocr.stdout);
  return frames.map((frame, i) => ({ id: `${basename(file)} @ ${clock(times[i] ?? 0)}`, at: +(times[i] ?? 0).toFixed(2), frame, text: (lines[i] || []).join('\n') }));
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ---- the report ---------------------------------------------------------------------------------------------------
export function reportMarkdown(parts) {
  const md = ['# Replica vs reference', ''];
  for (const p of parts) {
    md.push(`## ${p.source}`, '');
    if (p.error) { md.push(p.error, ''); continue; }
    const gaps = p.scenes.filter(s => s.missing.length);
    md.push(`${p.scenes.length} reference scenes: ${p.unmatched.length} with no matching screen, ${gaps.length} matched with text missing; ${p.unshown.length} replica screens or steps it doesn't show.`, '');
    if (p.unmatched.length) md.push('### No matching screen', '', ...p.scenes.filter(s => !s.screen).map(s => `- ${s.ref}${s.frame ? ` (${s.frame})` : ''}`), '');
    if (gaps.length) md.push('### Text the replica doesn\'t show', '', ...gaps.map(s => `- ${s.ref} → \`${s.screen}\`: ${s.missing.map(m => `"${m}"`).join(', ')}`), '');
    if (p.unshown.length) md.push('### In the replica, not in the reference', '', ...p.unshown.map(id => `- \`${id}\``), '');
  }
  return md.join('\n');
}

async function main(argv) {
  const video = arg(argv, '--video', null), scriptFile = arg(argv, '--script', null);
  if (!video && !scriptFile) { console.error('usage: diff-reference.mjs --demo <dir> [--video ref.mp4] [--script talk-track.md]'); return 2; }
  const demo = loadDemo(argv);
  const screens = replicaScreens(demo.dir);
  const out = join(demo.out, 'diff-reference');
  mkdirSync(out, { recursive: true });
  const parts = [];
  if (video) {
    const why = videoBlocker();
    if (why) { console.error(why); parts.push({ source: `Video ${basename(video)}`, error: why }); }
    else parts.push({ source: `Video ${basename(video)}`, ...compareReference(videoScenes(video, join(out, 'frames')).map(s => ({ ...s, frame: relative(demo.out, s.frame) })), screens) });
  }
  if (scriptFile) parts.push({ source: `Script ${basename(scriptFile)}`, ...compareReference(scriptScenes(scriptFile), screens) });
  writeFileSync(join(demo.out, 'diff-reference.json'), JSON.stringify({ demo: demo.name, screens: screens.length, parts }, null, 1));
  const md = reportMarkdown(parts);
  writeFileSync(join(demo.out, 'diff-reference.md'), md);
  console.log(`${md}\n→ ${join(demo.out, 'diff-reference.md')}`);
  return parts.some(p => p.error || p.unmatched.length || p.scenes.some(s => s.missing.length)) ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main(process.argv.slice(2)).catch(e => { console.error(e.message); return 2; });
