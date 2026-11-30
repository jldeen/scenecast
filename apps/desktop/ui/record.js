// The Record screen's rules that don't need the window: the plan editor's quotes, when the quiet pre-show check runs
// again, and when a passing Check my script starts the recording by itself.

// Quotes in the plan's steps as the engine pairs them. macOS smart quotes turn a " typed inside a step into “ or ”, so
// an edit leaves a mixed pair (“Message Cowork") that names nothing (Nov 27): those are made straight. A pair the
// engine reads ("…" or “…”, a quote inside the other kind included) stays as it is, and say lines (>) keep hers.
// A curly quote with no partner (an opening one with no closing one after it, or the reverse) is the mixed pair.
export function plainQuotes(text) {
  const fix = l => {
    const c = [...l];
    let open = -1;
    c.forEach((ch, i) => { if (ch === '\u201c') { if (open >= 0) c[open] = '"'; open = i; } else if (ch === '\u201d') { if (open >= 0) open = -1; else c[i] = '"'; } });
    if (open >= 0) c[open] = '"';
    return c.join('');
  };
  return String(text).split('\n').map(l => /^\s*>/.test(l) ? l : fix(l)).join('\n');
}

// The quiet pre-show check runs again two minutes after the last one ended. Counted from its start, a check that took
// longer started itself again as it ended, and each one redrew the Record screen (Nov 27, 11:36–11:39).
export const PREFLIGHT_EVERY = 120000;
export function preflightDue(pf, now = Date.now()) {
  if (!pf?.startedAt) return true;
  return now - (pf.endedAt || pf.startedAt) > PREFLIGHT_EVERY;
}

// The changes left out of a plan that still need her OK: one stays listed until the plan has that very step again (its
// kind and control: a kept Hover over "Enable Sync" isn't the left-out Click "Enable Sync"). Older flags name only the
// control.
export function asksLeft(flags, steps) {
  const texts = steps.map(s => s.text);
  return (flags || []).filter(f => f.kind === 'needs-ok' && !(f.target && (f.step ? texts.includes(f.step) : texts.some(t => t.includes(`"${f.target}"`)))));
}

// "Start the recording when the check finds nothing in the way": the check passed (no stops; marks don't stop a run)
// for the plan as it is now, so approving it needs no click (Nov 27: a click waited for an idle Mac).
export function startsAfterCheck({ on, outcome, checked, plan }) {
  // A line of her script that doesn't match her tenant waits for her choice (Start from a brief).
  const open = ((outcome && outcome.claims) || []).some(c => c.verdict === 'differs' && !c.choice);
  return !!on && !!outcome && Array.isArray(outcome.stops) && !outcome.stops.length && !open && !!checked && planSteps(checked) === planSteps(plan);
}

// Start from a brief: the form (packages/ai/brief.mjs has the same; every hint in <…> counts as blank).
export const BRIEF_FORM = `# Brief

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

// The same plan for a check: its steps and their details, not the lines she says (a claim's line she changed after a
// check doesn't make the check's result stale).
export const planSteps = text => String(text || '').split('\n').map(l => l.trimEnd()).filter(l => !/^\s*>/.test(l)).join('\n').trim();
