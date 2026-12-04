// Architecture B (experiment): story edits on a checkpoint replica. Every screen is a plain HTML file, so an edit is a
// text rule over those files: the same rules (and the same code) as today's build, applied once, in seconds.
//   node experiments/checkpoints/edit.mjs <replica dir> <flow.json or edits.json with "edits"> <out dir>
import { compileEdits, applyEdits } from '@stuntdouble/core/lib/edits.mjs';
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [src, rules, out] = process.argv.slice(2).map(p => resolve(p));
const t0 = Date.now();
cpSync(src, out, { recursive: true });
const edits = (JSON.parse(readFileSync(rules, 'utf8')).edits || []).filter(e => e.replace || e.remove || e.dropRow);
const compiled = compileEdits(edits);
let files = 0, changed = 0;
for (const f of readdirSync(join(out, 'cp')).filter(f => f.endsWith('.html'))) {
  // A frame's file (c001.f0.html) is its screen's (c001), as the build scopes frames.
  const p = join(out, 'cp', f), id = f.replace(/(\.f\d+)?\.html$/, '');
  const before = readFileSync(p, 'utf8'), after = applyEdits(before, compiled, id);
  files++;
  if (after !== before) { writeFileSync(p, after); changed++; }
}
// Streamed answers play on screen too: every segment gets the edits that apply everywhere.
let segs = 0;
if (existsSync(join(out, 'rrweb'))) for (const f of readdirSync(join(out, 'rrweb')).filter(f => /^seg-\d+\.json$/.test(f))) {
  const p = join(out, 'rrweb', f), before = readFileSync(p, 'utf8'), after = applyEdits(before, compiled.filter(e => !e.in && !e.dropRow));
  if (after !== before) { writeFileSync(p, after); segs++; }
}
console.log(`${edits.length} edits over ${files} screens (and ${segs} streamed segments): ${changed} changed, ${compiled.map(e => `${e.n}× ${e.what}`).join(', ')} (${Date.now() - t0} ms)`);
