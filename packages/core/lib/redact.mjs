// Redaction that can't be undone: what the presenter marked as sensitive, in the demo's redact.json (never in the
// bundle or an export):
//   { "version": 1,
//     "text":     [{ "from": "Contoso 4471", "as": "shape" | "block" }],
//     "elements": [{ "snap": "chat-start", "selector": "button[aria-label=\"Projects\"]", "nth": 0, "w": 80, "h": 24,
//                    "d": "inline-block", "texts": ["Projects"] }],
//     "regions":  [{ "snap": "chat-start", "rect": { x, y, w, h }, "elements": [ …as above… ], "texts": [...],
//                    "images": [{ "src": "/assets/x.png", "x": 0, "y": 0, "w": 16, "h": 16 }] }] }
// The build (capture/process.mjs) swaps each text, where it's written, for neutral text of the same shape (letters
// for letters, digits for digits, case and punctuation kept: shape()), or a solid block; replaces each marked element
// with a solid block of the same size, its content and attributes gone; and the Rust half (stuntdouble-build
// redact.rs) paints the regions' image pixels solid, swaps every other form of each text (any case, entities,
// URL-encoded, JSON-escaped) in every built file, and fails the build if any form is left. No blur, no overlay: what
// was there is gone.
import { readFileSync, existsSync, statSync, readdirSync, appendFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { overrides } from './text-rules.mjs';
import { writeJsonAtomic } from './overrides.mjs';

export const REDACT_JSON = 'redact.json';
export const MIN_LEN = 3;

export function readRedact(dir) {
  const f = join(dir, REDACT_JSON);
  if (!existsSync(f)) return { version: 1, text: [], elements: [], regions: [] };
  const v = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  return { version: 1, ...v, text: v.text || [], elements: v.elements || [], regions: v.regions || [] };
}
// redact.json holds the originals: whatever writes it makes sure the demo's .gitignore keeps it out (a demo made before
// the template listed it too).
export function ignoreRedact(dir) {
  const f = join(dir, '.gitignore'), t = existsSync(f) ? readFileSync(f, 'utf8') : '';
  if (t.split(/\r?\n/).some(l => ['redact.json', '/redact.json'].includes(l.trim()))) return;
  appendFileSync(f, `${t && !t.endsWith('\n') ? '\n' : ''}# What was redacted (it holds the originals): kept on this computer only.\n${REDACT_JSON}\n`);
}
export const writeRedact = (dir, v) => (ignoreRedact(dir), writeJsonAtomic(join(dir, REDACT_JSON), { version: 1, text: v.text || [], elements: v.elements || [], regions: v.regions || [] }));

// Problems with a redact.json (the editor's server checks before it writes).
export function checkRedact(v) {
  const bad = [];
  if (!v || typeof v !== 'object') return ['redact.json must be an object'];
  for (const t of v.text || []) if (typeof t.from !== 'string' || t.from.trim().length < MIN_LEN) bad.push(`text marks need at least ${MIN_LEN} characters`);
  for (const e of [...(v.elements || []), ...(v.regions || []).flatMap(r => r.elements || [])]) if (typeof e.snap !== 'string' || typeof e.selector !== 'string') bad.push('an element mark needs snap and selector');
  for (const r of v.regions || []) for (const i of r.images || []) if (!/^\/assets\/[^/\\:]+$/.test(String(i.src || '').split(/[?#]/)[0])) bad.push('a region image must be one of the replica\'s /assets/');
  return [...new Set(bad)];
}

// Adds a text mark; false if it's already there.
export function addText(dir, from, as) {
  from = String(from || '').trim();
  if (from.length < MIN_LEN) throw new Error(`pick at least ${MIN_LEN} characters to redact`);
  const v = readRedact(dir);
  if (v.text.some(t => t.from === from)) return false;
  v.text.push(as === 'block' ? { from, as: 'block' } : { from });
  writeRedact(dir, v);
  return true;
}

// Every original text, once each, longest first.
export function originals(v) {
  const all = [...(v.text || []).map(t => t.from), ...(v.elements || []).flatMap(e => e.texts || []), ...(v.regions || []).flatMap(r => [...(r.texts || []), ...(r.elements || []).flatMap(e => e.texts || [])])]
    .map(t => String(t).trim()).filter(t => [...t].length >= MIN_LEN);
  const seen = new Set();
  return all.sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).filter(t => { const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Neutral text of the same shape; the same original always gives the same text, never the original. The same
// function as shape() in crates/stuntdouble-build/src/redact.rs (both test "Contoso 4471" → "Vefewof 4863").
const CONS = 'bcdfghjklmnprstvwz', VOW = 'aeiou';
function shapeWith(s, seed) {
  let out = '', w = 0;
  [...s].forEach((ch, i) => {
    const b = (seed[i % 32] + ((Math.floor(i / 32) * 7) & 255)) & 255;
    if (/[0-9]/.test(ch)) { w = 0; out += String(b % 10); }
    else if (/\p{L}/u.test(ch)) { const set = w % 2 === 0 ? CONS : VOW, c = set[b % set.length]; out += ch !== ch.toLowerCase() ? c.toUpperCase() : c; w++; }
    else { w = 0; out += ch; }
  });
  return out;
}
export function shape(s) {
  let seed = createHash('sha256').update(s, 'utf8').digest();
  for (let k = 0; k < 8; k++) {
    const out = shapeWith(s, seed);
    if (out.toLowerCase() !== s.toLowerCase()) return out;
    seed = createHash('sha256').update(seed).digest();
  }
  return [...s].map(() => '#').join('');
}
// Neutral text of the same shape for a value a scrub found (a token, a GUID, an email, a signed URL's parameter):
// digits stay digits, letters letters in their case, a hex value hex, everything else (dots, dashes, @, %HH) as it
// is; the same value always gives the same text, and its last letters and digits are a check so isNeutral() knows it
// again. Never a visible marker. The same function as neutral() in crates/stuntdouble-build/src/redact.rs (both
// test "seth@example.com" → "vdkv@hjtiyyz.zbw").
const HEXA = '0123456789abcdef', DIG = '0123456789', UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', LOW = 'abcdefghijklmnopqrstuvwxyz';
const sha = (...parts) => { const h = createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
function classesOf(chars) {
  const c = chars.map(ch => /^[0-9]$/.test(ch) ? 'd' : /^[A-Z]$/.test(ch) ? 'u' : /^[a-z]$/.test(ch) || (ch.codePointAt(0) > 127 && /\p{Alphabetic}/u.test(ch)) ? 'l' : 'k');
  for (let i = 0; i + 2 < chars.length; i++) if (chars[i] === '%' && /^[0-9a-f]$/i.test(chars[i + 1]) && /^[0-9a-f]$/i.test(chars[i + 2])) { c[i + 1] = 'k'; c[i + 2] = 'k'; }
  return c;
}
const alpha = c => c === 'd' ? DIG : c === 'u' ? UP : LOW;
function hexCase(chars, cls) {
  const a = chars.filter((_, i) => cls[i] !== 'k');
  if (a.length < 8 || !a.every(c => /^[0-9a-fA-F]$/.test(c))) return null;
  return a.some(c => /[A-F]/.test(c)) && !a.some(c => /[a-f]/.test(c)) ? 'up' : 'low';
}
const checkLen = n => n >= 16 ? 6 : n >= 8 ? 4 : n >= 4 ? 2 : 0;
const checkDigest = (chars, cls, pos) => sha('scenecast-neutral-check\0', chars.map((c, i) => cls[i] === 'k' ? '' : pos.includes(i) ? '*' : c).join(''));
const pick = (set, b, up) => { const c = set[b % set.length]; return up ? c.toUpperCase() : c; };
export function isNeutral(s) {
  const chars = [...String(s)], cls = classesOf(chars), alnum = chars.map((_, i) => i).filter(i => cls[i] !== 'k'), k = checkLen(alnum.length);
  if (!k) return false;
  const check = alnum.slice(alnum.length - k), d = checkDigest(chars, cls, check), hx = hexCase(chars, cls);
  return check.every((i, t) => pick(alpha(cls[i]), d[t], false) === chars[i]) || (hx !== null && check.every((i, t) => pick(HEXA, d[t], hx === 'up') === chars[i]));
}
export function neutral(s) {
  s = String(s);
  if (isNeutral(s)) return s;
  const chars = [...s], cls = classesOf(chars), hx = hexCase(chars, cls), alnum = chars.map((_, i) => i).filter(i => cls[i] !== 'k'), k = checkLen(alnum.length);
  let seed = sha('scenecast-neutral-v1\0', s);
  for (let r = 0; r < 8; r++) {
    let stream = Buffer.alloc(0), block = seed;
    while (stream.length < alnum.length) { stream = Buffer.concat([stream, block]); block = sha(block); }
    const out = chars.slice();
    alnum.forEach((i, j) => { out[i] = hx ? pick(HEXA, stream[j], hx === 'up') : pick(alpha(cls[i]), stream[j], false); });
    const check = alnum.slice(alnum.length - k), d = checkDigest(out, cls, check);
    check.forEach((i, t) => { out[i] = hx ? pick(HEXA, d[t], hx === 'up') : pick(alpha(cls[i]), d[t], false); });
    const o = out.join('');
    if (o.toLowerCase() !== s.toLowerCase()) return o;
    seed = sha(seed);
  }
  return chars.map((c, i) => cls[i] === 'k' ? c : '0').join('');
}
// A redaction marker ("[REDACTED]", "<redacted>", "%5Bredacted%5D", …): never in a replica, where a hover shows it.
export const MARKER = /(?:\[|%5b|<|&lt;|&#0*60;|\(|\{|\*\*\*)\s*redacted\s*(?:\]|%5d|>|&gt;|&#0*62;|\)|\}|\*\*\*)/gi;

// A mark in a report: first character, length, hash; never the text.
export const label = s => `${[...s][0] || '?'}… (${[...s].length} chars, #${createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 8)})`;

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const htmlEsc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: '\u00a0' };
const unent = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e] ?? m));
const inCase = (m, to) => { const L = [...m].filter(c => /\p{L}/u.test(c)); return L.length > 1 && L.every(c => c === c.toUpperCase() && c !== c.toLowerCase()) ? to.toUpperCase() : L.length > 1 && L.every(c => c === c.toLowerCase() && c !== c.toUpperCase()) ? to.toLowerCase() : to; };
const BLOCK_STYLE = 'background:#1b1b1b;color:transparent;border-radius:2px;user-select:none';
const OPEN = '\uE000', CLOSE = '\uE001';
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
// Elements whose look comes from something other than their children: a block in their place is a <span>.
const REPLACED = /^(img|svg|canvas|video|audio|picture|iframe|object|embed|input|textarea|select)$/i;

// A compound selector (tag, #id, .class, [attr], [attr="value"]) against one start tag.
function parseSelector(sel) {
  const m = /^([a-zA-Z][\w-]*|\*)?((?:#[\w-]+|\.[\w-]+|\[[^\]]+\])*)$/.exec(String(sel).trim());
  if (!m) return null;
  const parts = (m[2].match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]/g) || []).map(p => {
    if (p[0] === '#') return { attr: 'id', op: '=', v: p.slice(1) };
    if (p[0] === '.') return { attr: 'class', op: '~=', v: p.slice(1) };
    const a = /^\[\s*([\w:-]+)\s*(?:([*^$~]?=)\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\]\s]*)))?\s*\]$/.exec(p);
    if (!a) return { bad: true };
    return { attr: a[1].toLowerCase(), op: a[2] || null, v: (a[3] ?? a[4] ?? a[5] ?? '').replace(/\\(.)/g, '$1') };
  });
  if (parts.some(p => p.bad)) return null;
  return { tag: m[1] && m[1] !== '*' ? m[1].toLowerCase() : null, parts };
}
function attrsOf(tag) {
  const out = {};
  for (const m of tag.matchAll(/\s([^\s="'<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) out[m[1].toLowerCase()] = unent(m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}
// swap: the text pass, for a selector written before it ran (aria-label="Projects" once "Projects" is redacted).
function matches(tag, name, s, swap) {
  if (s.tag && name !== s.tag) return false;
  const a = attrsOf(tag);
  return s.parts.every(p => {
    const v = a[p.attr];
    if (v === undefined) return false;
    if (!p.op) return true;
    return [...new Set([p.v, swap ? swap(p.v) : p.v])].some(w => {
      if (p.op === '=') return v === w;
      if (p.op === '~=') return v.split(/\s+/).includes(w);
      if (p.op === '^=') return v.startsWith(w);
      if (p.op === '$=') return v.endsWith(w);
      return v.includes(w);
    });
  });
}
// Start tags in markup, outside comments, <script>, <style> and <textarea> contents.
function* startTags(html) {
  const re = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<([a-zA-Z][\w-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  for (let m; (m = re.exec(html));) {
    if (m[0].startsWith('<!--')) continue;
    const name = (m[1] || m[2]).toLowerCase();
    yield { at: m.index, tag: m[1] ? m[0].slice(0, m[0].indexOf('>') + 1) : m[0], name };
  }
}
function endOf(html, at, tag, name, elementEnd) {
  if (VOID.test(name) || /\/>$/.test(tag)) return at + tag.length;
  try { return elementEnd(html, at); } catch (e) { return at + tag.length; }
}
const px = v => Number.isFinite(+v) && +v > 0 ? `${Math.round(+v * 100) / 100}px` : null;
// The block in an element's place: the same tag (a <span> for an image, a field or a frame), its class (which sets
// its margins and place in the layout) and nothing else of it; the size it had, solid, empty.
function blockFor(tag, name, mark) {
  const a = attrsOf(tag), out = REPLACED.test(name) || VOID.test(name) ? 'span' : name;
  const w = px(mark.w), h = px(mark.h);
  const d = mark.d && /^[a-z-]+$/.test(mark.d) && mark.d !== 'none' ? (mark.d === 'inline' ? 'inline-block' : mark.d) : 'inline-block';
  const style = [`display:${d}`, 'box-sizing:border-box', ...(w ? [`width:${w}!important`, `min-width:${w}!important`, `max-width:${w}!important`] : []), ...(h ? [`height:${h}!important`, `min-height:${h}!important`, `max-height:${h}!important`] : []), 'padding:0!important', 'border:0!important', 'background:#1b1b1b!important', 'background-image:none!important', 'border-radius:2px', 'overflow:hidden', 'vertical-align:middle'].join(';');
  const cls = a.class ? ` class="${htmlEsc(a.class)}"` : '';
  return `<${out}${cls} data-sc-redacted="" aria-hidden="true" style="${style}"></${out}>`;
}

// Element marks on one page's markup: each found by its selector (the nth match) and replaced by its block. Returns
// { html, done: [marks found], missing: [marks not found] }.
export function redactElements(html, marks, { elementEnd, swap }) {
  const done = [], missing = [];
  for (const mark of marks) {
    const s = parseSelector(mark.selector);
    if (!s) { missing.push(mark); continue; }
    let n = 0, hit = null;
    for (const t of startTags(html)) if (matches(t.tag, t.name, s, swap) && n++ === (mark.nth || 0)) { hit = t; break; }
    if (!hit) { missing.push(mark); continue; }
    html = html.slice(0, hit.at) + blockFor(hit.tag, hit.name, mark) + html.slice(endOf(html, hit.at, hit.tag, hit.name, elementEnd));
    done.push(mark);
  }
  return { html, done, missing };
}

// The text pass: one per build. html(markup, ctx, { partial }) for pages, frames and parts (partial: a streamed frame
// cut mid-word); plain(text) for text outside markup (a hover's anchor text, a page's title).
export function redactor(v, { elementEnd }) {
  const list = originals(v);
  const block = new Set((v.text || []).filter(t => t.as === 'block').map(t => t.from.trim().toLowerCase()));
  const to = new Map(list.map(o => [o, shape(o)]));
  // Across tags and quote forms, as the text rules match ("Contoso <b>4471</b>"): visible text.
  const R = overrides(list.map(o => ({ id: 'redact', text: [o, block.has(o.toLowerCase()) ? OPEN + to.get(o) + CLOSE : to.get(o)], word: true, optional: true, check: false })), { elementEnd });
  // Then any case, as written or HTML-escaped, anywhere in the markup (attributes, styles, URLs).
  // Whole words only, any case (Unicode: "JÜRGEN" too), never in CSS code or class names (protectedZones).
  const forms = list.flatMap(o => [[o, to.get(o)], [htmlEsc(o), htmlEsc(to.get(o))], [encodeURIComponent(o), encodeURIComponent(to.get(o))]]).filter(([a], i, all) => all.findIndex(x => x[0] === a) === i);
  const W = /[\p{L}\p{N}]/u;
  const re = forms.length ? new RegExp(forms.map(([a]) => (W.test(a[0]) ? '(?<![\\p{L}\\p{N}])' : '') + esc(a) + (W.test(a.at(-1)) ? '(?![\\p{L}\\p{N}])' : '')).join('|'), 'giu') : null;
  const swap = (s, css = false) => {
    if (!re) return s;
    const zones = protectedZones(s, css);
    return s.replace(re, (m, at) => { if (inZone(zones, at, at + m.length)) return m; const f = forms.find(([a]) => a.toLowerCase() === m.toLowerCase()); return f ? inCase(m, f[1]) : m; });
  };
  const blocks = s => s.includes(OPEN) ? s.replace(/\uE000([^\uE001]*)\uE001/g, (m, t) => `<span data-sc-redacted="text" style="${BLOCK_STYLE}">${t}</span>`).replace(/[\uE000\uE001]/g, '') : s;
  // A streamed frame cut inside a mark: the start of it at the end of a text node goes to the start of its shape.
  function cut(s) {
    for (const o of list) {
      const min = Math.min(3, [...o].length - 1);
      for (let L = o.length - 1; L >= min; L--) {
        const pre = o.slice(0, L), r = new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(htmlEsc(pre))})(?=<|$)`, 'giu');
        s = s.replace(r, (m, b, p) => b + inCase(p, htmlEsc(to.get(o).slice(0, L))));
      }
    }
    return s;
  }
  return {
    list,
    html(s, ctx = '', { partial = false } = {}) {
      if (!list.length) return s;
      s = blocks(R.html(s, ctx, { partial }));
      s = swap(s);
      return partial ? cut(s) : s;
    },
    plain(s) { if (!list.length || typeof s !== 'string') return s; return swap(R.plain(s, '').replace(/[\uE000\uE001]/g, '')); },
  };
}

// ---- the check -----------------------------------------------------------------------------------------------------
// Every place any form of a mark, or a redaction marker ("[REDACTED]"), is in the given folders or files: as written in any case, HTML-escaped, URL-encoded,
// JSON-escaped, and its base64 (the same forms as the Rust check, crates/stuntdouble-build/src/redact.rs, which the
// build and every export run). [{ file, offset, mark: label, form }]: never the text.
const lowerAscii = buf => { const b = Buffer.from(buf); for (let i = 0; i < b.length; i++) if (b[i] >= 65 && b[i] <= 90) b[i] += 32; return b; };
const jsonAscii = s => [...JSON.stringify(s).slice(1, -1)].map(c => c.codePointAt(0) > 127 ? c.split('').map(u => '\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join('') : c === '/' ? '\\/' : c).join('');
// Where a mark is never swapped or looked for: CSS code (property names, values, selectors: "Max" must not touch
// max-width) and class names; CSS strings and url(…) are text like any other. css: the whole text is CSS. The same as
// protected() in crates/stuntdouble-build/src/redact.rs. [start, end) pairs, in the text's own offsets.
export function protectedZones(text, css = false) {
  const out = [];
  const code = (t, base) => {
    let i = 0, from = 0;
    while (i < t.length) {
      const c = t[i];
      if (c === '"' || c === "'") {
        out.push([base + from, base + i + 1]);
        let j = i + 1; while (j < t.length && t[j] !== c) j += t[j] === '\\' ? 2 : 1;
        i = Math.min(j, t.length); from = i; i++; continue;
      }
      if (t.slice(i, i + 4).toLowerCase() === 'url(') {
        out.push([base + from, base + i + 4]);
        let j = i + 4; while (t[j] === ' ') j++;
        if (t[j] === '"' || t[j] === "'") { i = j; from = j; continue; }
        while (j < t.length && t[j] !== ')') j++;
        i = j; from = j; continue;
      }
      i++;
    }
    out.push([base + from, base + t.length]);
  };
  if (css) { code(text, 0); return out; }
  const low = text.toLowerCase();
  for (let at = 0, p; (p = low.indexOf('<style', at)) >= 0;) {
    const gt = low.indexOf('>', p); if (gt < 0) break;
    const body = gt + 1, e = low.indexOf('</style', body), end = e < 0 ? low.length : e;
    code(text.slice(body, end), body); at = Math.max(end, body); if (at >= low.length) break;
  }
  for (const attr of [' style="', ' class="', " style='", " class='"]) {
    const q = attr.at(-1);
    for (let at = 0, p; (p = low.indexOf(attr, at)) >= 0;) {
      const v = p + attr.length, e = low.indexOf(q, v), end = e < 0 ? low.length : e;
      if (attr.includes('class')) out.push([v, end]); else code(text.slice(v, end), v);
      at = end;
    }
  }
  return out;
}
const inZone = (zones, s, e) => zones.some(([a, b]) => s < b && e > a);

function forms(o) {
  const url = encodeURIComponent(o);
  return [o, htmlEsc(o), htmlEsc(o).replace(/&#39;/g, '&#x27;'), htmlEsc(o).replace(/&#39;/g, '&apos;'), url, url.replace(/%20/g, '+'), url.replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'), JSON.stringify(o).slice(1, -1), jsonAscii(o), o.replace(/ /g, '\u00a0')];
}
function base64Cores(s) {
  const out = new Set(), bytes = Buffer.from(s, 'utf8');
  for (let pad = 0; pad < 3; pad++) {
    const buf = Buffer.concat([Buffer.alloc(pad), bytes]), tail = (pad + bytes.length) % 3;
    for (const enc of [buf.toString('base64'), buf.toString('base64url')]) {
      const e = enc.replace(/=+$/, ''), start = pad ? 4 : 0, end = e.length - (tail ? tail + 1 : 0);
      if (end > start + 5) out.add(e.slice(start, end));
    }
  }
  return [...out];
}
export function findLeaks(roots, list) {
  const W = /[\p{L}\p{N}]/u;
  // As marked, all small and all capitals (an ASCII fold doesn't reach "Ü"), each in every encoding; whole words.
  const needles = list.flatMap(o => [
    ...[...new Map([o, o.toLowerCase(), o.toUpperCase()].flatMap(forms).map(f => [f.toLowerCase(), f])).values()].map(f => ({ o, find: lowerAscii(Buffer.from(f, 'utf8')), fold: true, word: [W.test(f[0]), W.test(f.at(-1))] })),
    ...[...new Set([o, o.toLowerCase(), o.toUpperCase()].flatMap(base64Cores))].map(f => ({ o, find: Buffer.from(f), fold: false })),
  ]);
  const out = [];
  const scan = (name, bytes) => {
    const text = bytes.toString('latin1');
    for (const m of text.matchAll(MARKER)) out.push({ file: name, offset: m.index, mark: 'a redaction marker', form: 'marker' });
    const low = lowerAscii(bytes), zones = protectedZones(text, /\.css$/i.test(name));
    const wordAt = (i, e, [a, b]) => !(a && W.test([...bytes.subarray(Math.max(0, i - 4), i).toString('utf8')].at(-1) || '')) && !(b && W.test([...bytes.subarray(e, e + 4).toString('utf8')][0] || ''));
    for (const n of needles) {
      const hay = n.fold ? low : bytes;
      for (let i = hay.indexOf(n.find); i >= 0; i = hay.indexOf(n.find, i + n.find.length)) {
        if (n.fold && (!wordAt(i, i + n.find.length, n.word) || inZone(zones, i, i + n.find.length))) continue;
        out.push({ file: name, offset: i, mark: label(n.o), form: n.fold ? 'text' : 'base64' });
      }
    }
  };
  const walk = (p, name) => {
    let st; try { st = statSync(p); } catch (e) { return; }
    if (st.isDirectory()) { for (const f of readdirSync(p).sort()) walk(join(p, f), name + '/' + f); }
    else scan(name, readFileSync(p));
  };
  for (const r of roots) walk(r, basename(r));
  return out;
}
