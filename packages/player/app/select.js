// A text box's type isn't part of what it is: the same header search renders as type=search in one window and
// type=text in another. Selectors recorded with either find both, and an input with no type.
const TYPE = /\[type=(?:"(?:text|search)"|'(?:text|search)'|(?:text|search))\]/g;
const seen = new Map();
export function relaxSel(sel) {
  if (!sel || !sel.includes('type=')) return sel;
  let r = seen.get(sel);
  if (r === undefined) { r = sel.replace(TYPE, ':is([type=text],[type=search],:not([type]))'); seen.set(sel, r); }
  return r;
}
