// Architecture B (experiment): the page half of the checkpoint recorder. Runs in every frame before the app's own
// scripts (addInitScript) and once in the page already loaded. It never changes the page's DOM.
//  - Every element gets a recording-scoped id the first time a checkpoint writes it (a WeakMap, so the live DOM isn't
//    touched). The same live node keeps its id in every later checkpoint of this document.
//  - The presenter's own trusted clicks and keys are reported with the ids of what they hit, through __sdEmit.
//  - A click on something the last checkpoint didn't contain (it appeared since) first takes a checkpoint of the page
//    exactly as it was under the pointer, synchronously, before the app sees the click: the trigger is always a node of
//    a captured document.
//  - __sdTake(reason) is one checkpoint: the existing serializer (serialize.js, with ids), plus where JS-placed
//    overlays sat relative to the control that opened them.
// __SER__ is replaced with the serializer's source by record.mjs.
(() => {
  if (window.__sdB) return;
  const SER = __SER__;
  const B = window.__sdB = {
    ids: new WeakMap(), els: new Map(), n: 0, epoch: Math.random().toString(36).slice(2, 7),
    seen: new WeakSet(), cur: null, mutAt: performance.now(), lastAct: null, seq: 0, ck: null,
  };
  window.__sdIdOf = el => {
    let id = B.ids.get(el);
    if (!id) { id = ++B.n; B.ids.set(el, id); B.els.set(id, new WeakRef(el)); }
    if (B.cur) B.cur.add(el);
    return id;
  };
  const byId = id => { const r = B.els.get(id); return r && r.deref(); };
  try {
    new MutationObserver(() => { B.mutAt = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  } catch (e) {}

  const ACT = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=tab],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=treeitem],[role=gridcell],[role=row],[tabindex]';
  const actOf = path => path.find(e => e.matches && e.matches(ACT)) || path[0];
  const text = e => ((e.getAttribute && (e.getAttribute('aria-label') || e.getAttribute('title'))) || e.innerText || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80);

  // Overlays a script placed (Floating UI and friends write top/left/transform inline) that appeared since the last
  // checkpoint, and where they sat from the control that opened them: the player keeps that offset at any size.
  const POPUP = '[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=tree],[role=grid][aria-label]';
  const anchors = () => {
    const t = B.lastAct;
    if (!t || !t.isConnected) return [];
    const tr = t.getBoundingClientRect(), out = [];
    const placed = e => { const s = e.style; return !!(s.top || s.left || s.right || s.bottom || s.transform || s.inset || s.translate); };
    for (const e of document.querySelectorAll('body *')) {
      if (B.seen.has(e) || e.contains(t) || !placed(e)) continue;
      const cs = getComputedStyle(e);
      if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
      const r = e.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (out.some(o => { const p = byId(o.pop); return p && p.contains(e); })) continue;
      // Beside its control, not over it: a dialog placed over the page (centred, or over the row that opened it) isn't
      // anchored to anything.
      if (r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top) continue;
      // An overlay (a menu, a list, a tooltip, a card) right by its control; not a positioned part of the page (a map's
      // labels), which the page's own layout places.
      if (!(e.matches(POPUP) || e.querySelector(POPUP))) continue;
      if (Math.max(r.top - tr.bottom, tr.top - r.bottom, r.left - tr.right, tr.left - r.right) > 32) continue;
      out.push({ pop: window.__sdIdOf(e), trig: window.__sdIdOf(t), dx: r.left - tr.left, dy: r.top - tr.top, rdx: r.right - tr.right, w: r.width, h: r.height, tw: tr.width, th: tr.height });
      if (out.length >= 4) break;
    }
    return out;
  };

  // One checkpoint. The walk is synchronous (the page as it is now); blob reads finish after.
  window.__sdTake = reason => {
    const seq = ++B.seq, t0 = performance.now();
    const prevSeen = B.seen;
    B.cur = new WeakSet();
    const p = SER({ ids: true });
    const ms = performance.now() - t0;
    const done = B.cur; B.cur = null;
    const anc = reason === 'settle' ? anchors() : [];
    B.seen = done;
    const act = document.activeElement && document.activeElement !== document.body ? B.ids.get(document.activeElement) || null : null;
    B.ck = { seq, reason };
    void prevSeen;
    return p.then(r => ({ ...r, seq, reason, epoch: B.epoch, syncMs: Math.round(ms), anchors: anc, focus: act, frameUrl: location.href }));
  };

  const emit = m => { try { if (window.__sdEmit) window.__sdEmit(m); } catch (e) {} };
  const onEvent = ev => {
    if (!ev.isTrusted) return;
    const path = ev.composedPath().filter(e => e && e.nodeType === 1);
    const target = ev.type === 'keydown' ? (document.activeElement || document.body) : path[0];
    if (!target) return;
    const act = ev.type === 'keydown' ? target : actOf(path);
    // Pointer down on a node the last checkpoint didn't write: the page as it is now, before the app reacts.
    if (ev.type === 'pointerdown') {
      if (!B.seen.has(act)) {
        const s0 = performance.now();
        const pr = window.__sdTake('pre');
        emit({ kind: 'pre', seq: B.seq, epoch: B.epoch, ms: Math.round(performance.now() - s0), t: Date.now() });
        pr.then(r => emit({ kind: 'ckpt', ...r })).catch(e => emit({ kind: 'err', where: 'pre', msg: String(e) }));
      }
      return;
    }
    // Typing is in the next checkpoint's form state; only keys that act are triggers.
    if (ev.type === 'keydown' && ev.key.length === 1 && !ev.altKey && !ev.ctrlKey && !ev.metaKey) return;
    if (ev.type === 'keydown' && /^(Shift|Control|Alt|Meta|CapsLock)$/.test(ev.key)) return;
    B.lastAct = act;
    const chain = path.slice(0, 12).map(e => B.ids.get(e) || 0);
    const r = act.getBoundingClientRect ? act.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    emit({
      kind: 'ev', type: ev.type, t: Date.now(), key: ev.key || null, code: ev.code || null,
      mods: { alt: ev.altKey, ctrl: ev.ctrlKey, meta: ev.metaKey, shift: ev.shiftKey },
      x: ev.clientX || 0, y: ev.clientY || 0, act: window.__sdIdOf(act), known: B.seen.has(act), chain,
      tag: act.localName, role: act.getAttribute && act.getAttribute('role'), label: text(act),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], ck: B.ck, epoch: B.epoch,
    });
  };
  for (const t of ['pointerdown', 'click', 'keydown']) window.addEventListener(t, onEvent, true);

  // Hovers she makes: the pointer rests on a control and something new shows (a card, a tooltip, a menu): a trigger
  // like a click, and leaving it is another. Nothing is hovered on her behalf.
  let hov = null, hovT = null;
  const NEWISH = '[role=tooltip],[role=dialog],[role=menu],[role=listbox],[popover]';
  const appeared = since => {
    if (B.mutAt <= since) return false;
    for (const e of document.querySelectorAll('body *')) {
      if (B.seen.has(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      if (e.matches(NEWISH)) return true;
      const p = getComputedStyle(e).position;
      if ((p === 'fixed' || p === 'absolute') && !(hov && hov.el.contains(e))) return true;
    }
    return false;
  };
  const report = (type, el) => {
    B.lastAct = el;
    const r = el.getBoundingClientRect();
    emit({ kind: 'ev', type, t: Date.now(), key: null, code: null, mods: {}, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      act: window.__sdIdOf(el), known: B.seen.has(el), chain: [B.ids.get(el) || 0], tag: el.localName, role: el.getAttribute('role'), label: text(el),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], ck: B.ck, epoch: B.epoch });
  };
  window.addEventListener('pointerover', ev => {
    if (!ev.isTrusted) return;
    const path = ev.composedPath().filter(e => e && e.nodeType === 1);
    const act = actOf(path);
    if (hov && (hov.el === act || hov.el.contains(act))) return;
    if (hov && hov.fired) { const inPop = path.some(e => !B.seen.has(e) && e.matches && e.matches(NEWISH)); if (inPop) return; report('unhover', hov.el); }
    hov = { el: act, t: performance.now(), fired: false };
    clearTimeout(hovT);
    // Only a control the last checkpoint wrote: a hover on what's new is part of the change she's looking at.
    if (!B.seen.has(act)) return;
    const h = hov;
    hovT = setTimeout(() => { if (hov === h && h.el.matches(':hover') && appeared(h.t)) { h.fired = true; report('hover', h.el); } }, 700);
  }, true);
  window.addEventListener('pointerdown', () => { if (hov) { hov.fired = false; hov = null; clearTimeout(hovT); } }, true);

  // Is the page quiet? For the recorder's settle wait.
  window.__sdQuiet = busy => {
    let anims = 0;
    try { anims = document.getAnimations().filter(a => a.playState === 'running' && a.effect && isFinite(a.effect.getComputedTiming().endTime)).length; } catch (e) {}
    let busyNow = null;
    const body = document.body ? document.body.innerText : '';
    for (const b of busy || []) {
      if (b.text && body.includes(b.text)) { busyNow = b.text; break; }
      if (b.sel) { const e = document.querySelector(b.sel); if (e && e.getClientRects().length) { busyNow = b.sel; break; } }
    }
    return { mut: Math.round(performance.now() - B.mutAt), anims, busy: busyNow, fonts: document.fonts ? document.fonts.status : 'loaded', ready: document.readyState };
  };
})();
