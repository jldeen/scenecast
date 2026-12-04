// Controls that work wherever they are (flow.shareControls, on unless false). The recording walks each control once,
// on one screen; the real app's controls work on every screen that shows them. After the hand edits, the compiler:
// 1. pairs equivalent controls on each screen: a recorded Enter in a field makes the form's Send button do the same
//    (and the reverse), and a recorded Escape makes the overlay's Close (X) do the same (and the reverse);
// 2. shares each recorded click, Enter and typing with the app's other screens (apps[].shared, with `when`): the
//    player fires one only where its control is on screen, isn't covered by an open overlay, and the screen has no
//    transition of its own for it. Controls are the same by matcher, or by role and name.
// The player adds the default exits at run time (an overlay with neither recorded closes back to where it was opened
// from; Back goes to the screen before): they need the page as it is. docs/engine/flow-format.md, "Shared controls".

const SEND = { sel: 'button[aria-label="Send message"], button[aria-label="Send"], button[aria-label^="Send "], button[type="submit"]' };
const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog, [role="menu"], [role="listbox"], [popover]';
// Only an overlay's own close (overlayClose, player/app/nav.js isOverlayClose): "Close", "Dismiss", "Close dialog" or
// "Close <the overlay's name>", inside it. "Close issue" or "Dismiss notification" on a page does something else.
export const CLOSE = { sel: 'button, [role="button"]', in: OVERLAY, overlayClose: true };
// Controls that change the screen they're on (a sidebar, a section, a window): their recorded target is that
// screen's other half, never another screen's.
const IN_PLACE = /^(toggle|collapse|expand|show|hide|close|dismiss|minimi[sz]e|maximi[sz]e|enter full ?screen|exit full ?screen|more|copy)\b/i;
const KINDS = ['click', 'enter', 'type'];
const TOGGLE = /^(toggle|collapse|expand)\b/i;

const kindOf = t => KINDS.find(k => t[k]);
const attr = (sel, name) => { const m = new RegExp(`\\[${name}="([^"]*)"\\]`).exec(sel || ''); return m ? m[1] : undefined; };
function roleOf(m) {
  const sel = m.sel || '';
  const r = attr(sel, 'role') || (/\[role=([\w-]+)\]/.exec(sel) || [])[1];
  if (r) return r;
  const tag = (/^([a-z][\w-]*)/i.exec(sel) || [])[1];
  return tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' || tag === 'textarea' || (tag === 'div' && /aria-label/.test(sel)) ? 'textbox' : tag || '';
}
export function nameOf(m) {
  const n = m.label ?? attr(m.sel, 'aria-label') ?? m.text ?? m.textStarts ?? attr(m.sel, 'placeholder') ?? m.testid ?? attr(m.sel, 'data-testid');
  return n === undefined ? '' : String(n).replace(/\s+/g, ' ').trim();
}
// The same control: its role and name (a link "Agents" by its label or its text), else the matcher itself.
export function controlKey(kind, m) {
  const name = nameOf(m);
  return name ? `${kind}|${m.frame || ''}|${roleOf(m)}|${name.toLowerCase()}` : `${kind}|${JSON.stringify(m)}`;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isSend = m => /send/i.test(nameOf(m)) || /type="submit"/.test(m.sel || '');
// A recorded click that may be an overlay's Close; the player checks it is (escClose) before Escape presses it.
const isClose = m => /^(close|dismiss)(?: \S.*)?$/i.test(nameOf(m));
const goes = t => !!(t.to || t.stream || t.query);

// 1. Enter ↔ Send, Escape ↔ Close, on each screen.
// capture(snap): the screen's captured HTML (null if there's none to look in); without it, every screen is paired.
const HAS_SEND = /aria-label="Send(?: message)?"|aria-label="Send |type="submit"/;
export function pairEquivalents(flow, { capture } = {}) {
  const added = [];
  for (const [id, st] of Object.entries(flow.states || {})) {
    const on = st.on || [];
    const has = (kind, pred) => on.some(t => t[kind] && pred(t[kind]));
    for (const t of on.filter(t => t.enter && goes(t))) {
      if (has('click', isSend)) continue;
      const send = { ...(findSendFor(flow, st.app, t) || SEND) };
      // Only where the page has a Send button (a search box's Enter has none).
      if (capture && !HAS_SEND.test(capture(st.snap) || '')) continue;
      const { enter, ...rest } = t;
      on.push({ ...rest, click: send, typedFrom: enter, paired: 'enter' }); added.push(`${id}: Send → like Enter`);
    }
    for (const t of on.filter(t => t.click && isSend(t.click) && goes(t) && !t.paired)) {
      if (on.some(o => o.enter)) continue;
      const field = t.typedFrom || (on.find(o => o.type) || {}).type || (st.fill && st.fill[0] && { sel: st.fill[0].sel });
      if (!field) continue;
      const { click, typedFrom, ...rest } = t;
      on.push({ ...rest, enter: field, paired: 'click' }); added.push(`${id}: Enter → like Send`);
    }
    // Escape → Close: CLOSE matches only inside an overlay. Close → Escape (escClose): the player presses it on
    // Escape only when that Close is inside the screen's open overlay (the capture has to say; the compiler can't).
    if (st.esc && !has('click', isClose)) { on.push({ click: { ...CLOSE }, to: st.esc, scroll: 'keep', paired: 'esc' }); added.push(`${id}: Close → like Escape`); }
    const close = !st.esc && on.find(t => t.click && isClose(t.click) && t.to && !t.scope);
    if (close) { st.escClose = { click: close.click, to: close.to }; added.push(`${id}: Escape → like Close`); }
    if (on.length) st.on = on;
  }
  // An in-place toggle (Toggle sidebar, Collapse, Expand …) recorded one way works back: on the screen it made, the
  // same control goes back to the screen it was clicked on (the sidebar-collapsed variant and the screen it came from).
  const S = flow.states || {};
  for (const [id, st] of Object.entries(S)) {
    for (const t of (st.on || []).filter(t => t.click && !t.paired && TOGGLE.test(nameOf(t.click)) && !t.scope && !t.flag)) {
      const to = t.to || (t.stream && flow.streams && flow.streams[t.stream] && flow.streams[t.stream].to);
      const back = to && S[to];
      if (!back || back.app !== st.app || to === id) continue;
      const key = controlKey('click', t.click);
      if ((back.on || []).some(o => o.click && controlKey('click', o.click) === key)) continue;
      (back.on = back.on || []).push({ click: { ...t.click }, to: id, scroll: 'keep', paired: 'toggle' });
      added.push(`${to}: ${nameOf(t.click)} → back to ${id}`);
    }
  }
  return added;
}
// The Send button recorded on another screen of the app, for the same answer or the same field.
function findSendFor(flow, app, t) {
  for (const st of Object.values(flow.states)) {
    if (st.app !== app) continue;
    for (const o of st.on || []) if (o.click && isSend(o.click) && !o.paired && ((o.stream && o.stream === t.stream) || (o.to && o.to === t.to) || (o.typedFrom && same(o.typedFrom, t.enter)))) return o.click;
  }
  return null;
}

// 2. Each app's recorded controls, shared with its other screens.
export function shareControls(flow) {
  const S = flow.states || {};
  const ids = Object.keys(S);
  const at = id => ids.indexOf(id);
  const land = t => t.to || (t.stream && flow.streams && flow.streams[t.stream] && flow.streams[t.stream].to) || null;
  let n = 0;
  for (const app of flow.apps || []) {
    const mine = ids.filter(id => S[id].app === app.id && !S[id].fallback);
    // Each control: every screen it was recorded on, and what it did there.
    const groups = new Map();
    for (const id of mine) for (const t of S[id].on || []) {
      const kind = kindOf(t);
      // Emptying a field goes back to that screen's own empty version: not shared.
      if (!kind || t.scope || t.flag || t.when || t.hover || !goes(t)) continue;
      const m = t[kind];
      if (kind === 'click' && (IN_PLACE.test(nameOf(m)) || !nameOf(m))) continue;
      // What she sends depends on what she typed: sending stays with the screens it was recorded on (typing on
      // another screen goes to a typed screen, which sends).
      if (kind === 'enter' || (kind === 'click' && (t.typedFrom || isSend(m)))) continue;
      const key = controlKey(kind, m);
      if (!groups.has(key)) groups.set(key, { kind, matchers: [], sources: [] });
      const g = groups.get(key);
      if (!g.matchers.some(x => same(x, m))) g.matchers.push(m);
      g.sources.push({ id, t, target: land(t) || JSON.stringify(t.query) });
    }
    const shared = [];
    for (const [key, g] of groups) {
      const targets = [...new Set(g.sources.map(s => s.target))];
      // Typing only goes forward in the story (a follow-up typed on an answer doesn't jump back to the first prompt);
      // clicks (nav, tabs) go wherever they were recorded to.
      const forward = g.kind === 'type';
      const by = new Map();
      for (const id of mine) {
        if (g.sources.some(s => s.id === id)) continue;
        // A screen's own transition for the control wins.
        if ((S[id].on || []).some(t => t[g.kind] && controlKey(g.kind, t[g.kind]) === key)) continue;
        let src;
        if (targets.length === 1) {
          src = g.sources[0];
          const to = land(src.t);
          if (forward && to && at(to) < at(id)) continue;
        } else {
          // Recorded to different places: the nearest recording before this screen (else the first after it), and
          // only forward in the story (the composer on an earlier New page, never back to a finished section).
          const i = at(id), before = g.sources.filter(s => at(s.id) <= i).sort((a, b) => at(b.id) - at(a.id));
          src = before[0] || g.sources.filter(s => at(s.id) > i).sort((a, b) => at(a.id) - at(b.id))[0];
          const to = src && land(src.t);
          if (!src || (to && at(to) < i)) continue;
        }
        if (land(src.t) === id) continue;
        if (!by.has(src)) by.set(src, []);
        by.get(src).push(id);
      }
      const items = new Map();
      for (const [src, when] of by) {
        const { [g.kind]: m, paired, ...rest } = src.t;
        const alt = g.matchers.filter(x => !same(x, m));
        const item = { [g.kind]: m, ...(alt.length ? { alt } : {}), ...rest };
        const k = JSON.stringify(item);
        if (items.has(k)) items.get(k).when.push(...when);
        else items.set(k, { ...item, from: src.id, when: [...when] });
        n += when.length;
      }
      for (const item of items.values()) { item.when.sort((a, b) => at(a) - at(b)); shared.push(item); }
    }
    if (shared.length) app.shared = shared; else delete app.shared;
  }
  return n;
}

// 3. In-place toggles (Toggle sidebar, Collapse, Expand) recorded as a pair of screens: apps[].toggles
// [{ click, alt, pairs: [[before, after]] }]. On a screen with the same control and no recording of its own, the
// player makes the other half from the pair: the attributes the toggle changed on the page's frame (classes, styles),
// changed the same way where this screen has them as the pair did (player/app/nav.js togglePatch).
export function togglePairs(flow) {
  const S = flow.states || {};
  let n = 0;
  for (const app of flow.apps || []) {
    const groups = new Map();
    for (const [id, st] of Object.entries(S)) {
      if (st.app !== app.id || st.fallback) continue;
      for (const t of st.on || []) {
        if (!t.click || t.paired || t.scope || t.flag || !TOGGLE.test(nameOf(t.click))) continue;
        const to = t.to || (t.stream && flow.streams && flow.streams[t.stream] && flow.streams[t.stream].to);
        if (!to || !S[to] || S[to].app !== app.id || to === id || S[to].fallback) continue;
        const key = controlKey('click', t.click);
        if (!groups.has(key)) groups.set(key, { click: t.click, alt: [], pairs: [] });
        const g = groups.get(key);
        if (!same(g.click, t.click) && !g.alt.some(x => same(x, t.click))) g.alt.push(t.click);
        g.pairs.push([id, to]); n++;
      }
    }
    const toggles = [...groups.values()].map(g => ({ click: g.click, ...(g.alt.length ? { alt: g.alt } : {}), pairs: g.pairs }));
    if (toggles.length) app.toggles = toggles; else delete app.toggles;
  }
  return n;
}

// On unless demo.json engine.shareControls or the hand edits say false. Set before the hand edits run, so a demo's
// own wiring for the same thing can stand down where the engine does it (`if (!flow.shareControls) …`).
export function controlsDefault(flow, cfg = {}) {
  if (flow.shareControls === undefined) flow.shareControls = !(cfg.engine && cfg.engine.shareControls === false);
}
export function controlsStep(flow, cfg = {}, opts = {}) {
  controlsDefault(flow, cfg);
  if (flow.shareControls !== true) return null;
  return { paired: pairEquivalents(flow, opts), shared: shareControls(flow), toggles: togglePairs(flow) };
}
