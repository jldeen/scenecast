// Start from a brief: a presenter's rough brief → the story and the Do/Say script, beat by beat (narrated-film's brief
// and talk-track rules, without the voice), in the format "Make it from my script" reads. Then every claim in it is
// checked against her tenant (claims.mjs) and she settles each one that doesn't hold.
//   BRIEF                                   the form she fills in (blank fields are fine)
//   draftFromBrief({ demo, model, emit })   brief.md → brief-script.md; → { file, text, questions, lint }
//   lintScript(text)                        what the script rules catch: hype, a call to action, "Jess", ! marks
//   claimScreens(demo, flow)                the replica's screens per beat (for claims after recording)
//   decide(demo, key, choice, claims)       her choice for a claim: data | line | rule (claims.json)
//   storyEdits(demo, flow)                  each story rule as text edits on its beat's captured screens
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimsOf, claimKey, judge, valuesIn } from './claims.mjs';

export const BRIEF_FILE = 'brief.md', SCRIPT_FILE = 'brief-script.md', CLAIMS_FILE = 'claims.json';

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

// Her script, whose claims are checked: the one the plan was made from (source.md, kept with its "From" line), else
// the one drafted from her brief. Material she wrote herself (source.md without it) isn't a script.
export function scriptOf(demo) {
  const src = join(demo.dir, 'source.md'), drafted = join(demo.dir, SCRIPT_FILE);
  if (existsSync(src) && /^<!-- From: /.test(readFileSync(src, 'utf8'))) return readFileSync(src, 'utf8');
  return existsSync(drafted) ? readFileSync(drafted, 'utf8') : null;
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
    const at = (c.shown || []).filter(s => s.shown.length).map(s => [valuesIn(c.text).find(v => v.raw === s.claimed), s.shown[0]]).filter(([v]) => v).sort((a, b) => b[0].at - a[0].at);
    if (!at.length) throw new Error('the check found nothing on the screens to say instead');
    const now = at.reduce((t, [v, to]) => t.slice(0, v.at) + to + t.slice(v.at + v.raw.length), c.text);
    // The line as she says it, in every file that has it: the script, the plan made from it, the source kept with it.
    for (const f of [SCRIPT_FILE, 'source.md', 'plan.md']) {
      const p = join(demo.dir, f);
      if (!existsSync(p)) continue;
      const t = readFileSync(p, 'utf8'), u = t.split('\n').map(l => /^\s*>/.test(l) && l.includes(c.text) ? l.replace(c.text, now) : l).join('\n');
      if (u !== t) writeFileSync(p, u);
    }
    d.claims[key].now = now;
  }
  writeFileSync(join(demo.dir, CLAIMS_FILE), JSON.stringify(d, null, 1) + '\n');
  return d.claims[key];
}

// The replica's screens, beat by beat (beat n: the screens from its start to the next beat's), read as the walker
// reads them, with the stream that ends on each.
export async function claimScreens(demo, flow) {
  const [{ stateSequence, beatPositions, beatAt }, { readScreen }] = await Promise.all([import('@stuntdouble/player/app/focus-order.js'), import('@scenecast/script/html.mjs')]);
  const seq = stateSequence(flow), at = beatPositions(flow, seq), out = {};
  seq.forEach((x, i) => {
    const b = beatAt(i, at), st = flow.states[x.state], f = st && join(demo.data, 'snaps', `${st.snap}.html`);
    if (!f || !existsSync(f)) return;
    const streams = Object.entries(flow.streams || {}).filter(([, s]) => s.to === x.state).map(([n]) => `stream:${n}`);
    (out[b] = out[b] || []).push({ state: x.state, snap: st.snap, streams, screen: readScreen([{ key: 'main', title: st.title || '', html: readFileSync(f, 'utf8') }]) });
  });
  return out;
}

// Each story rule as text edits: on its beat's captured screens and the answers streamed into them, the tenant's
// value becomes hers (whole values only: "$0" never touches "$0.50"). The build fails if the tenant's is left there.
export async function storyEdits(demo, flow) {
  const d = readDecisions(demo.dir), rules = Object.entries(d.claims).filter(([, x]) => x.choice === 'rule');
  if (!rules.length) return [];
  const by = await claimScreens(demo, flow), out = [];
  for (const [key, r] of rules) {
    const claim = claimsOf(`## b\n> ${r.text}`)[0];
    const screens = by[r.beat] || [];
    if (!claim || !screens.length) continue;
    const j = judge({ ...claim, beat: r.beat }, screens.map(s => s.screen));
    if (j.verdict !== 'differs') continue;
    const ids = [...new Set(screens.flatMap(s => [s.snap, ...s.streams]))];
    for (const s of j.shown.filter(x => x.kind !== 'count')) {
      const mine = claim.values.find(v => v.raw === s.claimed);
      for (const theirs of s.shown) out.push({ replace: [theirs, asShown(mine)], in: ids, whole: true, story: key });
    }
  }
  return out;
}

// Claims after recording: her script's, each against its beat's captured screens (an answer included now).
export async function claimsAfter(demo, flow) {
  const text = scriptOf(demo);
  if (!text) return [];
  const by = await claimScreens(demo, flow), d = readDecisions(demo.dir);
  return claimsOf(text).map(c => {
    const key = claimKey(c), was = d.claims[key];
    if (was && was.choice === 'rule') return { key, beat: c.beat, line: c.line, text: c.text, verdict: 'rule', why: 'a story rule: the replica shows your figure' };
    return { key, beat: c.beat, line: c.line, text: c.text, ...judge(c, (by[c.beat] || []).map(s => s.screen)), ...(was ? { choice: was.choice } : {}) };
  });
}

export { valuesIn };
