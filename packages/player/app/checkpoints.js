// Checkpoint replicas (record.mode "checkpoints"): what the player does with the marks the serializer wrote on each
// capture (capture/serialize.js, opts.ids). No guessing from words or other screens:
//   data-sdn="N"        the node a recorded click, key or field names (sdn) is this one, on this screen
//   data-sd-anchor="…"  an overlay a script placed by its control (a menu, a list, a tooltip): kept on its control at
//                       any window size, on the side it opened (or the other, when that has the room), as wide as the
//                       control when it was, and no taller than the room there is
//   data-sd-fit="…"     geometry a script fitted to its container for the window it was captured in (a pan-and-zoom
//                       map's view, a chart drawn at its container's width): fitted again to the container it has
// The math is pure (and tested in checkpoints.test.mjs); placeCheckpoint(doc) applies it to a document after it loads
// or morphs, and again on every resize, scroll and zoom (the shell's layout pass).

// ---- node ids ----------------------------------------------------------------------------------------------------
const sdnOf = el => (el && el.nodeType === 1 ? el.getAttribute('data-sdn') : null);
const parentOf = el => el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
// Every element with that id in a document, its shadow roots included.
export function bySdn(doc, sdn) {
  const sel = `[data-sdn="${String(sdn).replace(/"/g, '')}"]`;
  const hit = doc.querySelector(sel);
  if (hit) return hit;
  const walk = root => { for (const e of root.querySelectorAll('*')) if (e.shadowRoot) { const h = e.shadowRoot.querySelector(sel) || walk(e.shadowRoot); if (h) return h; } return null; };
  return walk(doc);
}
// A recorded control by its id: the node itself, or an ancestor of the event's target, up to 14 levels.
// → the element; null when the screen has that node but this isn't it; undefined when the screen doesn't have it (the
// caller matches by words, as for any recording).
export function sdnUp(target, sdn, doc) {
  const want = String(sdn);
  let el = target && target.nodeType === 1 ? target : target && target.parentElement;
  for (let i = 0; el && i < 14; i++, el = parentOf(el)) if (sdnOf(el) === want) return el;
  return doc && bySdn(doc, want) ? null : undefined;
}

// ---- transforms --------------------------------------------------------------------------------------------------
// A 2D move-and-scale (translate(x, y) scale(s), either order, or matrix(s, 0, 0, s, x, y)) → { tx, ty, s }, or null
// for anything else (a rotation, a skew, two scales).
export function parseTransform(t) {
  t = String(t || '').trim();
  let m = /^matrix\(\s*([-\d.e]+)\s*,\s*0\s*,\s*0\s*,\s*([-\d.e]+)\s*,\s*([-\d.e]+)\s*,\s*([-\d.e]+)\s*\)$/.exec(t);
  if (m && Math.abs(+m[1] - +m[2]) < 1e-6) return { tx: +m[3], ty: +m[4], s: +m[1] };
  let tx = 0, ty = 0, s = 1, scaled = false, order = [];
  const re = /(translate|scale)\(\s*([-\d.e]+)(?:px)?\s*(?:,\s*([-\d.e]+)(?:px)?\s*)?\)/g;
  let rest = t;
  while ((m = re.exec(t))) {
    rest = rest.replace(m[0], '');
    if (m[1] === 'translate') order.push(['t', +m[2], m[3] === undefined ? 0 : +m[3]]);
    else { if (scaled || (m[3] !== undefined && Math.abs(+m[3] - +m[2]) > 1e-6)) return null; scaled = true; order.push(['s', +m[2]]); }
  }
  if (rest.trim() || !order.length) return null;
  // Applied right to left to a point p: translate(x) scale(s) p = s·p + x; scale(s) translate(x) p = s·(p + x).
  for (const op of order.slice().reverse()) {
    if (op[0] === 's') { tx *= op[1]; ty *= op[1]; s *= op[1]; } else { tx += op[1]; ty += op[2]; }
  }
  return { tx, ty, s };
}
// A world fitted to a pane of cw × ch, fitted again to a pane of w × h: the same part of it, scaled by how much the
// pane changed (its shorter way), about the pane's middle.
export function fitWorld(t, cw, ch, w, h) {
  const f = Math.min(w / cw, h / ch);
  const wx = (cw / 2 - t.tx) / t.s, wy = (ch / 2 - t.ty) / t.s, s = t.s * f;
  return { tx: w / 2 - wx * s, ty: h / 2 - wy * s, s };
}

// ---- overlays ----------------------------------------------------------------------------------------------------
// An overlay's place by its control. a: { dx, dy, rdx, tw, th } (from data-sd-anchor: its left and top from the
// control's, its right from the control's right, and the control's size then). trig, pop: { left, top, right, bottom,
// width, height } now. view: { width, height }. → { x, y, maxHeight, width } (maxHeight and width only when they
// change), in the overlay's own coordinates (where its left and top should be).
export function placeOverlay(a, trig, pop, view, margin = 4) {
  const tw = a.tw, th = a.th;
  // As wide as its control when it was (both edges lined up): as wide as it is now.
  const sameWidth = Math.abs(a.dx) < 2 && Math.abs(a.rdx) < 2;
  const width = sameWidth && Math.abs(trig.width - pop.width) > 0.5 ? trig.width : undefined;
  const pw = width === undefined ? pop.width : width;
  let x = Math.abs(a.rdx) < Math.abs(a.dx) ? trig.right + a.rdx - pw : trig.left + a.dx;
  if (pw < view.width) x = Math.max(margin, Math.min(x, view.width - pw - margin));
  // Below or above its control, as it opened; the other side when that has room for it and this side doesn't; never
  // over the control, and no taller than the room on its side.
  const below = a.dy >= th - 2;
  const gap = below ? a.dy - th : -(a.dy + pop.height);
  const roomBelow = view.height - trig.bottom - gap - margin, roomAbove = trig.top - gap - margin;
  let y = below ? trig.bottom + gap : trig.top - gap - pop.height, maxHeight;
  if (y + pop.height > view.height - margin || y < margin) {
    const down = below ? roomBelow >= pop.height || roomBelow >= roomAbove : !(roomAbove >= pop.height || roomAbove >= roomBelow);
    const room = Math.max(80, Math.floor(down ? roomBelow : roomAbove));
    const ph = Math.min(pop.height, room);
    if (pop.height > room) maxHeight = room;
    y = down ? trig.bottom + gap : trig.top - gap - ph;
  }
  return { x, y, ...(maxHeight !== undefined ? { maxHeight } : {}), ...(width !== undefined ? { width } : {}) };
}

// ---- the pass ----------------------------------------------------------------------------------------------------
const num = v => v.split(/\s+/).map(Number);
function fitOne(el) {
  const [cw, ch, kind, up] = el.getAttribute('data-sd-fit').split(/\s+/);
  if (kind === 'world') {
    let c = el; for (let i = 0; c && i < (+up || 1); i++) c = c.parentElement;
    if (!c) return;
    // The capture's own transform: a load or a morph writes it again, so whatever isn't what this pass set is new.
    const now = el.style.transform;
    if (now !== el.__sdSet) el.__sdT = now;
    const t = parseTransform(el.__sdT);
    if (!t) return;
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (Math.abs(w - +cw) < 1 && Math.abs(h - +ch) < 1) { el.style.transform = el.__sdT; el.__sdSet = el.style.transform; return; }
    const n = fitWorld(t, +cw, +ch, w, h);
    el.style.transform = `translate(${n.tx.toFixed(2)}px, ${n.ty.toFixed(2)}px) scale(${n.s.toFixed(5)})`;
    el.__sdSet = el.style.transform;
    return;
  }
  // A chart (svg or canvas) drawn at its container's width: narrower when the container is, keeping its proportions.
  const p = el.parentElement;
  if (!p) return;
  const svg = el.localName === 'svg';
  // Its size and style as captured: a load, or a morph to another screen that reuses the node, writes them again, so
  // a size or style that isn't what this pass set is the capture's. A canvas is as wide as its container was.
  const key = (svg ? `${el.getAttribute('width')} ${el.getAttribute('height')}` : `${el.width} ${el.height}`) + ' ' + el.getAttribute('data-sd-fit');
  if (el.__sdKey !== key || el.getAttribute('style') !== el.__sdSet) {
    if (el.__sdKey !== key && el.__sdVB && el.getAttribute('viewBox') === el.__sdVB) el.removeAttribute('viewBox');
    el.__sdKey = key; el.__sdVB = null;
    el.__sdW = svg ? parseFloat(el.getAttribute('width')) : +cw;
    el.__sdH = svg ? parseFloat(el.getAttribute('height')) : el.width ? +cw * el.height / el.width : 0;
    el.__sdStyle = { width: el.style.width, height: el.style.height };
  }
  const w = p.clientWidth, W = el.__sdW, H = el.__sdH;
  if (!W || !H) return;
  if (w >= W - 1) { el.style.width = el.__sdStyle.width; el.style.height = el.__sdStyle.height; el.__sdSet = el.getAttribute('style'); return; }
  if (svg && !el.getAttribute('viewBox')) { el.__sdVB = `0 0 ${W} ${H}`; el.setAttribute('viewBox', el.__sdVB); }
  el.style.width = `${w}px`; el.style.height = `${(w * H / W).toFixed(1)}px`;
  el.__sdSet = el.getAttribute('style');
}
function anchorOne(el, doc) {
  const [trig, dx, dy, rdx, tw, th] = num(el.getAttribute('data-sd-anchor'));
  const t = bySdn(doc, trig);
  if (!t) return;
  // As captured first (a morph may have written it again: then that's the capture's), then placed.
  if (el.__sdSet === undefined || el.getAttribute('style') !== el.__sdSet) el.__sdOrig = { maxHeight: el.style.maxHeight, overflowY: el.style.overflowY, width: el.style.width, boxSizing: el.style.boxSizing };
  Object.assign(el.style, el.__sdOrig, { translate: '' });
  const tr = t.getBoundingClientRect(), pr = el.getBoundingClientRect();
  if (!tr.width && !tr.height) return;
  const view = { width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight };
  const n = placeOverlay({ dx, dy, rdx, tw, th }, tr, pr, view);
  if (n.width !== undefined) { el.style.boxSizing = 'border-box'; el.style.width = `${n.width}px`; }
  if (n.maxHeight !== undefined) { el.style.maxHeight = `${n.maxHeight}px`; el.style.overflowY = 'auto'; }
  const now = el.getBoundingClientRect();
  const ddx = n.x - now.left, ddy = n.y - now.top;
  if (Math.abs(ddx) > 0.5 || Math.abs(ddy) > 0.5) el.style.translate = `${Math.round(ddx)}px ${Math.round(ddy)}px`;
  el.__sdSet = el.getAttribute('style');
}
export function placeCheckpoint(doc) {
  if (!doc || !doc.documentElement || !doc.querySelector('[data-sdn]')) return;
  for (const el of doc.querySelectorAll('[data-sd-fit]')) { try { fitOne(el); } catch (e) {} }
  for (const el of doc.querySelectorAll('[data-sd-anchor]')) { try { anchorOne(el, doc); } catch (e) {} }
}
