// What the layout check reads on a screen, in the page (scanLayout runs in the browser, through page.evaluate), and
// how it judges it (layoutProblems, here). One screen at one window size:
//   clipped   a box that hides (overflow hidden or clip) content taller or wider than itself: a card cut to its
//             title row, a table cell cut mid-line, a frame shorter than the page in it;
//   overflow  the window, or an app's page, wider than the window (a sideways scroll bar on stage);
//   stage     the app's frame not filling the window (left at the size the page opened at);
//   popups    a popup off the window.
// A clip the screen also has at the size it was recorded at is the app's own (a preview cut to two lines, a collapsed
// panel), so only the ones a size brings are problems: layoutProblems(at, base).

// In the page: what's clipped, overflowing or off the window on the app's screen. Keys are paths from the body, so
// the same box can be matched at another size.
export function scanLayout(app, clipVerdict) {
  const W = innerWidth, H = innerHeight, out = { w: W, h: H, dpr: devicePixelRatio, clipped: [], overflow: [], popups: [], stage: null };
  const top = window.d1.doc(app);
  const frameEl = top.defaultView.frameElement;
  if (frameEl) { const r = frameEl.getBoundingClientRect(); out.stage = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
  const pathOf = e => { const p = []; for (let n = e; n && n.parentElement; n = n.parentElement) p.unshift(n.localName + ':' + [...n.parentElement.children].indexOf(n)); return p.join('/'); };
  const docs = [];
  const add = (d, ox, oy, key) => {
    docs.push([d, ox, oy, key]);
    for (const f of d.querySelectorAll('iframe')) {
      try { if (f.contentDocument && f.contentDocument.body) { const r = f.getBoundingClientRect(); add(f.contentDocument, ox + r.x, oy + r.y, key + '>' + pathOf(f)); } } catch (e) { /* another origin */ }
    }
  };
  add(top, 0, 0, '');
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const pageW = document.scrollingElement.scrollWidth;
  if (pageW > W + 1) out.overflow.push({ key: 'window', where: 'the window', by: pageW - W });
  for (const [d, ox, oy, key] of docs) {
    const win = d.defaultView, se = d.scrollingElement;
    // The page in the frame: wider than its frame with a sideways scroll bar, or taller with no way to scroll.
    if (se && win.frameElement) {
      const fcs = win.getComputedStyle(se), bcs = d.body ? win.getComputedStyle(d.body) : fcs;
      const fe = win.frameElement, scrolls = fe.getAttribute('scrolling') !== 'no' && ![fcs.overflowY, bcs.overflowY].some(v => v === 'hidden' || v === 'clip');
      const xs = ![fcs.overflowX, bcs.overflowX].some(v => v === 'hidden' || v === 'clip');
      if (xs && se.scrollWidth > win.innerWidth + 1 && win.innerWidth > 40) out.overflow.push({ key: key || 'app', where: key ? 'a frame in the page' : 'the app', by: se.scrollWidth - win.innerWidth });
      if (key && !scrolls && se.scrollHeight > win.innerHeight + 4 && win.innerHeight > 16) out.clipped.push({ key: key + '|frame', what: 'frame', text: norm(d.body && d.body.innerText).slice(0, 50), box: { w: Math.round(win.innerWidth), h: Math.round(win.innerHeight) }, content: { w: se.scrollWidth, h: se.scrollHeight } });
    }
    for (const e of d.querySelectorAll('body *')) {
      // A graph or canvas she pans (role=application: a trace graph) shows part of itself by design.
      if (e.localName === 'iframe' || e.localName === 'svg' || e.closest('svg') || e.getAttribute('role') === 'application') continue;
      const cw = e.clientWidth, ch = e.clientHeight;
      if (ch < 16 || cw < 24) continue;
      const over = e.scrollHeight - ch, side = e.scrollWidth - cw;
      if (over <= 4 && side <= 4) continue;
      const cs = win.getComputedStyle(e);
      // Overflow visible and taller inside than out: is the height its content's, or set (a stylesheet rule, a written
      // height)? Let go of it for a moment: a set height lets the box grow.
      let constrained = false;
      if (cs.overflowY === 'visible' && over > 4) {
        const h = e.style.getPropertyValue('height'), hp = e.style.getPropertyPriority('height'), mh = e.style.getPropertyValue('max-height'), mhp = e.style.getPropertyPriority('max-height');
        e.style.setProperty('height', 'auto', 'important'); e.style.setProperty('max-height', 'none', 'important');
        constrained = e.clientHeight >= e.scrollHeight - 4 && e.clientHeight > ch + 4;
        e.style.setProperty('height', h, hp); e.style.setProperty('max-height', mh, mhp);
        if (!e.getAttribute('style')) e.removeAttribute('style');
      }
      const v = clipVerdict({ over, side, constrained, overflowX: cs.overflowX, overflowY: cs.overflowY, style: e.getAttribute('style') || '', lineClamp: cs.webkitLineClamp, ellipsis: cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap', hidden: cs.visibility === 'hidden' || +cs.opacity < 0.05 });
      if (!v) continue;
      const { hx, spills } = v;
      let { hy } = v;
      // A spill only loses something when what's past the box runs into what's drawn after it (each card over the
      // next message); into a page or pane that goes on, she scrolls to it.
      if (spills) {
        const bottom = e.getBoundingClientRect().top + e.scrollHeight - 4;
        let next = e.nextElementSibling;
        while (next && !next.getBoundingClientRect().height) next = next.nextElementSibling;
        if (!next || next.getBoundingClientRect().top >= bottom) hy = false;
        if (!hy && !(hx && side > 4)) continue;
      }
      // A carousel (a region of cards side by side) shows what fits and hides the rest on purpose.
      if (hx && !(hy && over > 4) && (e.getAttribute('role') === 'region' || /carousel/i.test((e.getAttribute('aria-roledescription') || '') + ' ' + String(e.className)))) continue;
      // Its height from the capture: written on it, or on a parent it fills (a virtualized row the app had measured).
      let frozen = v.frozen;
      for (let a = e.parentElement, k = 0; !frozen && a && k < 3; a = a.parentElement, k++) frozen = /(^|;)\s*(height|max-height)\s*:\s*[\d.]+px/.test(a.getAttribute('style') || '') && Math.abs(a.clientHeight - ch) <= 2;
      const r = e.getBoundingClientRect();
      // Off the window: checked all the same when a pane around it scrolls (a card further up the chat), since she
      // can scroll it into view.
      if (r.bottom + oy < 0 || r.top + oy > H || r.right + ox < 0 || r.left + ox > W) {
        let reach = false;
        for (let a = e.parentElement; a && !reach; a = a.parentElement) { const acs = win.getComputedStyle(a); reach = /auto|scroll/.test(acs.overflowY + acs.overflowX) && (a.scrollHeight > a.clientHeight + 1 || a.scrollWidth > a.clientWidth + 1); }
        if (!reach) continue;
      }
      // Only what's cut shows: text below or beside the box that would draw if it weren't clipped.
      let cut = '';
      const tw = d.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let t = tw.nextNode(); t && !cut; t = tw.nextNode()) {
        if (!norm(t.data)) continue;
        const rg = d.createRange(); rg.selectNodeContents(t); const tr = rg.getBoundingClientRect();
        if (!tr.width || !tr.height) continue;
        const pe = t.parentElement, pcs = pe && win.getComputedStyle(pe);
        if (pcs && (pcs.visibility === 'hidden' || pcs.display === 'none')) continue;
        // In a pane of its own that scrolls (inside the box): she can scroll to it.
        let scrolls = false;
        for (let a = pe; a && a !== e; a = a.parentElement) { const acs = win.getComputedStyle(a); if (/auto|scroll/.test(acs.overflowY + acs.overflowX)) { scrolls = true; break; } }
        if (scrolls) continue;
        if ((hy && tr.top >= r.bottom - 1) || (hx && tr.left >= r.right - 1)) cut = norm(t.data).slice(0, 40);
      }
      // Or a control or picture past the edge (a card's buttons, an icon row).
      if (!cut) for (const c of e.querySelectorAll('button, a[href], input, img, svg, [role=button]')) {
        if (c.closest('svg') !== c && c.localName !== 'svg' && c.closest('svg')) continue;
        const cr = c.getBoundingClientRect(); if (cr.width < 4 || cr.height < 4) continue;
        let scrolls = false;
        for (let a = c.parentElement; a && a !== e; a = a.parentElement) { const acs = win.getComputedStyle(a); if (/auto|scroll/.test(acs.overflowY + acs.overflowX)) { scrolls = true; break; } }
        if (scrolls) continue;
        if ((hy && cr.top >= r.bottom - 1) || (hx && cr.left >= r.right - 1)) cut = norm(c.innerText || c.getAttribute('aria-label') || c.getAttribute('alt') || c.localName).slice(0, 40);
        if (cut) break;
      }
      if (!cut) continue;
      out.clipped.push({ key: key + '|' + pathOf(e), frozen, what: (e.getAttribute('role') || e.localName) + (spills ? ' (fixed height, spills)' : frozen ? ' (height from the capture)' : ''), cls: String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).slice(0, 60), text: norm(e.innerText).slice(0, 50), cut, at: { x: Math.round(r.x + ox), y: Math.round(r.y + oy) }, box: { w: cw, h: ch }, content: { w: e.scrollWidth, h: e.scrollHeight } });
    }
    for (const p of d.querySelectorAll('[data-side][data-open], [data-popper-placement], [role=menu], [role=listbox], [role=tooltip], [role=dialog]')) {
      const r = p.getBoundingClientRect(), cs = win.getComputedStyle(p);
      if (r.width < 8 || r.height < 8 || cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) continue;
      const x = r.x + ox, y = r.y + oy;
      if (x < -1 || y < -1 || x + r.width > W + 1 || y + r.height > H + 1) out.popups.push({ key: key + '|' + pathOf(p), text: norm(p.innerText).slice(0, 40), x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height) });
    }
  }
  return out;
}

// Whether a box clips what's in it, from what the page computes for it: null, or which way it clips (hy, hx), whether
// its height came from the capture (frozen: a px height or max-height written on the box, as a measured list row or a
// card the capture sized has) and whether it spills (a set height, `constrained` when a stylesheet rule set it, with
// the overflow visible: what's past it draws over whatever comes next). A box that scrolls (auto, scroll) doesn't clip: she scrolls it. Line clamps and one-line
// ellipses are cut on purpose.
export function clipVerdict({ over, side, constrained = false, overflowX, overflowY, style = '', lineClamp, ellipsis, hidden }) {
  if (hidden || (lineClamp && lineClamp !== 'none') || ellipsis) return null;
  const px = /(^|;)\s*(height|max-height)\s*:\s*[\d.]+px/.test(style);
  let hy = overflowY === 'hidden' || overflowY === 'clip';
  const hx = overflowX === 'hidden' || overflowX === 'clip';
  // Overflow visible with a set height (written on it, or a stylesheet rule: a capture's class colliding with the
  // screen's, as Teams' .dt gave the message list 3.2rem): what's past it draws over whatever comes next.
  const spills = !hy && overflowY === 'visible' && over > 4 && (px || constrained);
  if (spills) hy = true;
  if (!((hy && over > 4) || (hx && side > 4))) return null;
  return { hy, hx, frozen: px, spills };
}
// The page expression that scans an app's screen (page.evaluate(scanExpr(app))): scanLayout with clipVerdict.
export const scanExpr = app => `(${scanLayout})(${JSON.stringify(app)}, ${clipVerdict})`;

// The problems on a screen at a size: `at` from scanLayout there, `base` (optional) at the recorded size. A clip or
// a sideways scroll the recorded size also has is the app's own (but not a height the capture froze); the stage and
// popups have no excuse.
export function layoutProblems(at, base) {
  const had = new Set(base ? [...base.clipped, ...base.overflow].map(c => c.key) : []);
  const out = [];
  if (at.stage && (Math.abs(at.stage.w - at.w) > 2 || Math.abs(at.stage.h - at.h) > 2 || Math.abs(at.stage.x) > 2 || Math.abs(at.stage.y) > 2)) out.push({ kind: 'stage', what: `the app's frame is ${at.stage.w}×${at.stage.h} at ${at.stage.x},${at.stage.y} in a ${at.w}×${at.h} window` });
  // A clip the recorded size also has is the app's own, unless its height came from the capture: live, that box
  // grew with what's in it.
  for (const c of at.clipped) if (!had.has(c.key) || c.frozen) out.push({ kind: 'clipped', key: c.key, what: `${c.what} "${c.text}" cut to ${c.box.w}×${c.box.h} (content ${c.content.w}×${c.content.h})${c.cut ? `, hides "${c.cut}"` : ''}` });
  for (const o of at.overflow) if (!had.has(o.key)) out.push({ kind: 'overflow', key: o.key, what: `${o.where} is ${o.by} px wider than the window` });
  for (const p of at.popups) out.push({ kind: 'popup', key: p.key, what: `"${p.text}" off the window (${p.x},${p.y} ${p.w}×${p.h})` });
  return out;
}

// In the page: the screen's large boxes (a tenth of the window's width or more: cards, maps, tables, the composer,
// frames), by path, with their sizes. Compared between a window resized in place and the same screen opened fresh at
// that size: one that kept its old size didn't reflow.
export function boxesOf(app) {
  const out = {}, W = innerWidth;
  const pathOf = e => { const p = []; for (let n = e; n && n.parentElement; n = n.parentElement) p.unshift(n.localName + ':' + [...n.parentElement.children].indexOf(n)); return p.join('/'); };
  const walk = (d, key) => {
    for (const e of d.querySelectorAll('body *')) {
      const r = e.getBoundingClientRect();
      if (r.width < W / 10 || r.height < 24) continue;
      const cs = d.defaultView.getComputedStyle(e);
      if (cs.position === 'fixed' && e.closest('[data-side],[role=menu],[role=listbox],[role=tooltip],[role=dialog]')) continue;
      out[key + '|' + pathOf(e)] = { w: Math.round(r.width), h: Math.round(r.height), text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40), tag: e.localName };
      if (e.localName === 'iframe') { try { if (e.contentDocument && e.contentDocument.body) walk(e.contentDocument, key + '>' + pathOf(e)); } catch (x) { /* another origin */ } }
    }
  };
  walk(window.d1.doc(app), '');
  return out;
}
// Boxes laid out for the size before a resize: the same size as on a fresh open at that size (`prev`), not as on a
// fresh open at this one (`fresh`), where the two differ by more than tol px. A box that differs for another reason
// (a pane she closed on the way) matches neither and isn't the resize's. Outermost first: its insides follow it.
export function reflowProblems(resized, fresh, prev, tol = 8) {
  const out = [];
  const near = (a, b) => Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;
  for (const [k, a] of Object.entries(resized)) {
    const f = fresh[k], p = prev && prev[k];
    if (!f || near(a, f) || (prev && (!p || !near(a, p) || near(f, p)))) continue;
    if (out.some(o => k.startsWith(o.key + '/'))) continue;
    out.push({ kind: 'reflow', key: k, what: `${a.tag} "${a.text}" kept its size from before the resize: ${a.w}×${a.h}, ${f.w}×${f.h} opened at this size` });
  }
  return out.slice(0, 20);
}
