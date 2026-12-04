// Where an app has been, and which region of the page a control sits in (shell.js): Back goes to the screen before,
// an overlay closes back to the screen it was opened from, and a control shared from another screen
// (flow.apps[].shared) works only in the same region it was recorded in.

// Landmarks and labelled regions: the nearest one up the tree names a control's region ("New" in the sidebar's nav
// isn't "New" in the Issues list's toolbar).
export const LANDMARK = 'nav, aside, header, footer, main, form[aria-label], section[aria-label], [role="navigation"], [role="banner"], [role="main"], [role="complementary"], [role="contentinfo"], [role="search"], [role="region"][aria-label], [role="tablist"], [role="toolbar"], [role="menubar"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="grid"], [role="tree"]';
export function regionKey(el) {
  for (let e = el && el.parentElement; e; e = e.parentElement) {
    if (e.matches && e.matches(LANDMARK)) return (e.getAttribute('role') || e.localName) + '|' + (e.getAttribute('aria-label') || '');
  }
  return '';
}
// The same region: the same landmark, or navigation either way (the sidebar's Issues and a breadcrumb's Issues both
// go to the Issues list).
export const sameRegion = (a, b) => a === b || (/^(nav|navigation)\|/.test(a) && /^(nav|navigation)\|/.test(b));

// trail: [{ state, overlay }], oldest first. After landing on stateId (how: 'fresh' a jump or reset, 'back' Back or
// an exit that already cut the trail, 'transient' a hover's screen): the new trail, and whether it's a new step (for
// the browser's history). Landing on the screen an overlay was opened from (its recorded Escape or Close) closes it:
// the trail goes back to that screen instead of growing [A, dialog, A], so Back doesn't reopen the dialog.
export function trailAfter(trail, stateId, how) {
  if (how === 'fresh') return { trail: [{ state: stateId }], step: false };
  const tr = trail.slice();
  if (how === 'back' || how === 'transient' || (tr[tr.length - 1] || {}).state === stateId) return { trail: tr, step: false };
  if ((tr[tr.length - 1] || {}).overlay) {
    for (let j = tr.length - 2; j >= 0; j--) {
      if (!tr[j + 1].overlay) break;
      if (tr[j].state === stateId) return { trail: tr.slice(0, j + 1), step: false };
    }
  }
  tr.push({ state: stateId });
  return { trail: tr.slice(-40), step: true };
}
// The screen an overlay was opened from: the last one before it without an overlay.
export function openerOf(trail, current) {
  for (let i = trail.length - 2; i >= 0; i--) if (!trail[i].overlay && trail[i].state !== current) return { to: trail[i].state, back: i };
  return null;
}
// The screen before (Back).
export function backOf(trail, current) {
  for (let i = trail.length - 2; i >= 0; i--) if (trail[i].state !== current) return { to: trail[i].state, back: i };
  return null;
}

// An overlay's own Close: "Close", "Dismiss" or "Close dialog", or "Close <its name>" ("Close details" in the Details
// dialog), inside a dialog, menu or popover. "Close issue" on an issue's page closes the issue: never this.
export const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog, [role="menu"], [role="listbox"], [popover]';
export function isOverlayClose(el) {
  // Its label, or its text (an X with "Close run detail" for screen readers only).
  const label = ((el && el.getAttribute && el.getAttribute('aria-label')) || (el && el.textContent) || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const m = /^(close|dismiss)(?: (.+))?$/.exec(label);
  const ov = m && el.closest && el.closest(OVERLAY);
  if (!ov) return false;
  if (!m[2] || m[2] === 'dialog') return true;
  let name = ov.getAttribute('aria-label') || '';
  const by = ov.getAttribute('aria-labelledby'), doc = el.ownerDocument;
  if (!name && by && doc) name = by.split(/\s+/).map(id => (doc.getElementById(id) || {}).textContent || '').join(' ');
  // "Close run detail" in "Run detail for INV-2026-08034": the overlay's name, or its first words.
  name = name.replace(/\s+/g, ' ').trim().toLowerCase();
  return !!name && (name === m[2] || name.startsWith(m[2] + ' '));
}

// A toggle's change to the page, from its recorded pair of screens (a and b, parsed): every attribute that differs
// between them on elements at the same place with the same tag, walked down while both have the same children.
// [{ path: [child indexes from body], tag, name, a, b }] (a or b null: the attribute isn't there).
export function togglePatch(a, b) {
  const out = [];
  const walk = (x, y, path) => {
    if (!x || !y || x.localName !== y.localName) return;
    const names = new Set([...x.attributes].map(t => t.name).concat([...y.attributes].map(t => t.name)));
    for (const name of names) { const va = x.getAttribute(name), vb = y.getAttribute(name); if (va !== vb) out.push({ path, tag: x.localName, name, a: va, b: vb }); }
    const xs = [...x.children], ys = [...y.children];
    if (xs.length !== ys.length || xs.some((c, i) => c.localName !== ys[i].localName)) return;
    xs.forEach((c, i) => walk(c, ys[i], path.concat(i)));
  };
  walk(a.body, b.body, []);
  return out;
}
const at = (root, path) => { let e = root; for (const i of path) { e = e && e.children[i]; } return e; };
// How much of a patch this page has as its one side (dir 'ab': as a, to become b; 'ba': as b, to become a).
export function patchScore(root, patch, dir) {
  let n = 0;
  for (const p of patch) { const e = at(root, p.path); if (e && e.localName === p.tag && e.getAttribute(p.name) === (dir === 'ab' ? p.a : p.b)) n++; }
  return patch.length ? n / patch.length : 0;
}
// Changes the page that way where it has the pair's starting value; returns how many it changed.
export function applyPatch(root, patch, dir) {
  let n = 0;
  for (const p of patch) {
    const e = at(root, p.path), from = dir === 'ab' ? p.a : p.b, to = dir === 'ab' ? p.b : p.a;
    if (!e || e.localName !== p.tag || e.getAttribute(p.name) !== from) continue;
    if (to === null) e.removeAttribute(p.name); else e.setAttribute(p.name, to);
    n++;
  }
  return n;
}

// A computed background colour's alpha: rgba(…, a), or any colour function's "/ a" (oklab, oklch, color()).
export function bgAlpha(c) {
  if (!c || c === 'transparent') return 0;
  const slash = /\/\s*([\d.]+)(%?)\s*\)\s*$/.exec(c);
  if (slash) return slash[2] ? +slash[1] / 100 : +slash[1];
  const rgba = /^rgba\(([^)]+)\)$/.exec(c);
  return rgba && rgba[1].split(',')[3] !== undefined ? +rgba[1].split(',')[3] : 1;
}
