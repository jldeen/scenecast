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

// A hover's or click's styles without the rules the page has already: put in again after the page's own, a rule
// the page had earlier (a button's base min-width, Fluent's r1f29ykk) came after the rule meant to win over it (an
// icon button's min-width), and the left nav's expand button grew past the collapsed nav.
export function cssNotOnPage(doc, css) {
  try {
    const have = new Set();
    const add = rules => { for (const r of rules) have.add(r.cssText); };
    for (const sh of doc.styleSheets) { if (sh.ownerNode && sh.ownerNode.hasAttribute && sh.ownerNode.hasAttribute('data-d1-hover')) continue; try { add(sh.cssRules); } catch (e) { /* another origin */ } }
    const tmp = new doc.defaultView.CSSStyleSheet(); tmp.replaceSync(css);
    return [...tmp.cssRules].filter(r => !have.has(r.cssText)).map(r => r.cssText).join('\n');
  } catch (e) { return css; }
}
