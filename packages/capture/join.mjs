// Joining checkpoint takes: apps recorded in separate takes (each its own raw folder) made into one recording, so
// one app can be recorded again without the others. The first take's path comes first, then each next take's, from
// a switch to its first app. Its app keys are demo.json's, as for any recording.
//   node packages/capture/join.mjs --out <raw folder> <take raw folder> <take raw folder> […]
// Each take is a checkpoint recording (record.mode "checkpoints") without side captures (record side: their pages
// aren't renamed). An app in more than one take is refused, and so is an output folder that isn't new and empty or
// that holds a take. It's made beside the output folder and put in its place once whole. A state, snap or stream id
// an earlier take has already is renamed t<n>-<id> (or t<n>-<id>-2, … when that's taken too), everywhere it's named;
// blobs and urls.json are merged (a file the first take has for an address wins).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

// A take's ids: each one no earlier take has keeps its name; each other one gets a name nothing has (taken holds
// the earlier takes' ids, and gets this take's).
const mapOf = (ids, taken, k) => {
  const m = {};
  for (const id of ids) if (!taken.has(id)) m[id] = id;
  for (const id of ids) m[id] === id && taken.add(id);
  for (const id of ids) {
    if (m[id] === id) continue;
    let n = `t${k + 1}-${id}`;
    for (let i = 2; taken.has(n); i++) n = `t${k + 1}-${id}-${i}`;
    m[id] = n; taken.add(n);
  }
  return m;
};

// takes: [{ rec, snaps: [snap ids in its snaps/], streams: [stream folders in its streams/] }]. Returns the joined
// recording, each take's snap and stream renames, and notes.
export function joinTakes(takes) {
  const notes = [];
  if (takes.length < 2) throw new Error('join needs two takes or more');
  const seenApps = new Set();
  for (const [k, t] of takes.entries()) {
    if (!t.rec || !t.rec.opts || t.rec.opts.mode !== 'checkpoints') throw new Error(`take ${k + 1} isn't a checkpoint recording (record.mode "checkpoints")`);
    if (Object.values(t.rec.sides || {}).some(v => Array.isArray(v) ? v.length : v && Object.keys(v).length) || t.hovers) throw new Error(`take ${k + 1} has side captures (record side): join takes without them`);
    for (const a of t.rec.apps || []) { if (seenApps.has(a.id)) throw new Error(`the app ${a.id} is in more than one take`); seenApps.add(a.id); }
  }
  const out = { ...takes[0].rec, apps: [], states: {}, streams: {}, beats: [], path: [], notes: [], drags: [], sides: {}, secs: 0, joined: [] };
  const takenStates = new Set(), takenSnaps = new Set(), takenStreams = new Set();
  const maps = [];
  for (const [k, t] of takes.entries()) {
    const r = t.rec;
    const sm = mapOf(Object.keys(r.states || {}), takenStates, k), snapm = mapOf(t.snaps, takenSnaps, k);
    // A stream's key in the recording and its folder (its raw) are one name space: one name each, renamed together.
    const strm = mapOf([...new Set([...t.streams, ...Object.keys(r.streams || {}), ...Object.values(r.streams || {}).map(s => s.raw).filter(Boolean)])], takenStreams, k);
    const st = id => (id in sm ? sm[id] : id), sn = id => (id in snapm ? snapm[id] : id);
    const tr = t0 => {
      const t1 = { ...t0 };
      for (const f of ['to', 'empty']) if (typeof t1[f] === 'string') t1[f] = st(t1[f]);
      if (t1.stream) t1.stream = strm[t1.stream] || t1.stream;
      if (t1.query) t1.query = Object.fromEntries(Object.entries(t1.query).map(([w, s]) => [w, st(s)]));
      return t1;
    };
    for (const [id, s0] of Object.entries(r.states || {})) {
      const s = { ...s0, snap: sn(s0.snap), on: (s0.on || []).map(tr) };
      if (s.esc) s.esc = st(s.esc);
      if (s.typedOf) s.typedOf = { ...s.typedOf, base: st(s.typedOf.base) };
      out.states[st(id)] = s;
    }
    for (const [key, s0] of Object.entries(r.streams || {})) out.streams[strm[key]] = { ...s0, raw: strm[s0.raw] || s0.raw, to: st(s0.to) };
    out.apps.push(...(r.apps || []).map(a => ({ ...a, start: st(a.start), end: st(a.end) })));
    out.path.push(...(r.path || []).map(p => (p.checkpoint ? { ...p, checkpoint: st(p.checkpoint) } : { ...p })));
    out.beats.push(...(r.beats || []).map(b => ({ ...b, label: k ? `${b.label}` : b.label, states: Object.fromEntries(Object.entries(b.states || {}).map(([a, s]) => [a, st(s)])) })));
    out.notes.push(...(r.notes || []).map(n => (k ? `take ${k + 1}: ${n}` : n)));
    out.drags.push(...(r.drags || []));
    out.secs += r.secs || 0;
    out.joined.push({ take: k + 1, apps: (r.apps || []).map(a => a.id), recordedAt: r.recordedAt, renamed: Object.entries(sm).filter(([a, b]) => a !== b).length });
    const vp = JSON.stringify(r.viewport || null);
    if (k && vp !== JSON.stringify(takes[0].rec.viewport || null)) notes.push(`take ${k + 1} was recorded at another window size (${vp}) than take 1`);
    maps.push({ snaps: snapm, streams: strm });
  }
  // A take's first entry is its first app's start: from the take before, a switch to it.
  let at = takes[0].rec.path && takes[0].rec.path.length ? takes[0].rec.path.length : 0;
  for (const t of takes.slice(1)) { const p = out.path[at]; if (p && !p.app) out.path[at] = { app: out.states[p.checkpoint] ? out.states[p.checkpoint].app : undefined, ...p }; at += (t.rec.path || []).length; }
  // Every beat has every app: an app a take didn't record shows its screen as the take before it ended (its start
  // for a beat before it was recorded).
  const order = out.apps.map(a => a.id), endOf = Object.fromEntries(out.apps.map(a => [a.id, a.end])), startOf = Object.fromEntries(out.apps.map(a => [a.id, a.start]));
  let seen = new Set();
  for (const b of out.beats) {
    for (const a of Object.keys(b.states)) seen.add(a);
    b.states = Object.fromEntries(order.map(a => [a, b.states[a] || (seen.has(a) ? endOf[a] : startOf[a])]));
  }
  return { rec: out, maps, notes };
}

const list = (dir, ext) => (existsSync(dir) ? readdirSync(dir).filter(f => !ext || f.endsWith(ext)).map(f => (ext ? f.slice(0, -ext.length) : f)) : []);

// The folders: each take's snaps, shots, streams and blobs copied under their new names, urls.json merged.
const within = (a, b) => { const r = relative(b, a); return r === '' || (!r.startsWith('..') && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r)); };
export function joinFolders(dirs, finalDir) {
  for (const d of dirs) if (within(d, finalDir) || within(finalDir, d)) throw new Error(`the output folder ${finalDir} is or holds a take (${d}): join into a new folder`);
  if (existsSync(finalDir) && readdirSync(finalDir).length) throw new Error(`the output folder ${finalDir} isn't empty: join into a new folder`);
  const takes = dirs.map(d => ({ dir: d, rec: JSON.parse(readFileSync(join(d, 'recording.json'), 'utf8')), snaps: list(join(d, 'snaps'), '.json'), streams: list(join(d, 'streams')).filter(f => !/\./.test(f)), hovers: list(join(d, 'hovers')).length > 0 }));
  const { rec, maps, notes } = joinTakes(takes);
  mkdirSync(dirname(finalDir), { recursive: true });
  const outDir = mkdtempSync(join(dirname(finalDir), `.${basename(finalDir)}.joining-`));
  // Only the folder made here is ever removed (a join that fails part way).
  try {
  for (const d of ['snaps', 'shots', 'streams', 'blobs']) mkdirSync(join(outDir, d), { recursive: true });
  const urls = {};
  for (const [k, t] of takes.entries()) {
    const m = maps[k];
    for (const id of t.snaps) {
      const j = JSON.parse(readFileSync(join(t.dir, 'snaps', `${id}.json`), 'utf8'));
      j.id = m.snaps[id];
      writeFileSync(join(outDir, 'snaps', `${m.snaps[id]}.json`), JSON.stringify(j));
      if (existsSync(join(t.dir, 'shots', `${id}.png`))) cpSync(join(t.dir, 'shots', `${id}.png`), join(outDir, 'shots', `${m.snaps[id]}.png`));
    }
    for (const s of t.streams) cpSync(join(t.dir, 'streams', s), join(outDir, 'streams', m.streams[s]), { recursive: true });
    for (const f of list(join(t.dir, 'blobs'))) if (!existsSync(join(outDir, 'blobs', f))) cpSync(join(t.dir, 'blobs', f), join(outDir, 'blobs', f));
    let u = {}; try { u = JSON.parse(readFileSync(join(t.dir, 'urls.json'), 'utf8')); } catch (e) {}
    // A file a take has wins over another take's failed fetch of the same address (as the receiver does).
    for (const [addr, v] of Object.entries(u)) {
      if (!urls[addr] || (!urls[addr].file && v.file)) urls[addr] = v;
      else if (v.file && urls[addr].file !== v.file) notes.push(`take ${k + 1}: ${addr.slice(0, 80)} is another file than an earlier take's; the earlier one is kept`);
    }
  }
  writeFileSync(join(outDir, 'urls.json'), JSON.stringify(urls, null, 1));
  if (existsSync(join(dirs[0], 'viewport.json'))) cpSync(join(dirs[0], 'viewport.json'), join(outDir, 'viewport.json'));
  rec.notes.push(...notes);
  writeFileSync(join(outDir, 'recording.json'), JSON.stringify(rec, null, 1));
  // The output folder is new or empty (checked above): an empty one is taken out for the rename.
  if (existsSync(finalDir)) rmdirSync(finalDir);
  renameSync(outDir, finalDir);
  } catch (e) { rmSync(outDir, { recursive: true, force: true }); throw e; }
  return { states: Object.keys(rec.states).length, steps: rec.path.length, apps: rec.apps.map(a => a.id), notes };
}

if (process.argv[1] && process.argv[1].endsWith('join.mjs')) {
  const a = process.argv.slice(2), i = a.indexOf('--out');
  const out = i >= 0 ? a[i + 1] : null, dirs = a.filter((x, k) => x !== '--out' && k !== i + 1);
  if (!out || dirs.length < 2) { console.log('usage: node packages/capture/join.mjs --out <raw folder> <take raw folder> <take raw folder> […]'); process.exit(2); }
  try {
    const r = joinFolders(dirs.map(d => resolve(d)), resolve(out));
    console.log(`joined ${dirs.length} takes: ${r.apps.join(', ')}; ${r.states} screens, ${r.steps} steps → ${resolve(out)}`);
    for (const n of r.notes) console.log('note: ' + n);
  } catch (e) { console.log(`join: ${e.message}`); process.exit(1); }
}
