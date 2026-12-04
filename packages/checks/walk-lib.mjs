// The presenter walk's pure parts (checks/walk.mjs): which controls a screen has, which of them to click, what a
// click did, which screens a dead click fails on, and which screens were opened (and need a way out).
// scanControls and scanExits run inside the replica page (page.evaluate); everything else is plain data.

// What a presenter can click: links, buttons, tabs, tree and menu items, list rows and nav items.
export const CONTROL_SEL = [
  'a[href]', 'button', 'summary', '[role=button]', '[role=link]', '[role=tab]', '[role=treeitem]', '[role=menuitem]',
  '[role=menuitemradio]', '[role=menuitemcheckbox]', '[role=option]', '[role=row]', '[data-list-row]', '[role=switch]',
  '[role=checkbox]', '[role=radio]', '[role=combobox]:not(input)', 'nav li', '[role=navigation] li', 'tr',
].join(', ');

// Every visible control on an app's screen, through its same-origin frames, in window coordinates. Runs in the page:
// no imports, no closures. A control is visible when its middle is inside the window and the element there is it
// or inside it (not covered); `target` is the control a click at that middle reaches (the innermost one), so a row
// whose middle is its own button counts once, as that button. Rows (tr, nav li) count only when the page draws
// them as clickable (a pointer cursor).
export function scanControls([app, sel]) {
  const out = [];
  const top = window.d1.doc(app);
  const vw = innerWidth, vh = innerHeight;
  const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
  const nameOf = el => norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.getAttribute('alt') || (el.querySelector('img[alt]') || {}).alt).slice(0, 80);
  const roleOf = el => el.getAttribute('role') || (el.hasAttribute('data-list-row') ? 'list-row' : el.localName === 'a' ? 'link' : el.localName === 'tr' ? 'row' : el.localName === 'li' ? 'nav-item' : el.localName);
  const docs = [[top, 0, 0]];
  for (let i = 0; i < docs.length; i++) {
    const [d, ox, oy] = docs[i];
    for (const f of d.querySelectorAll('iframe')) { try { if (f.contentDocument && f.contentDocument.body) { const r = f.getBoundingClientRect(); docs.push([f.contentDocument, ox + r.x, oy + r.y]); } } catch (e) { /* another origin */ } }
  }
  let n = 0;
  for (const [d, ox, oy] of docs) {
    const W = d.defaultView;
    for (const el of d.querySelectorAll(sel)) {
      const soft = /^(tr|li)$/.test(el.localName) && !el.hasAttribute('role') && !el.hasAttribute('data-list-row');
      const cs = W.getComputedStyle(el);
      if (soft && cs.cursor !== 'pointer') continue;
      const r = el.getBoundingClientRect();
      const x = ox + r.x + r.width / 2, y = oy + r.y + r.height / 2;
      if (r.width < 4 || r.height < 4 || x < 0 || y < 0 || x > vw || y > vh) continue;
      if (cs.visibility === 'hidden' || +cs.opacity === 0 || cs.display === 'none') continue;
      const hit = d.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const covered = !hit || !(el === hit || el.contains(hit));
      const inner = hit && hit.closest && hit.closest(sel);
      const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true' || !!el.closest('[inert], [aria-hidden="true"], fieldset[disabled]') || cs.pointerEvents === 'none';
      const field = el.isContentEditable || /^(input|textarea|select)$/.test(el.localName);
      if (!el.__walkId) el.__walkId = 'w' + (++n) + '-' + Math.random().toString(36).slice(2, 7);
      out.push({
        id: el.__walkId, role: roleOf(el), name: nameOf(el), tag: el.localName,
        x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height),
        covered, disabled, field, current: el.getAttribute('aria-current') === 'page' || el.getAttribute('aria-selected') === 'true',
        target: inner && inner !== el && el.contains(inner) ? (inner.__walkId || (inner.__walkId = 'w' + (++n) + '-' + Math.random().toString(36).slice(2, 7))) : el.__walkId,
        inNav: !!el.closest('nav, [role=navigation], aside, [role=tablist], [role=tree]'),
        inList: !!(el.parentElement && el.parentElement.closest('li, [role=listitem], [role=row], tr, [data-list-row], [role=list], ul, ol, [role=grid], table')),
        inPopup: !!el.closest('[role=dialog], [role=alertdialog], dialog, [aria-modal="true"], [role=menu], [role=listbox], [popover]'),
        // The app window's own title-bar buttons (Close, Minimize, Full Screen beside each other): not the page's.
        windowCtl: (() => { for (let p = el.parentElement, k = 0; p && k < 3; p = p.parentElement, k++) if ([...p.querySelectorAll('button, [role=button]')].some(b => /^minimi[sz]e$/i.test(nameOf(b)))) return true; return false; })(),
        exit: /^(close|dismiss|cancel)\b/i.test(nameOf(el)) && !/^close (issue|pull request|pr|ticket|account|session)\b/i.test(nameOf(el)) || /^[×✕✖]$/.test(norm(el.innerText)) ? 'close' : /^(back|go back)\b/i.test(nameOf(el)) ? 'back'
          : el.closest('nav[aria-label*="breadcrumb" i], ol[aria-label*="breadcrumb" i], [class*="breadcrumb" i]') && el.getAttribute('aria-current') !== 'page' ? 'breadcrumb' : null,
      });
    }
  }
  return out;
}

// What's open on the screen that a click outside should close: dialogs, menus, listboxes and popovers. Runs in the
// page. Returns { dialogs, menus, breadcrumbs, outside } with a point outside every open one (or null).
export function scanOpen(app) {
  const top = window.d1.doc(app), vw = innerWidth, vh = innerHeight;
  const vis = el => { const r = el.getBoundingClientRect(), cs = el.ownerDocument.defaultView.getComputedStyle(el); return r.width > 8 && r.height > 8 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0 ? r : null; };
  const box = (sel, d) => [...d.querySelectorAll(sel)].map(vis).filter(Boolean);
  const docs = [top, ...[...top.querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  let dialogs = [], menus = [], breadcrumbs = 0;
  for (const d of docs) { breadcrumbs += box('nav[aria-label*="breadcrumb" i], ol[aria-label*="breadcrumb" i]', d).length; dialogs.push(...box('[role=dialog], [role=alertdialog], dialog[open], [aria-modal="true"]', d)); menus.push(...box('[role=menu], [role=listbox], [popover]:popover-open, [data-state="open"][role=tooltip]', d)); }
  const all = [...dialogs, ...menus];
  let outside = null;
  if (menus.length) {
    // A spot well away from every open one, on nothing a click would do anything with.
    for (const [x, y] of [[vw * 0.5, vh * 0.92], [vw * 0.92, vh * 0.5], [vw * 0.5, vh * 0.5], [vw * 0.08, vh * 0.92], [vw * 0.92, vh * 0.08]]) {
      if (all.some(r => x >= r.x - 12 && x <= r.right + 12 && y >= r.y - 12 && y <= r.bottom + 12)) continue;
      const t = top.elementFromPoint(x, y);
      if (t && t.closest && t.closest('a[href], button, input, textarea, select, [contenteditable], [role=button], [role=link], [role=tab], [role=treeitem], [role=row], [role=option], [role^=menuitem]')) continue;
      outside = { x: Math.round(x), y: Math.round(y) }; break;
    }
  }
  return { dialogs: dialogs.length, menus: menus.length, breadcrumbs, outside };
}

// The order controls are tried in: the ones a presenter reaches for first (rows of a list, nav, tabs, named
// buttons), then the rest, top to bottom.
const RANK = { 'list-row': 0, row: 0, treeitem: 1, tab: 1, 'nav-item': 1, menuitem: 2, menuitemradio: 2, menuitemcheckbox: 2, option: 2, link: 3, button: 4 };
const rank = c => (RANK[c.role] ?? 5) - (c.inNav ? 0.5 : 0) + (c.name ? 0 : 1);

// The controls to click on a screen, and those left out (with why): disabled or inert ones, fields, the window's
// title-bar buttons, the tab or nav item for where she already is (current: a click there does nothing in the real
// app either), covered ones and ones a click at their middle doesn't reach (another control is there; that one's
// tried instead) are skipped, as are repeats. `cap` limits how many are clicked (0: no limit); the rest are reported
// as capped. `skip(c)` may return a reason of its own to leave one out.
export function pickControls(list, { cap = 0, skip = () => false } = {}) {
  const tried = [], skipped = [], seen = new Set();
  const byRank = [...list].sort((a, b) => rank(a) - rank(b) || a.y - b.y || a.x - b.x);
  for (const c of byRank) {
    const why = c.disabled ? 'disabled' : c.field ? 'field' : c.windowCtl ? 'window control' : c.current ? 'current' : c.covered ? 'covered' : c.target !== c.id ? 'inner control' : skip(c) || null;
    if (why) { if (why !== 'inner control') skipped.push({ ...c, why }); continue; }
    const key = `${c.role}|${c.name}|${Math.round(c.x / 4)}|${Math.round(c.y / 4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (cap && tried.length >= cap) skipped.push({ ...c, why: 'capped' }); else tried.push(c);
  }
  return { tried, skipped };
}

// What a click did, from what the page said before and after it:
//   { states, active, clicks, flags, groups, sig, misses }
// state: the app went to another recorded screen (or another app came up); overlay: a recorded menu, pane or
// popover opened or closed; toggle: a step group, flag or "+N" changed; changed: the page changed some other way
// (a checkbox, a pane the page handles itself); dead: nothing. The player draws nothing for a click it has no
// recording of (on stage, anything drawn would give the replica away), so a silent click is a dead one. A player
// that counts them (d1.misses) is believed when it says it missed. dry: what the player said the click would do
// before it (d1.clickAt): a control for the screen already showing (current), a map's zoom button (zoom) or a
// disabled one did what the page does, nothing visible: inert, not dead.
export function classify(before, after, dry = null) {
  if (after.active !== before.active) return { outcome: 'state', to: `${after.active}:${after.states[after.active]}` };
  const moved = Object.keys(after.states).find(a => after.states[a] !== before.states[a]);
  if (moved) return { outcome: 'state', to: after.states[moved] };
  if ((after.clicks || []).join() !== (before.clicks || []).join()) return { outcome: 'overlay' };
  if (after.flags !== before.flags || after.groups !== before.groups) return { outcome: 'toggle' };
  if (after.misses != null && before.misses != null && after.misses > before.misses) return { outcome: 'dead' };
  if (after.sig !== before.sig) return { outcome: 'changed' };
  if (dry && dry.how === 'zoom') return { outcome: 'changed', why: 'zoom' };
  if (dry && (dry.how === 'current' || dry.disabled)) return { outcome: 'inert', why: dry.disabled ? 'disabled' : 'current' };
  return { outcome: 'dead' };
}

// The screens a dead click fails on: every checkpoint of the path, and every screen one recorded click away from one
// (where the path's nav takes her). Dead clicks elsewhere are listed, not failed.
export function failScope(flow) {
  const S = flow.states || {};
  const path = new Set((flow.path || []).map(s => s.checkpoint).filter(id => S[id]));
  const out = new Set(path);
  const appOn = id => ((flow.apps || []).find(a => a.id === S[id].app) || {}).on || [];
  for (const id of path) {
    for (const t of [...(S[id].on || []), ...appOn(id).filter(t => !t.when || t.when.includes(id))]) {
      const to = t.stream ? ((flow.streams || {})[t.stream] || {}).to : t.to;
      if (t.click && to && S[to]) out.add(to);
    }
  }
  return { path, scope: out };
}

// A screen she opened, that needs a way back: it has an Escape of its own (esc), something open on it (a dialog,
// drawer or menu), or it's a detail page (one with a breadcrumb) a click on another screen of its app opens.
//   live: { dialogs, menus, breadcrumbs } as the screen shows; entered: whether a recorded click leads to it.
export function isOpened(state, live, entered) {
  if (live.menus) return 'menu';
  if (live.dialogs) return 'dialog';
  if (state.esc) return 'escape';
  if (live.breadcrumbs && entered) return 'detail';
  return null;
}

// The ways out to try on an opened screen, from its controls: Escape always, a click outside for a menu, each
// close (in the dialog or menu, when one is open), each back, and the breadcrumb's links. `must` ones (close, back)
// have to work; the screen is a trap when none does.
export function exitsFor(kind, controls, outside) {
  const out = [{ how: 'Escape', must: false }];
  if (kind === 'menu' && outside) out.push({ how: 'click outside', at: outside, must: false });
  const popup = kind === 'menu' || kind === 'dialog';
  for (const c of controls) {
    if (c.disabled || c.covered || c.windowCtl || !c.exit) continue;
    if (c.exit === 'close' && (!popup || c.inPopup)) out.push({ how: 'close', control: c, must: true });
    else if (c.exit === 'back' && !popup) out.push({ how: 'back', control: c, must: true });
    else if (c.exit === 'breadcrumb' && kind === 'detail') out.push({ how: 'breadcrumb', control: c, must: false });
  }
  return out;
}

// The fields she types in and sends from, per app: the first { type, text } on the path whose typed screen can be
// sent (Enter or a send button), with its text, the screen typing reaches and the one sending reaches.
// all: every typing on the path (not one per field), each with the screen it's typed on (from).
export function composerFields(flow, { all = false } = {}) {
  const S = flow.states || {}, out = [];
  const path = flow.path || [];
  const to = t => t.stream ? ((flow.streams || {})[t.stream] || {}).to : t.to;
  const seen = new Set();
  let from = null;
  for (let i = 0; i < path.length; i++) {
    const s = path[i], at = from;
    if (s.checkpoint) from = s.checkpoint;
    if (!s.type || !s.text) continue;
    const typed = s.checkpoint, st = S[typed];
    if (!st) continue;
    // Sending: Enter, or a send button (typedFrom on a control named Send or Submit, not a result the text picks).
    const sends = t => /\b(send|submit)\b/i.test(JSON.stringify(t.click || ''));
    const send = (st.on || []).filter(t => to(t) && (t.enter || (t.click && t.typedFrom && sends(t))));
    if (!send.length) continue;
    const key = st.app + '|' + JSON.stringify(s.type);
    if (seen.has(key) && !all) continue;
    seen.add(key);
    out.push({ app: st.app, field: s.type, text: s.text, typed, sent: to(send[0]), button: (send.find(t => t.click) || {}).click || null, step: i, from: at });
  }
  return out;
}

// One line for a control in the report: role "name" at x,y.
export const label = c => `${c.role} "${(c.name || '(no name)').slice(0, 60)}" at ${c.x},${c.y}`;

// Which dead clicks a presenter hits first: the same control (role and name) works on another screen of the app
// (New on the start screen, when New works later), a row of a list (or a link in one), an item of the nav, tabs and
// trees, or a New or Send. dead: [{ app, state, c }]; works: [{ app, c }] (every live click). Returns the reason, or null.
export function likelyDead(dead, works) {
  const ok = new Set(works.map(w => `${w.app}|${w.c.role}|${w.c.name}`));
  return dead.map(d => ok.has(`${d.app}|${d.c.role}|${d.c.name}`) ? 'works on another screen'
    : /^(row|list-row|treeitem|nav-item)$/.test(d.c.role) || (d.c.role === 'link' && d.c.inList && !d.c.inNav) ? 'a row of a list'
      : d.c.role === 'tab' || d.c.inNav ? 'navigation'
        : /^(new|send)\b/i.test(d.c.name) ? 'New or Send' : null);
}

// A matcher in words: its text, or its aria-label, or its selector.
export const matcherName = m => { m = m || {}; return m.text || m.textStarts || (String(m.sel || '').match(/aria-label="([^"]+)"/) || [])[1] || m.sel || JSON.stringify(m); };

// Popups open on the screen, in window coordinates: positioned ones (Base UI's data-side positioners, the player's
// hover and click portals) and menus, listboxes and tooltips. Runs in the replica's window. side: the side of its
// control the popup says it opens on, when it says.
export function scanPopups(app) {
  const top = window.d1.doc(app), out = [];
  const docs = [[top, 0, 0]];
  for (const f of top.querySelectorAll('iframe')) { try { if (f.contentDocument && f.contentDocument.body) { const r = f.getBoundingClientRect(); docs.push([f.contentDocument, r.x, r.y]); } } catch (e) { /* another origin */ } }
  const SEL = '[data-side][data-open], [data-popper-placement], [role=menu], [role=listbox], [role=tooltip]';
  for (const [d, ox, oy] of docs) for (const e of d.querySelectorAll(SEL)) {
    if (e.parentElement && e.parentElement.closest(SEL)) continue;
    const r = e.getBoundingClientRect(), cs = d.defaultView.getComputedStyle(e);
    if (r.width < 8 || r.height < 8 || cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) continue;
    out.push({ side: e.getAttribute('data-side') || null, x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height), text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40) });
  }
  return out;
}

// Why a popup isn't where its control's popup belongs, or null: on screen, against the control's edge on the side it
// opens to (within tol px, the gap the app leaves), and overlapping the control across. ctl and pop: { x, y, w, h }
// boxes (top-left); pop.side may be null (then the nearest side, by the gap between the two boxes).
export function popupOff(ctl, pop, vw, vh, tol = 12) {
  if (pop.x < -1 || pop.y < -1 || pop.x + pop.w > vw + 1 || pop.y + pop.h > vh + 1) return `off screen (${pop.x},${pop.y} ${pop.w}×${pop.h})`;
  const gap = { bottom: pop.y - (ctl.y + ctl.h), top: ctl.y - (pop.y + pop.h), right: pop.x - (ctl.x + ctl.w), left: ctl.x - (pop.x + pop.w) };
  const side = pop.side || Object.keys(gap).sort((a, b) => Math.abs(gap[a]) - Math.abs(gap[b]))[0];
  const g = gap[side];
  if (!(g >= -tol && g <= tol)) return `${Math.round(g)} px from the control's ${side} edge (${pop.x},${pop.y}; control at ${ctl.x},${ctl.y})`;
  const across = side === 'top' || side === 'bottom' ? [pop.x, pop.x + pop.w, ctl.x, ctl.x + ctl.w] : [pop.y, pop.y + pop.h, ctl.y, ctl.y + ctl.h];
  if (across[1] < across[2] - tol || across[0] > across[3] + tol) return `beside the control, not ${side === 'top' || side === 'bottom' ? 'above or below' : 'next to'} it (${pop.x},${pop.y}; control at ${ctl.x},${ctl.y})`;
  return null;
}
