// Start from a brief: a presenter's rough brief → the story and the Do/Say script, beat by beat (narrated-film's brief
// and talk-track rules, without the voice), in the format "Make it from my script" reads. Then every claim in it is
// checked against her tenant (claims.mjs) and she settles each one that doesn't hold.
//   BRIEF                                   the form she fills in (blank fields are fine)
//   draftFromBrief({ demo, model, emit })   brief.md → brief-script.md; → { file, text, questions, lint }
//   lintScript(text)                        what the script rules catch: hype, a call to action, "Jess", ! marks
//   claimScreens(demo, flow, edits)         the replica's screens per beat, its frames too (for claims after recording)
//   decide(demo, key, choice, claims)       her choice for a claim: data | line | rule (claims.json)
//   storyEdits(demo, flow)                  each story rule as text edits on its beat's captured screens
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { claimsOf, claimFrom, claimKey, judge, valuesIn } from './claims.mjs';
import { compileEdits, applyEdits } from '@stuntdouble/core/lib/edits.mjs';
import { readEditorOverrides, writeJsonAtomic, EDITOR_JSON } from '@stuntdouble/core/lib/overrides.mjs';

export const BRIEF_FILE = 'brief.md', SCRIPT_FILE = 'brief-script.md', CLAIMS_FILE = 'claims.json', PLAN_SCRIPT = 'plan-script.md';

// The form: every hint in <…>, so a field she left as it is counts as blank.
export const BRIEF = `# Brief

- **Demo:** <name>, about <N> minutes, for <where: keynote, breakout, booth, a recording>.
- **Audience:** <who's watching, and what they already know>.
- **Story:** <whose story it is, and the one thing people should remember>.
- **Beats:** <3 to 6, in order: what happens and what's on screen>
  1.
  2.
  3.
- **Must say:** <approved phrases, product names>.
- **Never say:** <names not cleared, claims to avoid>.
- **Numbers:** <each number with where it comes from (a dashboard, a report), or "none yet">.
- **Close:** <how it ends>.
`;

// narrated-film's script rules a command can check.
const HYPE = /\b(seamless(?:ly)?|game[- ]chang\w*|unlock\w*|supercharg\w*|next[- ]level|revolutioni[sz]\w*|magic(?:al)?)\b/i;
const CTA = /\b(get started|available now|sign up|learn more|try it (?:today|now))\b/i;
export function lintScript(text) {
  const out = [];
  let beat = 0;
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim();
    if (/^##\s/.test(l)) { beat++; continue; }
    const say = /^>\s?(.*)$/.exec(l);
    if (!say) continue;
    const s = say[1], add = why => out.push({ beat, text: s.slice(0, 80), why });
    if (HYPE.test(s)) add(`"${HYPE.exec(s)[0]}" is hype: say what it does instead`);
    if (CTA.test(s)) add(`"${CTA.exec(s)[0]}" sells it: a demo shows what happens`);
    if (/\bJess\b/.test(s)) add('say "Jessica": "Jess" is heard as another name on stage');
    if (/!/.test(s)) add('no exclamation marks: calm and confident');
  }
  return out;
}

// The model's answer → the script: "## Beat n · title", her lines ("> "), what she does ("**Do:**"), and what a line
// depends on ("**Check before recording:**").
export function scriptText(a) {
  const beats = (a && Array.isArray(a.beats) ? a.beats : []).filter(b => b && (b.say || []).length);
  if (!beats.length) throw new Error('Copilot drafted no beats from the brief: add a few to its Beats, then draft again');
  return [`# ${String(a.title || 'Demo').trim()}`, '', ...beats.flatMap((b, i) => [
    `## Beat ${i + 1} · ${String(b.title || `Beat ${i + 1}`).trim()}`, '',
    ...(b.say || []).map(s => `> ${String(s).trim()}`),
    ...(b.do ? ['', `**Do:** ${String(b.do).trim()}`] : []),
    ...(b.check ? [`**Check before recording:** ${String(b.check).trim()}`] : []), '',
  ])].join('\n');
}

export async function draftFromBrief({ demo, model, emit = () => {} }) {
  const bf = join(demo.dir, BRIEF_FILE);
  const brief = existsSync(bf) ? readFileSync(bf, 'utf8') : '';
  // Only what she wrote: the form's labels and hints (<…>) don't count.
  const own = brief.split('\n').filter(l => !/^\s*#/.test(l)).map(l => l.replace(/<[^>]*>/g, '').replace(/^[-\d.\s]*(\*\*[^*]+\*\*)?:?\s*/, '').replace(/^[\s.,:]+$/, '').trim()).filter(Boolean);
  if (!own.length) throw new Error('the brief is empty: say what the demo should show, then draft again');
  const apps = (demo.cfg.apps || []).map(a => ({ id: a.id, title: a.title || a.id }));
  emit({ event: 'stage', name: 'brief', label: 'Copilot is drafting the story and the script' });
  const a = await model.ask('brief-script', { brief, apps }, { keyOf: { brief, apps } });
  const text = scriptText(a);
  writeFileSync(join(demo.dir, SCRIPT_FILE), text + '\n');
  const questions = (Array.isArray(a.questions) ? a.questions : []).map(String).filter(Boolean).slice(0, 3);
  return { file: join(demo.dir, SCRIPT_FILE), text, questions, lint: lintScript(text), claims: claimsOf(text).length };
}

// Her script, whose claims are checked: the one the plan was made from (plan-script.md; for a plan made before it was
// kept, a source.md with its "From" line). A plan made from a goal has none, whatever she drafted.
export function scriptOf(demo) {
  const kept = join(demo.dir, PLAN_SCRIPT), p = existsSync(kept) ? kept : join(demo.dir, 'source.md');
  return existsSync(p) && /^<!-- From: /.test(readFileSync(p, 'utf8')) ? readFileSync(p, 'utf8') : null;
}

// Each claim in her script, against the screens a read-only walk read for its beat; with her choice when she made one.
export async function claimsLive(demo, walk, readsDir) {
  const text = scriptOf(demo);
  if (!text) return [];
  const [{ judgeAll }, { walkReads }] = await Promise.all([import('./claims.mjs'), import('./reground.mjs')]);
  const reads = walkReads(readsDir), d = readDecisions(demo.dir);
  return judgeAll(claimsOf(text), b => {
    const wb = (walk.beats || []).find(x => x.beat === b);
    if (!wb) return null;
    // A beat with a write the walk can't make (a prompt sent) shows its answer only once it records.
    return { screens: wb.steps.flatMap((s, si) => reads.step(b, si + 1) || []), later: wb.steps.some(s => s.status === 'write' || s.status === 'after-write') };
  }).map(c => d.claims[c.key] ? { ...c, choice: d.claims[c.key].choice } : c);
}

export function readDecisions(dir) {
  const f = join(dir, CLAIMS_FILE);
  if (!existsSync(f)) return { version: 1, claims: {} };
  const v = JSON.parse(readFileSync(f, 'utf8'));
  return { version: 1, claims: v && typeof v.claims === 'object' && v.claims ? v.claims : {} };
}

// A value as the product writes it, for the replica: her figure in the tenant's form ($35,000, 92%, Nov 26).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function asShown(v) {
  if (v.kind === 'money') return /^\$/.test(v.raw) ? v.raw.replace(/\+$/, '') : `$${v.value.toLocaleString('en-US')}`;
  if (v.kind === 'percent') return `${v.value}%`;
  if (v.kind === 'date') return `${MONTHS[Math.floor(v.value / 100) - 1]} ${v.value % 100}`;
  return String(v.value);
}

// Her choice for a claim that doesn't hold. claims: the check's list (each with key, beat, text, shown).
//   data: she changes the tenant, then checks again (nothing is written to her demo)
//   line: her line says what the tenant shows, in her script and her plan
//   rule: the replica shows her figure where the tenant shows its own (a story rule, applied after recording)
export function decide(demo, key, choice, claims) {
  if (!['data', 'line', 'rule'].includes(choice)) throw new Error(`"${choice}": a claim is settled by data, line or rule`);
  const c = (claims || []).find(x => x.key === key);
  if (!c) throw new Error('that claim isn\u2019t in the last check: check your script again');
  // A plain count ("3 late orders") as a story rule would change that number everywhere on its screens, in the page's
  // markup too: it's the line or the data.
  if (choice === 'rule' && (c.shown || []).some(s => s.kind === 'count')) throw new Error('a story rule can\u2019t change a count: change the line or the data');
  const d = readDecisions(demo.dir);
  d.claims[key] = { choice, beat: c.beat, text: c.text, shown: c.shown || [], at: new Date().toISOString() };
  if (choice === 'line') {
    // Each value that differs, where it is in her line (not every place its digits are): from the end, so the places
    // before it stay where they were.
    const at = (c.shown || []).filter(s => s.shown.length).map(s => [valuesIn(c.text).find(v => v.raw === s.claimed && (s.at === undefined || v.at === s.at)), s.shown[0]]).filter(([v]) => v).sort((a, b) => b[0].at - a[0].at);
    if (!at.length) throw new Error('the check found nothing on the screens to say instead');
    const now = at.reduce((t, [v, to]) => t.slice(0, v.at) + to + t.slice(v.at + v.raw.length), c.text);
    // The line as she says it, in every file that has it: the script the plan was made from, the drafted one, the
    // source kept with it, the plan, and the guide's script (script.md, .txt or .sk). Only that line, found by its words
    // in order across line breaks and quote marks (> lines that run on are one line to the plan); the rest of each file
    // stays as she wrote it. One the checked script doesn't have word for word (formatting inside it, say) is hers to
    // change: nothing is written.
    const flex = t => t.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+(?:>\\s*)?');
    const span = new RegExp(flex(c.text));
    const fix = t => {
      const m = span.exec(t);
      if (!m) return t;
      let seg = m[0];
      for (const [v, to] of at) {
        const h = [...seg.matchAll(new RegExp(flex(v.raw), 'g'))][c.text.slice(0, v.at).split(v.raw).length - 1];
        if (!h) return t;
        seg = seg.slice(0, h.index) + to + seg.slice(h.index + h[0].length);
      }
      return t.slice(0, m.index) + seg + t.slice(m.index + m[0].length);
    };
    const checked = [PLAN_SCRIPT, 'source.md'].find(f => existsSync(join(demo.dir, f)) && /^<!-- From: /.test(readFileSync(join(demo.dir, f), 'utf8')));
    const files = [PLAN_SCRIPT, SCRIPT_FILE, 'source.md', 'plan.md', 'script.md', 'script.txt', 'script.sk'].map(f => join(demo.dir, f)).filter(f => existsSync(f)).map(f => { const t = readFileSync(f, 'utf8'); return { f, t, u: fix(t) }; });
    if (checked && !files.some(x => x.f === join(demo.dir, checked) && x.u !== x.t)) throw new Error('your script doesn\u2019t have that line word for word: change it there yourself, then check again');
    for (const x of files) if (x.u !== x.t) writeFileSync(x.f, x.u);
    d.claims[key].now = now;
  }
  // A choice made again: the story rule it made goes (claims --after makes it again for a rule).
  const ed = readEditorOverrides(demo.dir);
  if (ed.edits.some(e => e.story === key)) writeJsonAtomic(join(demo.dir, EDITOR_JSON), { version: 1, ...ed, edits: ed.edits.filter(e => e.story !== key) });
  writeFileSync(join(demo.dir, CLAIMS_FILE), JSON.stringify(d, null, 1) + '\n');
  return d.claims[key];
}

// The replica's screens, beat by beat (beat n: the screens from its start to the next beat's), read as the walker
// reads them (a page's frames too), with the stream that ends on each. edits: story edits to show them with.
export async function claimScreens(demo, flow, edits = []) {
  const [{ stateSequence, beatPositions, beatAt }, { readScreen }] = await Promise.all([import('@stuntdouble/player/app/focus-order.js'), import('@scenecast/script/html.mjs')]);
  const seq = stateSequence(flow), at = beatPositions(flow, seq), out = {}, dir = join(demo.data, 'snaps');
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.html')) : [], compiled = compileEdits(edits);
  seq.forEach((x, i) => {
    const st = flow.states[x.state];
    if (!st || !files.includes(`${st.snap}.html`)) return;
    // Its frames: <snap>.<frame>.html (snap ids have no dots).
    const docs = files.filter(f => f === `${st.snap}.html` || f.startsWith(`${st.snap}.`)).map(f => ({ key: f === `${st.snap}.html` ? 'main' : f.slice(st.snap.length + 1, -5), title: st.title || '', html: applyEdits(readFileSync(join(dir, f), 'utf8'), compiled, st.snap) }));
    const streams = Object.entries(flow.streams || {}).filter(([, s]) => s.to === x.state).map(([n]) => `stream:${n}`);
    // Its beat, and every beat that starts on it (two beats can start on one screen).
    const entry = { state: x.state, snap: st.snap, streams, screen: readScreen(docs) };
    for (const b of new Set([beatAt(i, at), ...at.flatMap((p, k) => p === i ? [k] : [])])) (out[b] = out[b] || []).push(entry);
  });
  return out;
}

const storyOf = demo => readEditorOverrides(demo.dir).edits.filter(e => e.story);

// Each story rule as text edits: on its beat's captured screens and the answers streamed into them, the tenant's
// value becomes hers (whole values only: "$0" never touches "$0.50"). The build fails if the tenant's is left there.
// A rule already made for this take is kept as it is: once built in, its screens show her figure, so it can't be made
// again from them. → every story rule's edits
export async function storyEdits(demo, flow) {
  // Only her script's claims as it is now: a rule for a line she changed or took out is gone.
  const now = new Set(claimsOf(scriptOf(demo) || '').map(claimKey));
  const d = readDecisions(demo.dir), rules = Object.entries(d.claims).filter(([k, x]) => x.choice === 'rule' && now.has(k));
  if (!rules.length) return [];
  const ids = new Set([...Object.values(flow.states || {}).map(s => s.snap), ...Object.keys(flow.streams || {}).map(n => `stream:${n}`)]);
  const had = storyOf(demo), by = await claimScreens(demo, flow), out = [];
  for (const [key, r] of rules) {
    const mine = had.filter(e => e.story === key);
    if (mine.length && mine.every(e => (e.in || []).every(id => ids.has(id)))) { out.push(...mine); continue; }
    const claim = claimFrom(r.text), screens = by[r.beat] || [];
    if (!claim.values.length || !screens.length) continue;
    const j = judge({ ...claim, beat: r.beat }, screens.map(s => s.screen));
    if (j.verdict !== 'differs') continue;
    const scope = [...new Set(screens.flatMap(s => [s.snap, ...s.streams]))];
    for (const s of j.shown.filter(x => x.kind !== 'count')) {
      const mine = claim.values.find(v => v.raw === s.claimed && (s.at === undefined || v.at === s.at));
      for (const theirs of s.shown) out.push({ replace: [theirs, asShown(mine)], in: scope, whole: true, story: key });
    }
  }
  return out;
}

// Claims after recording: her script's, each against its beat's captured screens (an answer included now), as the
// replica shows them (its story rules applied). A story rule is "rule" only when the replica shows her figure there;
// one that changed nothing is open again, for her to choose.
export async function claimsAfter(demo, flow) {
  const text = scriptOf(demo);
  if (!text) return [];
  const story = storyOf(demo), by = await claimScreens(demo, flow, story), d = readDecisions(demo.dir);
  return claimsOf(text).map(c => {
    const key = claimKey(c), was = d.claims[key], j = judge(c, (by[c.beat] || []).map(s => s.screen)), at = { key, beat: c.beat, line: c.line, text: c.text };
    if (was && was.choice === 'rule') {
      if (j.verdict === 'holds') return story.some(e => e.story === key) ? { ...at, verdict: 'rule', why: 'a story rule: the replica shows your figure' } : { ...at, ...j };
      return { ...at, ...j, why: `your story rule didn\u2019t change it: ${j.why}` };
    }
    return { ...at, ...j, ...(was ? { choice: was.choice } : {}) };
  });
}

export { valuesIn };
