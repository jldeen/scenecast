// No flash while hovering: what the page shows, frame by frame, while the pointer rests on a control
// (checks/flash-check.mjs). The recorder runs in the replica's window, one entry per animation frame; flashes() reads
// the frames. A hover may come on once and stay; a card or menu may fade in once. Anything that goes back to what it
// was, or a popup drawn without its styles before or after it had them, is a flash.

// In the replica's window: records every animation frame until stop() (window.__flash). For each frame, the hovers on
// (window.d1.hovers), each open popup (its box, shown or not, styled or not) and the control's own look.
export function startRecorder([app, x, y]) {
  const doc = window.d1.doc(app);
  let d = doc, px = x, py = y, el = d.elementFromPoint(px, py);
  while (el && el.localName === 'iframe') { const r = el.getBoundingClientRect(); px -= r.x; py -= r.y; d = el.contentDocument; el = d.elementFromPoint(px, py); }
  const ctl = el && (el.closest('button, a, [role=button], [role=tab], [role=menuitem], [role=treeitem], [aria-haspopup]') || el);
  const look = e => { if (!e || !e.isConnected) return '-'; const cs = d.defaultView.getComputedStyle(e); return [cs.backgroundColor, cs.color, cs.outlineStyle, cs.boxShadow, cs.opacity].join('|'); };
  const styled = e => {
    for (const c of [e, ...e.querySelectorAll('*')].slice(0, 12)) { const cs = c.ownerDocument.defaultView.getComputedStyle(c); if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(cs.paddingTop) > 0 || cs.boxShadow !== 'none') return true; }
    return false;
  };
  const pops = () => [...d.querySelectorAll('[data-d1-hv], [data-d1-clk], [data-side][data-open], [role=menu], [role=listbox], [role=tooltip]')]
    .filter(e => !e.parentElement.closest('[data-d1-hv], [data-d1-clk], [data-side][data-open], [role=menu], [role=listbox], [role=tooltip]'))
    .map(e => {
      const r = e.getBoundingClientRect(), cs = d.defaultView.getComputedStyle(e);
      const shown = r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
      return { key: e.getAttribute('data-d1-hv') || e.getAttribute('data-d1-clk') || e.id || e.getAttribute('role') || e.localName, shown, styled: shown && styled(e) };
    });
  const st = { frames: [], on: true, ctl: ctl && (ctl.getAttribute('aria-label') || (ctl.innerText || '').trim().slice(0, 40)) };
  const tick = () => {
    if (!st.on) return;
    st.frames.push({ t: Math.round(performance.now()), clicked: !!st.clicked, hv: window.d1.hovers(app).map(h => h.id).sort().join(','), pops: pops(), look: look(ctl), state: window.d1.state.states[app] });
    requestAnimationFrame(tick);
  };
  window.__flash = st;
  requestAnimationFrame(tick);
  return st.ctl;
}
export function stopRecorder() { const st = window.__flash; if (!st) return null; st.on = false; return { ctl: st.ctl, frames: st.frames }; }

// What flashed, from the frames: [{ what, detail }]. Frames after the screen changed (a hover that's a step of the
// path) don't count.
// look: false skips the control's own look (a click presses it and lets go: :active comes and goes). afterClick:
// only the frames from the click on count (a tooltip may go when she clicks; it mustn't come back).
export function flashes(frames, { look = true, afterClick = false } = {}) {
  const out = [];
  if (afterClick && frames) { const i = frames.findIndex(f => f.clicked); frames = i >= 0 ? frames.slice(i) : []; }
  if (!frames || !frames.length) return out;
  const state0 = frames[0].state;
  const fr = frames.filter(f => f.state === state0);
  // A run of values that comes back to one it left: A … B … A.
  const comesBack = (seq) => {
    const runs = [];
    for (const v of seq) if (runs[runs.length - 1] !== v) runs.push(v);
    const seen = new Set();
    for (const v of runs) { if (seen.has(v)) return runs; seen.add(v); }
    return null;
  };
  // Hovers: each one on at most once.
  const ids = new Set(fr.flatMap(f => f.hv ? f.hv.split(',') : []));
  for (const id of ids) { const runs = comesBack(fr.map(f => f.hv.split(',').includes(id))); if (runs) out.push({ what: 'hover toggled', detail: `${id}: ${runs.map(v => v ? 'on' : 'off').join(' → ')}` }); }
  // Popups: shown at most once; never unstyled once styled, nor first drawn unstyled when it ends styled.
  const keys = new Set(fr.flatMap(f => f.pops.map(p => p.key)));
  for (const k of keys) {
    const seq = fr.map(f => f.pops.find(p => p.key === k));
    const runs = comesBack(seq.map(p => !!(p && p.shown)));
    if (runs) out.push({ what: 'popup flashed', detail: `${k}: ${runs.map(v => v ? 'shown' : 'gone').join(' → ')}` });
    const shown = seq.filter(p => p && p.shown);
    if (shown.length && shown[shown.length - 1].styled) {
      const bare = shown.findIndex(p => !p.styled);
      if (bare >= 0) out.push({ what: 'popup unstyled', detail: `${k}: drawn without its styles in ${shown.filter(p => !p.styled).length} of ${shown.length} frames (first at frame ${bare})` });
    }
  }
  // The control's own look: it may change once (its hover), never back and forth.
  const runs = look && comesBack(fr.map(f => f.look));
  if (runs) out.push({ what: 'control flickered', detail: `its look changed ${runs.length - 1} times and came back` });
  return out;
}
