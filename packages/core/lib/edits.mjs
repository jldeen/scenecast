// Text edits (flow.edits) — one implementation for the build (capture/process.mjs bakes them into data/) and the
// server (engine/serve.mjs applies the ones not baked yet as it serves each page, so a tweak shows on reload).
//   { remove: 'sentence' }               removed, with the space after it, everywhere
//   { replace: [a, b] }                  a → b everywhere
//   { replace: [a, b], in: [snap ids] }  a → b in those captures only (exact text)
//   { remove: 'sentence', in: [ids] }    removed in those captures only
//   { dropTooltip: 'label', in: [ids] }  a tooltip left in a capture (build only)
//   { dropRow: 'name' }                  every list or table row holding that name on its own (a table row, a list
//                                        item, an option, a menu item) removed (build only). Before the rename that
//                                        gives another item this name: the older, real one's rows go, the renamed
//                                        one's stay. A count the list shows ("1-5 of 5") is a replace, with `in`.
// An id in `in` is a snap id, or stream:<name> for every frame of that stream (an answer streaming in).
//   whole: true                          only a whole value: "$0" never matches inside "$0.50" or "$05"
//   story: '<claim key>'                 a story rule (Scenecast's claims): the build fails if `a` is left in those
// Apostrophes match any form (' ’ &#39; &apos;) and spaces any run of whitespace, so captured text matches.
export const textRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "(?:'|\u2019|&#39;|&apos;)").replace(/ /g, '\\s+');
// A whole value: no letter, digit or $ against it, and no more digits after a point or comma.
export const wholeRe = t => `(?<![\\w$.,])${textRe(t)}(?![\\w]|[.,]\\d)`;
export const editSig = e => JSON.stringify([e.remove || null, e.replace || null, e.dropTooltip || null, e.in || null, ...(e.whole ? [true] : e.dropRow ? [null] : []), ...(e.dropRow ? [e.dropRow] : [])]);
export function compileEdits(edits) {
  return (edits || []).filter(e => e.remove || e.replace || e.dropRow).map(e => e.dropRow ? { ...e, n: 0, sig: editSig(e), what: e.dropRow, to: '', re: nameRe(e.dropRow) } : ({
    ...e, n: 0, sig: editSig(e), what: e.remove || e.replace[0], to: e.remove ? '' : e.replace[1],
    re: new RegExp(e.remove ? textRe(e.remove) + '\\s?' : e.whole ? wholeRe(e.replace[0]) : textRe(e.replace[0]), 'g'),
  }));
}
// The wording edits only (replace, remove): what a focus point's or a step's words go through. A dropRow takes rows
// out of a page; on words it would just empty them.
export const compileWording = edits => compileEdits(edits).filter(e => e.replace || e.remove);
// Applies the edits that apply to a capture (id: a snap id, or null for stream frames and hover data).
export function applyEdits(text, compiled, id = null) {
  for (const e of compiled) {
    if (e.in && !(id && e.in.includes(id))) continue;
    text = e.dropRow ? dropRows(text, e) : text.replace(e.re, () => { e.n++; return e.to; });
  }
  return text;
}
// The renames that show on a capture (an edit's `in` kept): its old words → new. A stream: scope counts on every
// screen, since a stream can play on any of them.
export const renamesIn = (edits, snap) => (edits || []).filter(e => Array.isArray(e.replace) && typeof e.replace[1] === 'string' && e.replace[1].trim() && e.replace[0] !== e.replace[1]
  && (!e.in || e.in.includes(snap) || e.in.some(id => String(id).startsWith('stream:')))).map(e => ({ from: e.replace[0], to: e.replace[1] }));
// A name on its own: not inside a longer one ("contract-policy-expert-rft-train.jsonl" isn't "contract-policy-expert"),
// in text, a label or a link's path.
const nameRe = t => new RegExp(`(?<![\\w.-])${textRe(t)}(?![\\w-]|\\.\\w)`, 'g');
// An item's opening tag: a table row, a list item, or a row, option or item by its role.
const ITEM_OPEN = /<(tr|li)[\s>]|<([a-z][\w-]*)\s[^>]*?\brole="(?:row|option|listitem|treeitem|menuitem|menuitemradio|menuitemcheckbox)"/gi;
// Where the element opened at `s` ends (same-name tags counted; a void element ends at its tag).
function elementEnd(html, s) {
  const name = /^<([a-z][\w-]*)/i.exec(html.slice(s, s + 40))[1].toLowerCase();
  const re = new RegExp(`<(/?)${name}(?=[\\s>/])[^>]*>`, 'gi'); re.lastIndex = s;
  let depth = 0, m;
  while ((m = re.exec(html))) { if (m[1]) { if (--depth === 0) return m.index + m[0].length; } else if (!m[0].endsWith('/>')) depth++; else if (depth === 0) return m.index + m[0].length; }
  return -1;
}
// Each row holding the name, the innermost first; text outside a row (a heading, the renamed one's own page) stays.
function dropRows(html, e) {
  if (!html.includes('<')) return html;
  e.re.lastIndex = 0;
  const hits = [...html.matchAll(e.re)].map(m => m.index).reverse();
  let cut = Infinity;
  for (const at of hits) {
    if (at >= cut) continue;
    let best = null;
    ITEM_OPEN.lastIndex = 0;
    for (let m; (m = ITEM_OPEN.exec(html)) && m.index < at;) { const end = elementEnd(html, m.index); if (end > at && (!best || m.index > best[0])) best = [m.index, end]; }
    if (!best) continue;
    html = html.slice(0, best[0]) + html.slice(best[1]); cut = best[0]; e.n++;
  }
  return html;
}
// A side state's recorded words: a control's text, name and label (and their starts, kept for long ones), its selector and attributes (aria-label,
// title), which carry the words on its element, and the text a hover's or click's removal finds its element by
// (restText). The page's words are edited, so these are too, or a renamed control isn't found (ids and file names
// stay as recorded).
const WORDS = new Set(['text', 'textStarts', 'name', 'label', 'labelStarts', 'sel', 'aria-label', 'title', 'restText']);
export const editWords = (v, compiled) => Array.isArray(v) ? v.map(x => editWords(x, compiled)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, WORDS.has(k) && typeof x === 'string' ? applyEdits(x, compiled) : editWords(x, compiled)])) : v;
// Every string in a JSON value (hover data holds HTML in strings).
export function applyEditsJson(value, compiled) {
  const walk = v => typeof v === 'string' ? applyEdits(v, compiled) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return walk(value);
}
