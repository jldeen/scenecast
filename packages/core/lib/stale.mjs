// Stale screens: what a page shows while it isn't done, or after it failed. An error banner ("Network Error",
// "couldn't be loaded", "Something went wrong"), a spinner or progress bar still turning, an empty state ("No
// results") where the screen should have data. Used in two places: quick record's background windows won't save a
// screen that shows one (capture/recorder.js, inlined by build.mjs), and the checklist's stale check on every screen
// of the replica (checks/fidelity.mjs).

export const ERROR_RE = /network error|couldn['\u2019]t be loaded|could not be loaded|something went wrong|failed to load|an error occurred|unable to load/i;
export const EMPTY_RE = /^(no (data|results?|items?|records?|runs?|agents?|jobs?)( (found|yet|to (show|display)))?|nothing (here|to show)( yet)?|there (are|is) no [\w ]{1,40})\.?$/i;

// In the page: { error, spinner, empty } (each the words or the element that says so), or null when the screen is done.
// One function, self-contained (it is serialized into the recorder and into page.evaluate).
export function staleOn(doc) {
  const win = doc.defaultView;
  const ERR = /network error|couldn['\u2019]t be loaded|could not be loaded|something went wrong|failed to load|an error occurred|unable to load/i;
  const EMPTY = /^(no (data|results?|items?|records?|runs?|agents?|jobs?)( (found|yet|to (show|display)))?|nothing (here|to show)( yet)?|there (are|is) no [\w ]{1,40})\.?$/i;
  const shown = e => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > win.innerHeight) return false; const cs = win.getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05; };
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const out = {};
  for (const e of doc.querySelectorAll('[role=alert],[role=status],[aria-live],.fui-MessageBar,[class*="error" i],[class*="banner" i]')) {
    const t = norm(e.innerText);
    if (t && t.length < 300 && ERR.test(t) && shown(e)) { out.error = t.slice(0, 120); break; }
  }
  for (const e of doc.querySelectorAll('[role=progressbar],.fui-Spinner,.fui-ProgressBar,[aria-busy="true"],[class*="spinner" i],[class*="skeleton" i],.fui-Skeleton')) {
    // A row's status icon (a job that's running) is data, not the screen loading; a cell that says "Loading" is.
    const row = e.closest('tr,[role=row],[role=gridcell],[role=listitem],li');
    const cell = row && (e.closest('td,[role=gridcell],[role=cell]') || e.parentElement);
    if (shown(e) && (!row || /^loading\b/i.test(norm(cell && cell.innerText)))) { out.spinner = (e.getAttribute('aria-label') || e.getAttribute('role') || e.className || e.localName).toString().slice(0, 80); break; }
  }
  // Words that say it's still coming ("Loading…"), on their own.
  if (!out.spinner) for (const e of doc.querySelectorAll('span,div,p,td')) {
    if (e.children.length > 2) continue;
    const t = norm(e.innerText);
    if (/^loading\b.{0,20}$/i.test(t) && shown(e)) { out.spinner = t; break; }
  }
  for (const e of doc.querySelectorAll('p,span,div,h2,h3,h4,td')) {
    if (e.children.length > 2) continue;
    const t = norm(e.innerText);
    if (t && t.length < 60 && EMPTY.test(t) && shown(e)) { out.empty = t; break; }
  }
  return Object.keys(out).length ? out : null;
}
