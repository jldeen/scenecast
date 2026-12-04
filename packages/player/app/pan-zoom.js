// Pan and zoom for captured maps (flow.panZoom). A captured map is still: the script that zoomed it on a wheel and
// panned it on a drag isn't in the replica. Each entry names the element whose transform the app changes
// (translate(x, y) scale(k), as React Flow's viewport or a circle pack's layer has it) and the pane that takes the
// wheel and the drag, with the app's own limits and the parts that change with the zoom (labels that show above a
// scale, tiles kept at screen size). Nothing changes until she wheels, drags or presses a zoom button, so a screen
// is exactly its capture until then; a morph to another screen puts the capture's view back.
//
//   { app, frame?, states?: [id…], pane: '<selector>', sel: '<selector>',
//     fit?: 0.96,            // the fitted scale is fit × min(pane size / sel's size); min, max and every `at` are
//                            // × that (the app's "relative zoom"). Without fit they're absolute scales.
//     min: 0.5, max: 3,
//     wheel?: { perPx: 0.0018, maxStep: 0.12 },   // scale change per pixel of wheel, capped per event (exp())
//     drag?: 4,              // pixels before a press becomes a pan (a click under it still clicks)
//     dots?: 18,             // the pane's first background layer is a dot grid that pans and zooms with the map
//     release?: 1.08,        // held rules (`hold`) let go when she zooms out below this
//     buttons?: { in: '<selector>', out: '<selector>', step: 1.25 },
//     reset?: { sel, text? } | [...],  // a control or controls (the "All agents" breadcrumb, Fit map to view) that puts the view back as the screen came,
//                            // once she has wheeled, dragged or zoomed (a screen's own transition for it wins)
//     empty?: { as?: { sel, text? } },  // a click on the map's empty space (not on a bubble or a control): does
//                            // what `as` does on this screen (its recorded "Zoom out"), else puts the view back
//     views?: { <state>: { zoom?, dx?, dy? } },   // that screen comes zoomed by `zoom` around the pane's middle and
//                            // moved by dx, dy (px), with every rule applied (a zoomed-in screen whose labels show and
//                            // whose bottom title fits)
//     counter?: { pow: 0.5, min: 0.9, max: 1.2 },  // {counter} = clamp(rel^pow, min, max) / k
//     rules: [ { sel, at?: 1.5 | [from, to], step?: 0.5, hold?: '<selector>',
//                style?: { prop: template }, swap?: [classesBelow, classesAbove], inert?: true,
//                label?: { attr: 'aria-label', match: '^(.*?) \\(', class: '…' } } ] }
//
// A rule's t is 1 above `at` (a number), or smoothstep over [from, to]; `step` turns it into 0 or 1 at that value;
// no `at`: 1. A rule with `hold` stays at 1 while its selector matched when she started (a bubble she clicked into),
// until she zooms out below `release`. Templates: {a..b} is a to b by t, {a|b} is a below t 0.5 and b from it,
// {k} the scale, {rel} the relative zoom, {counter} as above. An empty value takes the style off.

export const smoothstep = ([from, to], v) => {
  if (to === from) return v >= from ? 1 : 0;
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

export function ruleT(rule, rel, held = false) {
  if (held) return 1;
  if (rule.at === undefined) return 1;
  const t = Array.isArray(rule.at) ? smoothstep(rule.at, rel) : rel >= rule.at ? 1 : 0;
  return rule.step !== undefined ? (t > rule.step ? 1 : 0) : t;
}

const NUM = '(-?[\\d.]+(?:e-?\\d+)?)';
const VIEW_RE = new RegExp(`translate(?:3d)?\\(\\s*${NUM}(?:px)?\\s*,\\s*${NUM}(?:px)?(?:\\s*,\\s*${NUM}(?:px)?)?\\s*\\)\\s*scale\\(\\s*${NUM}`);
// translate(x, y) scale(k) from a style or SVG transform; null when it isn't one.
export function parseView(transform) {
  const m = VIEW_RE.exec(transform || '');
  return m ? { x: +m[1], y: +m[2], k: +m[4] } : null;
}
export const viewTransform = (v, svg = false) => svg ? `translate(${r4(v.x)}, ${r4(v.y)}) scale(${r4(v.k)})` : `translate(${r4(v.x)}px, ${r4(v.y)}px) scale(${r4(v.k)})`;
const r4 = n => Math.round(n * 1e4) / 1e4;

export function fitScale(entry, pane, content) {
  if (!entry.fit) return 1;
  if (!content.w || !content.h || !pane.w || !pane.h) return 1;
  return Math.min(pane.w / content.w, pane.h / content.h) * entry.fit;
}

// A view made for one pane size, for another: the part of the map that showed shows whole, scaled by the smaller of the
// two ratios about the pane's middle, as the app's "Fit map to view" fits the map when its window changes. The fitted
// scale moves with it (fit × the same ratio), so the zoom relative to it, which the rules go by, stays the same.
export function refit(view, from, to) {
  if (!from.w || !from.h || (Math.abs(from.w - to.w) < 1 && Math.abs(from.h - to.h) < 1)) return view;
  const k = view.k * Math.min(to.w / from.w, to.h / from.h);
  const cx = (from.w / 2 - view.x) / view.k, cy = (from.h / 2 - view.y) / view.k;
  return { k, x: to.w / 2 - cx * k, y: to.h / 2 - cy * k };
}

// Zoom by factor around a point in the pane, clamped to the entry's limits (× the fitted scale).
export function zoomAt(view, factor, px, py, entry, fit = 1) {
  const lo = (entry.min ?? 0) * fit, hi = (entry.max ?? Infinity) * fit;
  const k = Math.min(hi, Math.max(lo, view.k * factor));
  const f = k / view.k;
  return { k, x: px - (px - view.x) * f, y: py - (py - view.y) * f };
}

// The factor one wheel event zooms by: line and page deltas are pixels first, as the browser's own zoom does.
export function wheelFactor(e, paneHeight, wheel = {}) {
  const perPx = wheel.perPx ?? 0.0018, maxStep = wheel.maxStep ?? 0.12;
  const px = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? paneHeight : 1);
  return Math.exp(Math.max(-maxStep, Math.min(maxStep, -px * perPx)));
}

export function fill(template, { t = 1, k = 1, rel = 1, counter = 1 } = {}) {
  return String(template).replace(/\{([^{}]*)\}/g, (all, body) => {
    if (body === 'k') return String(r4(k));
    if (body === 'rel') return String(r4(rel));
    if (body === 'counter') return String(r4(counter));
    const range = /^\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)\s*$/.exec(body);
    if (range) return String(r4(+range[1] + (+range[2] - +range[1]) * t));
    const pick = body.split('|');
    if (pick.length === 2) return t < 0.5 ? pick[0] : pick[1];
    return all;
  });
}

export function counterScale(entry, rel, k) {
  const c = entry.counter || {};
  const g = Math.min(c.max ?? Infinity, Math.max(c.min ?? 0, Math.pow(rel, c.pow ?? 0.5)));
  return g / k;
}

// ---- in the replica ---------------------------------------------------------------------------------------------
// The player's side: one per replica. frameKeyOf: which frame a document is (null: the app's own page).
// recorded(app, doc, measure): measure() run with the app laid out at the size its screen was captured at.
export function createPanZoom({ flow, frameKeyOf, note = () => {}, recorded = (app, doc, measure) => measure() }) {
  const entries = (flow.panZoom || []).map((e, i) => ({ ...e, i }));
  const forApp = (app, doc) => entries.filter(e => e.app === app.id && (e.frame || null) === frameKeyOf(doc) && (!e.states || e.states.includes(app.state)));

  // This screen's view of an entry: read from the page the first time, kept until the next morph.
  function stateOf(app, doc, e) {
    const pane = doc.querySelector(e.pane), el = pane && (pane.matches(e.sel) ? pane : pane.querySelector(e.sel) || doc.querySelector(e.sel));
    if (!pane || !el) return null;
    const all = app.pz && app.pz.gen === app.morphGen && app.pz.doc === doc ? app.pz : (app.pz = { gen: app.morphGen, doc, st: new Map() });
    let st = all.st.get(e.i);
    if (st && st.el === el && st.el.isConnected) return st;
    const svg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    const view = parseView(svg ? el.getAttribute('transform') : el.style.transform);
    if (!view) return null;
    const content = { w: el.offsetWidth || (e.size || [])[0], h: el.offsetHeight || (e.size || [])[1] };
    const size = { w: pane.clientWidth, h: pane.clientHeight };
    // The captured view was made for the pane at the captured window's size: here it's fitted to this one.
    // (Or the pane size the transform was last made for, here: a screen read again after a morph.)
    const mine = el.__d1pz && el.__d1pz.tr === (svg ? el.getAttribute('transform') : el.style.transform) ? el.__d1pz.size : null;
    const rec = mine || recorded(app, doc, () => ({ w: pane.clientWidth, h: pane.clientHeight }));
    if (!rec) return null; // the captured window's size isn't known yet: read again once it is
    const fit0 = fitScale(e, rec, content), view1 = refit(view, rec, size), fit = fit0 * (view1.k / view.k);
    st = { el, pane, svg, view: view1, initial: { ...view1 }, fit, content, size, base: { view, size: rec, fit: fit0 }, refitted: view1 !== view, held: (e.rules || []).map(r => !!(r.hold && doc.querySelector(r.hold))), engaged: false };
    // Already right for this pane: what its transform is for, so a resize can refit it from here.
    if (!st.refitted) el.__d1pz = { size, tr: svg ? el.getAttribute('transform') : el.style.transform };
    all.st.set(e.i, st);
    return st;
  }

  function apply(doc, e, st) {
    const { view, fit } = st;
    const rel = view.k / fit;
    if (st.held.some(Boolean) && rel < (e.release ?? 0)) st.held = st.held.map(() => false);
    if (st.svg) st.el.setAttribute('transform', viewTransform(view, true));
    else st.el.style.transform = viewTransform(view);
    // The pane size this transform is for, while it's the one on the element (a morph puts the captured one back).
    st.el.__d1pz = { size: st.size, tr: st.svg ? st.el.getAttribute('transform') : st.el.style.transform };
    if (e.dots) {
      const layer = (v, first) => { const parts = (v || '').split(/,(?![^(]*\))/); parts[0] = first; return parts.join(','); };
      const s = st.pane.style, d = r4(e.dots * view.k);
      s.backgroundSize = layer(s.backgroundSize, `${d}px ${d}px`);
      s.backgroundPosition = layer(s.backgroundPosition, `${r4(view.x)}px ${r4(view.y)}px`);
    }
    const counter = counterScale(e, rel, view.k);
    (e.rules || []).forEach((r, j) => {
      const t = ruleT(r, rel, st.held[j]);
      for (const el of st.pane.querySelectorAll(r.sel)) {
        for (const [p, tpl] of Object.entries(r.style || {})) {
          const v = fill(tpl, { t, k: view.k, rel, counter });
          if (v === '') el.style.removeProperty(p); else if (el.style.getPropertyValue(p) !== v) el.style.setProperty(p, v);
        }
        if (r.swap) {
          const [below, above] = r.swap.map(c => c.split(/\s+/).filter(Boolean));
          el.classList.remove(...(t < 0.5 ? above : below)); el.classList.add(...(t < 0.5 ? below : above));
        }
        if (r.inert) el.toggleAttribute('inert', t <= 0.5);
        if (r.label) {
          const had = [...el.children].find(c => c.hasAttribute('data-d1-pz-label'));
          if (t < 0.5) { if (had) had.remove(); continue; }
          if (had) continue;
          const m = new RegExp(r.label.match || '^(.*)$').exec(el.getAttribute(r.label.attr || 'aria-label') || '');
          const text = m && (m[1] ?? m[0]);
          if (!text) continue;
          const span = doc.createElement('span');
          span.setAttribute('data-d1-pz-label', '');
          if (r.label.class) span.className = r.label.class;
          span.textContent = text.trim();
          el.appendChild(span);
        }
      }
    });
  }

  const inPane = (app, doc, target) => {
    if (!target || !target.closest) return null;
    for (const e of forApp(app, doc)) { const pane = target.closest(e.pane); if (pane) return e; }
    return null;
  };

  function zoom(app, doc, e, factor, px, py) {
    const st = stateOf(app, doc, e); if (!st) return false;
    st.engaged = true;
    st.view = zoomAt(st.view, factor, px, py, e, st.fit);
    apply(doc, e, st);
    return true;
  }

  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const hit1 = (target, m) => { for (let el = target; el && el.matches; el = el.parentElement) if (el.matches(m.sel || '*') && (m.text === undefined || norm(el.innerText) === m.text)) return el; return null; };
  const hits = (target, m) => { for (const x of [].concat(m)) { const el = hit1(target, x); if (el) return el; } return null; };
  const CONTROL = 'button, a[href], [role=button], [role=link], input, select, textarea';
  function resetView(app, doc, e) {
    const st = stateOf(app, doc, e); if (!st || !st.engaged) return false;
    st.view = { ...st.initial }; st.engaged = false;
    apply(doc, e, st);
    return true;
  }
  const emptyAt = (target, e) => !!(e.empty && target && target.closest && target.closest(e.pane) && !target.closest(CONTROL));

  // A screen arriving: with its own view (views) zoomed and moved that way, its rules applied; captured in a window
  // of another size, fitted to this one. Once per screen.
  function arrive(app, doc, e, st) {
    if (st.arrived) return;
    st.arrived = true;
    const v = e.views && e.views[app.state];
    if (!v) { if (st.refitted) try { apply(doc, e, st); } catch (x) { note(x); } return; }
    if (v.zoom) st.view = zoomAt(st.view, v.zoom, st.pane.clientWidth / 2, st.pane.clientHeight / 2, { min: 0, max: Infinity });
    st.view = { ...st.view, x: st.view.x + (v.dx || 0), y: st.view.y + (v.dy || 0) };
    st.initial = { ...st.view }; st.base = { view: { ...st.view }, size: { ...st.size }, fit: st.fit };
    try { apply(doc, e, st); } catch (x) { note(x); }
  }

  return {
    land(app, doc) {
      for (const e of forApp(app, doc)) { const st = stateOf(app, doc, e); if (st) arrive(app, doc, e, st); }
    },
    // The window changed (a display plugged in, the zoom): each map on the screen keeps its relative zoom and the point
    // at its middle, fitted to the pane's new size.
    resize(app, doc) {
      for (const e of forApp(app, doc)) {
        // This screen's view; or, when a morph since dropped it, a transform this made (for the pane size it was
        // made for, kept on the element), read again and refitted.
        const all = app.pz && app.pz.gen === app.morphGen && app.pz.doc === doc ? app.pz : null;
        let st = all && all.st.get(e.i);
        const trOf = el => el.namespaceURI === 'http://www.w3.org/2000/svg' ? el.getAttribute('transform') : el.style.transform;
        // A morph (a band's capture swapped in) put the captured transform back: read it again from the capture.
        if (st && st.el.isConnected && !st.engaged && (!st.el.__d1pz || st.el.__d1pz.tr !== trOf(st.el))) { all.st.delete(e.i); st = null; }
        if (!st || !st.el.isConnected) {
          const pane = doc.querySelector(e.pane), el = pane && (pane.matches(e.sel) ? pane : pane.querySelector(e.sel));
          if (!el || (el.__d1pz && el.__d1pz.tr !== trOf(el) && !all)) continue;
          // The captured transform (none this made, as when landing came before the window size was known): it
          // arrives now, with the screen's own view, as on landing.
          const captured = !(el.__d1pz && el.__d1pz.tr === trOf(el));
          st = stateOf(app, doc, e); if (!st) continue;
          if (captured) arrive(app, doc, e, st);
          else if (st.refitted) { st.refitted = false; try { apply(doc, e, st); } catch (x) { note(x); } }
          continue;
        }
        const size = { w: st.pane.clientWidth, h: st.pane.clientHeight };
        if (Math.abs(size.w - st.size.w) < 1 && Math.abs(size.h - st.size.h) < 1) continue;
        // From the view the screen came with (so a window made smaller and then larger again comes back whole); a view
        // she has zoomed or moved is refitted from where it is.
        if (st.engaged) { const s = Math.min(size.w / st.size.w, size.h / st.size.h); st.view = refit(st.view, st.size, size); st.fit *= s; }
        else { st.view = refit(st.base.view, st.base.size, size); st.fit = st.base.fit * (st.view.k / st.base.view.k); }
        st.initial = refit(st.base.view, st.base.size, size); st.size = size;
        try { apply(doc, e, st); } catch (x) { note(x); }
      }
    },
    // A click on the map's empty space: { as } (do what that control does here), true (the view put back), or null.
    empty(ev, app, doc) {
      for (const e of forApp(app, doc)) {
        if (!emptyAt(ev.target, e)) continue;
        if (e.empty.as) return { as: e.empty.as, reset: () => resetView(app, doc, e) };
        return resetView(app, doc, e) || null;
      }
      return null;
    },
    isEmpty(target, app, doc) { return forApp(app, doc).find(e => emptyAt(target, e)) ? true : false; },
    // A wheel over a map zooms it around the pointer (and doesn't scroll the page, as in the app).
    wheel(ev, app, doc) {
      const e = inPane(app, doc, ev.target); if (!e) return false;
      const st = stateOf(app, doc, e); if (!st) return false;
      ev.preventDefault(); ev.stopPropagation();
      const r = st.pane.getBoundingClientRect();
      try { zoom(app, doc, e, wheelFactor(ev, st.pane.clientHeight, e.wheel), ev.clientX - r.left, ev.clientY - r.top); } catch (x) { note(x); }
      return true;
    },
    // A press on a map pans it once it moves past the threshold; the click that ends a pan is swallowed.
    down(ev, app, doc) {
      app.pzSwallow = false;
      const e = inPane(app, doc, ev.target); if (!e) return false;
      const st = stateOf(app, doc, e); if (!st) return false;
      const x0 = ev.clientX, y0 = ev.clientY, o = { ...st.view }, cursor = st.pane.style.cursor;
      let active = false;
      const move = m => {
        const dx = m.clientX - x0, dy = m.clientY - y0;
        if (!active) { if (Math.hypot(dx, dy) < (e.drag ?? 4)) return; active = true; app.pzSwallow = true; st.engaged = true; if (cursor) st.pane.style.cursor = 'grabbing'; }
        m.preventDefault();
        st.view = { ...st.view, x: o.x + dx, y: o.y + dy };
        try { apply(doc, e, st); } catch (x) { note(x); }
      };
      const up = () => { doc.removeEventListener('mousemove', move, true); doc.removeEventListener('mouseup', up, true); if (active && cursor) st.pane.style.cursor = cursor; };
      doc.addEventListener('mousemove', move, true); doc.addEventListener('mouseup', up, true);
      return true;
    },
    // The click that ends a pan: true once, to swallow it (a bubble under the pointer doesn't zoom in).
    swallow(app) { const s = !!app.pzSwallow; app.pzSwallow = false; return s; },
    // A zoom button off the recorded path zooms around the pane's middle (true: handled).
    button(ev, app, doc) {
      if (!ev.target.closest) return false;
      for (const e of forApp(app, doc)) if (e.reset && hits(ev.target, e.reset) && resetView(app, doc, e)) return true;
      for (const e of forApp(app, doc)) {
        const b = e.buttons; if (!b) continue;
        const dir = b.in && ev.target.closest(b.in) ? 1 : b.out && ev.target.closest(b.out) ? -1 : 0;
        if (!dir) continue;
        const st = stateOf(app, doc, e); if (!st) continue;
        const step = b.step || 1.25;
        try { zoom(app, doc, e, dir > 0 ? step : 1 / step, st.pane.clientWidth / 2, st.pane.clientHeight / 2); } catch (x) { note(x); }
        return true;
      }
      return false;
    },
    // Whether a click there is a zoom button's (d1.clickAt's dry run, without zooming).
    isButton(target, app, doc) {
      if (!target || !target.closest) return false;
      return forApp(app, doc).some(e => (e.buttons && ((e.buttons.in && target.closest(e.buttons.in)) || (e.buttons.out && target.closest(e.buttons.out))) && !!stateOf(app, doc, e)) || (e.reset && hits(target, e.reset) && (stateOf(app, doc, e) || {}).engaged));
    },
    // For the checks: each entry on the app's screen, its view and each rule's t.
    info(app, doc) {
      return forApp(app, doc).map(e => {
        const st = stateOf(app, doc, e);
        if (!st) return { i: e.i, found: false };
        const rel = st.view.k / st.fit;
        const held = st.held.some(Boolean) && rel < (e.release ?? 0) ? st.held.map(() => false) : st.held;
        return { i: e.i, found: true, engaged: st.engaged, x: st.view.x, y: st.view.y, k: st.view.k, fit: st.fit, rel, ts: (e.rules || []).map((r, j) => ruleT(r, rel, held[j])) };
      });
    },
  };
}
