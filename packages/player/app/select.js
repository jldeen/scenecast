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

// A recorded change that only says how big something is now (a resizable column's width in style, its handle's
// aria-valuetext): the product measuring its layout again after a click elsewhere (the left nav collapsing widens
// the run table's columns). Not what the click does: a click whose other changes fit applies without these.
const SIZE_STYLE = /^\s*((min-|max-)?(width|height)\s*:\s*[\d.]+px\s*;?\s*)+$/;
export const layoutOnlyOp = op => op.kind === 'attr' && !!op.set && Object.keys(op.set).length > 0 &&
  Object.entries(op.set).every(([k, v]) => /^aria-value(now|text)$/.test(k) || (k === 'style' && SIZE_STYLE.test(v || '')));
