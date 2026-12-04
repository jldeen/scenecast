// Composition: puts a part captured on one real page into another real page. Used once: prompt 2's card. Today's
// product shows "Save skill" there; the real "Copy file" approval card (Cancel / Approve) from Nov 13's takes was
// captured from a throwaway task (Nov 14) and replaces it. Only the CSS rules that the part's classes need, and
// that the page doesn't already have, go with it.

// Start and end offsets of the element whose start tag begins at `start` (same-name tags are balanced).
export function elementEnd(html, start) {
  const tag = /^<([a-zA-Z0-9-]+)/.exec(html.slice(start))[1];
  const re = new RegExp(`<(/?)${tag}\\b`, 'g');
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.indexOf('>', m.index) + 1;
  }
  throw new Error('unbalanced ' + tag);
}
// The innermost <tag> element that contains offset `at`.
export function around(html, at, tag) {
  let s = html.lastIndexOf('<' + tag, at);
  while (s >= 0) {
    if (/^<[a-zA-Z0-9-]+[\s>]/.test(html.slice(s, s + tag.length + 2)) && elementEnd(html, s) > at) return [s, elementEnd(html, s)];
    s = html.lastIndexOf('<' + tag, s - 1);
  }
  return null;
}
// Top-level CSS blocks (rules and at-rules with their bodies). Escapes in selectors (Tailwind's
// `.after\:content-\[\'\'\]`) and comments don't open or close anything.
function blocks(css) {
  const out = []; let depth = 0, start = 0, q = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '\\') { i++; continue; }
    // A comment between rules is left out; one inside a selector stays in it (`.a /* x */ .b` is still `.a … .b`).
    if (c === '/' && css[i + 1] === '*') { const between = !depth && !css.slice(start, i).trim(); const e = css.indexOf('*/', i + 2); i = e < 0 ? css.length : e + 1; if (between) start = i + 1; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { out.push(css.slice(start, i + 1).trim()); start = i + 1; } }
    // A statement (`@import …;`, `@layer a, b;`) ends at its semicolon.
    else if (c === ';' && !depth) start = i + 1;
  }
  return out;
}
const classesOf = html => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/).filter(Boolean)));
// Escaped names (`.hover\:bg-muted`, `.px-2\.5`) are compared unescaped.
const uses = (selector, classes) => [...selector.matchAll(/\.((?:[A-Za-z0-9_-]|\\.)+)/g)].some(m => classes.has(m[1].replace(/\\(.)/g, '$1')));
// Every rule in a block, with the at-rules around it (`@layer utilities `, `@supports … `): Tailwind nests them.
function leaves(b, wrappers, out) {
  const head = b.slice(0, b.indexOf('{'));
  if (/^@(media|supports|layer|container)/.test(head)) { for (const x of blocks(b.slice(b.indexOf('{') + 1, -1))) leaves(x, [...wrappers, head], out); }
  else if (!head.startsWith('@')) out(wrappers, b);
}
// CSS from `sourceHtml` that `partHtml` needs and `targetHtml` lacks. A rule counts as there when the target has it in
// the same at-rules: added again later in its layer, it would win over the target's own later ones (Tailwind's `md:`
// and `hover:` variants come after the plain utility).
export function cssFor(partHtml, sourceHtml, targetHtml) {
  const classes = classesOf(partHtml);
  const key = (w, r) => w.join('\u0001') + '\u0002' + r;
  const have = new Set();
  for (const m of targetHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) for (const b of blocks(m[1])) {
    if (/^@keyframes/.test(b)) have.add(key([], b)); else leaves(b, [], (w, r) => have.add(key(w, r)));
  }
  const keep = [], seen = new Set(), frames = new Set();
  for (const m of sourceHtml.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) for (const b of blocks(m[1])) {
    if (/^@keyframes/.test(b)) { frames.add(b); continue; }
    leaves(b, [], (w, r) => { const k = key(w, r); if (uses(r.slice(0, r.indexOf('{')), classes) && !have.has(k) && !seen.has(k)) { seen.add(k); keep.push([w, r]); } });
  }
  // Back in their at-rules, the ones in the same at-rules one after another under one copy of them.
  const out = [];
  for (let i = 0; i < keep.length;) {
    let j = i; while (j < keep.length && keep[j][0].join('\u0001') === keep[i][0].join('\u0001')) j++;
    out.push(keep[i][0].reduceRight((t, w) => `${w}{${t}}`, keep.slice(i, j).map(x => x[1]).join('\n')));
    i = j;
  }
  const text = out.join('\n');
  for (const k of frames) { const name = /^@keyframes\s+([^\s{]+)/.exec(k)[1]; if (text.includes(name) && !have.has(key([], k))) out.push(k); }
  return out.join('\n');
}
// The CSS every one of `htmls` has (each rule in the same at-rules, and keyframes), as one <style>: the target for CSS
// that goes into all of them (an app's hovers and clicks go into every screen of the app), so a rule one screen has
// and another lacks is still added.
export function commonStyles(htmls) {
  const key = (w, r) => w.join('\u0001') + '\u0002' + r;
  let common = null;
  for (const html of htmls) {
    const here = new Map();
    for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) for (const b of blocks(m[1])) {
      if (/^@keyframes/.test(b)) here.set(key([], b), [[], b]); else leaves(b, [], (w, r) => here.set(key(w, r), [w, r]));
    }
    if (common) for (const k of common.keys()) { if (!here.has(k)) common.delete(k); } else common = here;
  }
  return '<style>' + [...(common || new Map()).values()].map(([w, r]) => w.reduceRight((t, h) => `${h}{${t}}`, r)).join('\n') + '</style>';
}
// Applies one compose step to a page or a streamed frame. Returns the new html, or null if the anchor isn't there.
export function compose(html, step, part, partCss) {
  const at = html.indexOf(step.anchor);
  if (at < 0) return null;
  const r = around(html, at, step.tag);
  if (!r) throw new Error('compose: no <' + step.tag + '> around ' + step.anchor);
  let out = html.slice(0, r[0]) + part + html.slice(r[1]);
  if (partCss && out.includes('</head>')) out = out.replace('</head>', `<style data-d1-compose="">${partCss.replace(/<\/style/gi, '<\\/style')}</style></head>`);
  return out;
}

// Fluent v8 (merge-styles) names classes by load order (root-236, navItem-288), so the same name means different
// styles in two captures of one app. A variant capture's own names get a prefix, in its markup and its CSS alike.
const MERGE_STYLES = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
export function isolateClasses(html, prefix = 'd1v-') {
  html = html.replace(/class="([^"]*)"/g, (m, v) => 'class="' + v.split(/(\s+)/).map(t => MERGE_STYLES.test(t) ? prefix + t : t).join('') + '"');
  return html.replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/g, (m, a, css, b) => a + css.replace(/\.([A-Za-z][A-Za-z0-9]*-\d+)(?![\w-])/g, '.' + prefix + '$1') + b);
}
// The element at a start-tag offset, and its ancestors (offsets of their start tags), via a small tag-stack scan.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
export function ancestorsAt(html, at) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>|<style[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->/g;
  let m;
  while ((m = re.exec(html)) && m.index <= at) {
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) { while (stack.length && stack.pop().tag !== tag); continue; }
    if (m.index === at) return stack.map(s => s.start);
    if (!VOID.has(tag) && !m[3]) stack.push({ tag, start: m.index });
  }
  return stack.map(s => s.start);
}
// A table or grid cell's scroll isn't kept: only a script or focus scrolls a cell (a person can't), and a capture's
// automated click scrolls the clicked link's cell to show all of it (Playwright's scroll into view), where the
// presenter's click doesn't: the replica's link then jumped left past its padding on the click.
const CELL_TAG = /<(?:td|th)(?=[\s>])[^>]*>|<[a-z][\w-]*\s[^>]*?\brole="(?:gridcell|cell|columnheader|rowheader)"[^>]*>/gi;
export function unscrollCells(html) {
  if (!html.includes('data-d1-scroll')) return html;
  return html.replace(CELL_TAG, t => t.includes('data-d1-scroll') ? t.replace(/\sdata-d1-scroll="[^"]*"/, '') : t);
}
// Fela (Teams' older Stardust components) names its atomic classes in the order a page first uses them: `.dg` is
// `position: relative` in one page load and `display: inline-block` in another. A hover or click part, its CSS and
// the replica's screen each come from a load of their own, so the part's Fela classes and their rules get the
// part's prefix: added to the screen, the click audit's `.dg` restyled every `.dg` on it (Teams' composer fell
// apart on "Attach files"). A name some other stylesheet also uses (`ck`, CKEditor's) stays on the element too.
const selectors = css => [...css.matchAll(/([^{}]*)\{/g)].map(m => m[1]).join('\n');
const FELA_STYLE = /(<style[^>]*\sdata-fela-type="[^"]*"[^>]*>)([\s\S]*?)(<\/style>)/g;
export function felaNames(sourceHtml) {
  const fela = new Set(), other = new Set();
  const names = css => [...css.matchAll(/\.((?:[A-Za-z0-9_-]|\\.)+)/g)].map(m => m[1].replace(/\\(.)/g, '$1'));
  // Its own names are a few lowercase letters; a component's class in its rules (`.he .ui-icon__filled`) isn't one.
  for (const m of sourceHtml.matchAll(/(<style[^>]*>)([\s\S]*?)<\/style>/g)) for (const n of names(selectors(m[2]))) (/\sdata-fela-type="/.test(m[1]) && /^[a-z]{1,4}$/.test(n) ? fela : other).add(n);
  return { fela, other };
}
export function isolateFelaValue(value, names, prefix) {
  if (value == null || !names.fela.size) return value;
  return value.split(/(\s+)/).map(t => names.fela.has(t) ? (names.other.has(t) ? t + ' ' : '') + prefix + t : t).join('');
}
export function isolateFela(html, names, prefix) {
  if (!names.fela.size) return html;
  return html.replace(/class="([^"]*)"/g, (m, v) => 'class="' + isolateFelaValue(v, names, prefix) + '"');
}
export function isolateFelaCss(sourceHtml, names, prefix) {
  if (!names.fela.size) return sourceHtml;
  return sourceHtml.replace(FELA_STYLE, (m, a, css, b) => a + css.replace(/([^{}]*)\{/g, (s, sel) => sel.replace(/\.((?:[A-Za-z0-9_-]|\\.)+)/g, (x, n) => names.fela.has(n.replace(/\\(.)/g, '$1')) ? '.' + prefix + n : x) + '{') + b);
}

// A side state's folder after another take: this take wrote its records over the first ones, numbered from 0000, and
// any the last take had past them are still there (a screen that took a menu or two fewer), from that take's page
// (Nov–Dec 2026, 7410: a background window's "Network Error" picture left in after a clean take). When the folder has
// records from this take (startedMs: the take's start), those from before it are left out; a folder this take didn't
// touch (a side state recorded on its own) keeps them all. files: [{ name, mtimeMs }] → the names to read.
export function currentTake(files, startedMs) {
  if (!startedMs || !files.some(f => f.mtimeMs >= startedMs)) return files.map(f => f.name);
  return files.filter(f => f.mtimeMs >= startedMs).map(f => f.name);
}
