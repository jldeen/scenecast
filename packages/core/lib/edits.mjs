// Text edits (flow.edits) — one implementation for the build (capture/process.mjs bakes them into data/) and the
// server (engine/serve.mjs applies the ones not baked yet as it serves each page, so a tweak shows on reload).
//   { remove: 'sentence' }               removed, with the space after it, everywhere
//   { replace: [a, b] }                  a → b everywhere
//   { replace: [a, b], in: [snap ids] }  a → b in those captures only (exact text)
//   { remove: 'sentence', in: [ids] }    removed in those captures only
//   { dropTooltip: 'label', in: [ids] }  a tooltip left in a capture (build only)
// An id in `in` is a snap id, or stream:<name> for every frame of that stream (an answer streaming in).
//   whole: true                          only a whole value: "$0" never matches inside "$0.50" or "$05"
//   story: '<claim key>'                 a story rule (Scenecast's claims): the build fails if `a` is left in those
// Apostrophes match any form (' ’ &#39; &apos;) and spaces any run of whitespace, so captured text matches.
export const textRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "(?:'|\u2019|&#39;|&apos;)").replace(/ /g, '\\s+');
// A whole value: no letter, digit or $ against it, and no more digits after a point or comma.
export const wholeRe = t => `(?<![\\w$.,])${textRe(t)}(?![\\w]|[.,]\\d)`;
export const editSig = e => JSON.stringify([e.remove || null, e.replace || null, e.dropTooltip || null, e.in || null, ...(e.whole ? [true] : [])]);
export function compileEdits(edits) {
  return (edits || []).filter(e => e.remove || e.replace).map(e => ({
    ...e, n: 0, sig: editSig(e), what: e.remove || e.replace[0], to: e.remove ? '' : e.replace[1],
    re: new RegExp(e.remove ? textRe(e.remove) + '\\s?' : e.whole ? wholeRe(e.replace[0]) : textRe(e.replace[0]), 'g'),
  }));
}
// Applies the edits that apply to a capture (id: a snap id, or null for stream frames and hover data).
export function applyEdits(text, compiled, id = null) {
  for (const e of compiled) {
    if (e.in && !(id && e.in.includes(id))) continue;
    text = text.replace(e.re, () => { e.n++; return e.to; });
  }
  return text;
}
// Every string in a JSON value (hover data holds HTML in strings).
export function applyEditsJson(value, compiled) {
  const walk = v => typeof v === 'string' ? applyEdits(v, compiled) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return walk(value);
}
