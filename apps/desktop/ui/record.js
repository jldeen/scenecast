// The Record screen's rules that don't need the window: the plan editor's quotes, when the quiet pre-show check runs
// again, and when a passing Check my script starts the recording by itself.

// Quotes in the plan's steps as the engine pairs them. macOS smart quotes turn a " typed inside a step into “ or ”, so
// an edit leaves a mixed pair (“Message Cowork") that names nothing (Nov 27). Say lines (>) keep hers, and a step
// whose “…” holds a straight quote (a quote in a quote) keeps its pair.
export function plainQuotes(text) {
  return String(text).split('\n').map(l => /^\s*>/.test(l) || !/[“”]/.test(l) || /“[^”]*"[^”]*”/.test(l) ? l : l.replace(/[“”]/g, '"')).join('\n');
}

// The quiet pre-show check runs again two minutes after the last one ended. Counted from its start, a check that took
// longer started itself again as it ended, and each one redrew the Record screen (Nov 27, 11:36–11:39).
export const PREFLIGHT_EVERY = 120000;
export function preflightDue(pf, now = Date.now()) {
  if (!pf?.startedAt) return true;
  return now - (pf.endedAt || pf.startedAt) > PREFLIGHT_EVERY;
}

// "Start the recording when the check finds nothing in the way": the check passed (no stops; marks don't stop a run)
// for the plan as it is now, so approving it needs no click (Nov 27: a click waited for an idle Mac).
export function startsAfterCheck({ on, outcome, checked, plan }) {
  return !!on && !!outcome && Array.isArray(outcome.stops) && !outcome.stops.length && !!checked && checked === plan;
}
