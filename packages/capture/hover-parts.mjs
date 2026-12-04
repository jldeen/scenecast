// A hover or click record's parts (the audit's data-d1-hpart markup) and which of them to keep.
// A record's parts, by their data-d1-hpart number: the audit numbers them as it finds them but lists them in page
// order (a card's portal, numbered 0, came after the app's root, numbered 1, which got the wrong one's markup).
export const partOf = (rec, i) => (rec.parts || []).find(h => new RegExp(`^<[^>]*\\sdata-d1-hpart="${i}"`).test(h || '')) ?? rec.parts[i];
// The other parts inside a part's markup. A layer the page already had (Fluent's portal node, Teams' persona card
// host) only changes an attribute, but its markup holds what was added into it, which is a part of its own too: one
// of them has to go, or the replica shows it twice (a second toolbar where the real one was, a card inside a card).
export const partsIn = (rec, i) => [...((partOf(rec, i) || '').matchAll(/\sdata-d1-hpart="(\d+)"/g))].map(m => +m[1]).filter(n => n !== i);
// Fluent's safe zone: an invisible shape from the control to its popup that keeps the hover while the pointer
// crosses. Not a popup.
export const safeZone = h => /^<[^>]*\sdata-safe-zone=/.test(h || '');
// Which of a hover record's parts to drop: an attribute-only layer whose added parts are popups of their own goes
// (they're placed by their own positioner); otherwise what's inside a popup kept whole goes (a change added into
// the layer would be added again, into the popup).
export function carriedParts(rec, kept) {
  const isPortal = new Set(kept.map(q => q.part));
  const outer = new Set(kept.filter(q => q.kind === 'attr' && partsIn(rec, q.part).some(n => isPortal.has(n))).map(q => q.part));
  const inner = new Set(kept.filter(q => !outer.has(q.part)).flatMap(q => partsIn(rec, q.part)));
  return { drop: p => outer.has(p) || inner.has(p) };
}
