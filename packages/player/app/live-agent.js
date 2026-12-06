// Step agent for a live app (demo.json liveApps): loaded first in the live app's own window, which the player shows in
// a frame. It does the player's steps with real DOM events, so the app's own code answers them, and it passes the
// presenter's ⌥ keys back to the player, which can't see keys pressed inside another origin's frame.
//   player → app: { d1live: 'step', id, step, fast }      app → player: { d1live: 'done', id, ok, error }
//   app → player: { d1live: 'ready' } on load, { d1live: 'key', code, key, altKey, ctrlKey, metaKey, shiftKey },
//   { d1live: 'chrome', title, icon } on load and whenever the app changes its title or icon (the player's tab shows them)
// A step is one of { click: "text" | { text, nth, role, name, sel } }, { type: "text", ms }, { press: "Enter" },
// { wait: ms }, { scrollTo: <click target> }, { set: <click target>, value } (a slider or field's value, with its input
// event), { hover: <click target> } (the pointer comes to rest on it: a submenu opens, nothing is chosen). A click waits for its control (up to step.timeout, 10 s), so steps can follow page loads.
// A step with frame: true is done in the app's visible frame that has this agent too (an extension canvas, say): the
// agent there does it and answers here; ⌥ keys pressed in it come up through here to the player.
(() => {
  if (window.parent === window || window.__d1live) return;
  // How many of this window's own prompts went out (⌥P types the next one): counted from the app's own messages to its
  // backend, so every window keeps its own count, however many viewers share one backend. The first prompt is the new
  // session's submit plus its first send; each later one is a send to that session.
  let promptSid = null, promptsSent = 0;
  try {
    const wsSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (d) {
      try { if (typeof d === 'string' && /"type":"(submit_session_warmup|send_message)"/.test(d)) { const m = JSON.parse(d);
        if (m.type === 'submit_session_warmup' && !promptSid) promptSid = m.request_id;
        else if (m.type === 'send_message' && promptSid && m.session_id === promptSid) promptsSent++; } } catch (e) {}
      return wsSend.call(this, d);
    };
  } catch (e) {}
  window.__d1live = true;
  const parent = window.parent;
  const send = m => parent.postMessage({ d1live: true, ...m }, '*');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const visible = el => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; };
  const ROLE_TAGS = { button: 'button', link: 'a[href]', tab: '', textbox: 'input,textarea,[contenteditable="true"]', menuitem: '', option: 'option' };
  const nameOf = el => norm(el.getAttribute('aria-label') || el.innerText || el.value || el.title || '');

  function candidates(q) {
    if (typeof q === 'string') q = { text: q };
    let els;
    if (q.sel) els = [...document.querySelectorAll(q.sel)];
    else if (q.role) {
      const sel = [`[role="${q.role}"]`, ROLE_TAGS[q.role]].filter(Boolean).join(',');
      els = [...document.querySelectorAll(sel)];
      if (q.name !== undefined) els = els.filter(e => q.name instanceof RegExp ? q.name.test(nameOf(e)) : nameOf(e) === q.name || nameOf(e).startsWith(q.name));
    } else {
      // By its words: the innermost elements whose text is exactly that (a label inside its button counts once).
      // From its text nodes up (a few levels), so a big page isn't read whole on every look.
      const set = new Set();
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const t = norm(n.data);
        if (!t || !q.text.includes(t)) continue;
        let e = n.parentElement;
        for (let i = 0; e && i < 6; i++, e = e.parentElement) { const it = norm(e.innerText); if (it === q.text) { set.add(e); break; } if (it.length > q.text.length) break; }
      }
      for (const e of document.querySelectorAll('[aria-label]')) if (e.getAttribute('aria-label') === q.text) set.add(e);
      // None with exactly those words: the start of a longer label ("feat(web): add Traditional Chinese …").
      if (!set.size) { const w2 = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w2.nextNode(); n; n = w2.nextNode()) if (norm(n.data).includes(q.text) && n.parentElement) set.add(n.parentElement); }
      const all = [...set];
      els = all.filter(e => !all.some(o => o !== e && e.contains(o))).sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    }
    if (q.text !== undefined && (q.sel || q.role)) els = els.filter(e => norm(e.innerText) === q.text);
    return els.filter(visible);
  }
  function pick(q) {
    const els = candidates(q);
    const n = typeof q === 'object' && q.nth !== undefined ? q.nth : 0;
    return els[n < 0 ? els.length + n : n] || null;
  }
  async function waitFor(q, timeout) {
    const t0 = Date.now();
    for (;;) { const el = pick(q); if (el) return el; if (Date.now() - t0 > timeout) throw new Error('not found: ' + JSON.stringify(q)); await sleep(50); }
  }
  // Brought to the top of the list it's in, by scrolling that list only. scrollIntoView also scrolls the page itself
  // (even one that hides its overflow) when the list can't go far enough, which moved the whole app up under the
  // window controls.
  function toTop(el, behavior) {
    let c = el.parentElement;
    while (c && c !== document.body && !(c.scrollHeight > c.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(c).overflowY))) c = c.parentElement;
    if (c && c !== document.body) c.scrollBy({ top: el.getBoundingClientRect().top - c.getBoundingClientRect().top, behavior });
  }
  // A real click's events, at the control's centre, on what's on top there (as the pointer would be).
  function click(el) {
    // Scrolled to only when its centre is off the screen: a list that's still settling isn't moved for nothing.
    { const q = el.getBoundingClientRect(), cx = q.left + q.width / 2, cy = q.top + q.height / 2; if (cx < 0 || cy < 0 || cx > innerWidth || cy > innerHeight) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    const t = top && el.contains(top) ? top : el;
    const o = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    const p = { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    t.dispatchEvent(new PointerEvent('pointerover', p)); t.dispatchEvent(new MouseEvent('mouseover', o));
    t.dispatchEvent(new PointerEvent('pointerdown', { ...p, buttons: 1 })); t.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 1 }));
    const f = t.closest('button,a,input,textarea,select,[tabindex],[contenteditable="true"]'); if (f) f.focus({ preventScroll: true });
    t.dispatchEvent(new PointerEvent('pointerup', p)); t.dispatchEvent(new MouseEvent('mouseup', o));
    t.dispatchEvent(new MouseEvent('click', o));
    // No pointer stays behind (⌥N has none): leave, so a hover tooltip on the control doesn't stay on screen.
    t.dispatchEvent(new PointerEvent('pointerout', p)); t.dispatchEvent(new MouseEvent('mouseout', o));
    for (let e = t; e && e !== document.body; e = e.parentElement) { e.dispatchEvent(new PointerEvent('pointerleave', { ...p, bubbles: false })); e.dispatchEvent(new MouseEvent('mouseleave', { ...o, bubbles: false })); }
  }
  // A field to type in (focused, it keeps the caret and what's typed).
  const typeable = el => !!el && (el.isContentEditable || el.localName === 'textarea' || el.localName === 'select' || (el.localName === 'input' && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(el.type)));
  // After steps done out of sight (⌥P builds the screen in a hidden frame), no control keeps the focus a click gave
  // it: shown and given focus later, the frame would hand that control a focus with no pointer down, and the app
  // would take it for the keyboard (its tooltip opens, its hover look stays). ⌥N arrival has none either.
  // The control it was released from is kept: a key step that follows gets it back first (M37), as a real click would
  // have left it focused.
  let rested = null;
  // A step the player called off (⌥P during it): typing and waits stop at once.
  let stops = 0;
  const stopped = my => { if (stops !== my) throw new Error('stopped'); };
  function rest() { const a = document.activeElement; if (a && a !== document.body && !typeable(a)) { rested = a; a.blur(); } }
  function editable() {
    const a = document.activeElement;
    if (a && (a.isContentEditable || a.localName === 'textarea' || (a.localName === 'input' && /^(text|search|email|url|)$/.test(a.type)))) return a;
    return [...document.querySelectorAll('[contenteditable="true"],textarea')].find(visible) || null;
  }
  // Typing the app's own editor sees: insertText at the caret, so its editor state updates as with a keyboard.
  async function type(text, ms, into) {
    const el = into ? await waitFor(into, 10000) : editable();
    if (!el) throw new Error('nowhere to type');
    if (document.activeElement !== el && !el.contains(document.activeElement)) {
      el.focus();
      if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    }
    const chunks = ms > 0 ? [...text] : [text];
    const my = stops;
    for (const ch of chunks) {
      stopped(my);
      if (!document.execCommand('insertText', false, ch)) {
        el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: ch }));
        if ('value' in el && !el.isContentEditable) el.value += ch;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
      }
      if (ms > 0) await sleep(ch === ' ' ? ms * 1.4 : /[.,?!]/.test(ch) ? ms * 4 : ms);
    }
  }
  function press(key) {
    if (rested && (!document.activeElement || document.activeElement === document.body) && rested.isConnected && visible(rested)) rested.focus({ preventScroll: true });
    rested = null;
    const t = document.activeElement || document.body;
    const code = key.length === 1 ? 'Key' + key.toUpperCase() : key;
    const o = { key, code, bubbles: true, cancelable: true, composed: true };
    const down = t.dispatchEvent(new KeyboardEvent('keydown', o));
    if (down && key.length === 1) t.dispatchEvent(new KeyboardEvent('keypress', o));
    t.dispatchEvent(new KeyboardEvent('keyup', o));
  }
  // Frames inside the app that run this agent too, and their steps in flight.
  const readyKids = new Set(), kidWaits = new Map(); let kidSeq = 0;
  const visibleFrame = () => [...document.querySelectorAll('iframe')].filter(f => f.contentWindow && readyKids.has(f.contentWindow) && visible(f))
    .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); return rb.width * rb.height - ra.width * ra.height; })[0] || null;
  async function inFrame(s, fast, timeout) {
    const t0 = Date.now(); let f;
    while (!(f = visibleFrame())) { if (Date.now() - t0 > timeout) throw new Error('no frame for ' + JSON.stringify(s)); await sleep(50); }
    const id = ++kidSeq, { frame, ...inner } = s;
    const done = new Promise((res, rej) => { kidWaits.set(id, { win: f.contentWindow, res, rej }); setTimeout(() => { if (kidWaits.delete(id)) rej(new Error('frame step timed out')); }, timeout + 5000 + (fast ? 0 : (inner.wait || 0) + (inner.type ? inner.type.length * (inner.ms ?? 28) * 4 : 0))); });
    f.contentWindow.postMessage({ d1live: 'step', id, step: inner, fast }, '*');
    return done;
  }
  async function step(s, fast) {
    const timeout = s.timeout || 10000;
    if (s.frame) return inFrame(s, fast, timeout);
    if (s.scrollTo !== undefined) { const el = await waitFor(s.scrollTo, timeout); toTop(el, fast ? 'auto' : 'smooth'); return sleep(fast ? 50 : 700); }
    if (s.set !== undefined) {
      const el = await waitFor(s.set, timeout);
      const proto = Object.getPrototypeOf(el), d = Object.getOwnPropertyDescriptor(proto, 'value');
      if (d && d.set) d.set.call(el, String(s.value)); else el.value = String(s.value);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (s.wait !== undefined) { const my = stops; for (let t = fast ? 0 : s.wait; t > 0; t -= 50) { stopped(my); await sleep(Math.min(50, t)); } return; }
    if (s.hover !== undefined) {
      // Enter, then move, with no leave: what a resting pointer sends, so a menu item opens its submenu.
      const el = await waitFor(s.hover, timeout), r = el.getBoundingClientRect(), at = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      const P = o => new PointerEvent(o.t, { ...at, bubbles: o.b, pointerId: 1, pointerType: 'mouse', isPrimary: true }), M = o => new MouseEvent(o.t.replace('pointer', 'mouse'), { ...at, bubbles: o.b });
      el.dispatchEvent(P({ t: 'pointerover', b: true })); el.dispatchEvent(M({ t: 'pointerover', b: true }));
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) { n.dispatchEvent(P({ t: 'pointerenter', b: false })); n.dispatchEvent(M({ t: 'pointerenter', b: false })); }
      el.dispatchEvent(P({ t: 'pointermove', b: true })); el.dispatchEvent(M({ t: 'pointermove', b: true }));
      return sleep(fast ? 50 : 300);
    }
    if (s.click !== undefined) { rested = null; return click(await waitFor(s.click, timeout)); }
    if (s.type !== undefined) return type(s.type, fast ? 0 : (s.ms ?? 28), s.into);
    if (s.press !== undefined) return press(s.press);
    throw new Error('unknown step ' + JSON.stringify(s));
  }
  // Quiet: nothing on the page changed for a moment (fast steps wait for it, so each lands on the screen it was
  // written for, not on the one before it).
  const quiet = (gap = 250, max = 2000) => new Promise(res => {
    let t; const t0 = Date.now();
    const done = () => { mo.disconnect(); clearTimeout(t); clearTimeout(cap); res(); };
    const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, gap); });
    mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    t = setTimeout(done, gap); const cap = setTimeout(done, Math.max(0, max - (Date.now() - t0)));
  });
  let chain = Promise.resolve();
  addEventListener('message', e => {
    if (!e.data || !e.data.d1live) return;
    if (e.source !== parent) {
      const m = e.data;
      // Only this document's own frames that run the agent: nothing else can step the player.
      if (m.d1live === 'ready') { if ([...document.querySelectorAll('iframe')].some(f => f.contentWindow === e.source)) readyKids.add(e.source); }
      else if (m.d1live === 'key') { if (readyKids.has(e.source)) send(m); }
      else if (m.d1live === 'done') { const w = kidWaits.get(m.id); if (w && w.win === e.source) { kidWaits.delete(m.id); m.ok ? w.res() : w.rej(new Error(m.error)); } }
      else if (m.d1live === 'focus') { const w = kidWaits.get(m.id); if (w && w.win === e.source) { kidWaits.delete(m.id); w.res(m.field); } }
      return;
    }
    const m = e.data;
    if (m.d1live === 'stop') {
      stops++;
      // A step in a canvas frame stops there too, and its wait here fails now.
      for (const f of document.querySelectorAll('iframe')) if (f.contentWindow && readyKids.has(f.contentWindow)) f.contentWindow.postMessage({ d1live: 'stop' }, '*');
      for (const [id, w] of [...kidWaits]) { kidWaits.delete(id); w.rej(new Error('stopped')); }
      return;
    }
    // Which field has focus here (a canvas frame answers its parent's question).
    if (m.d1live === 'focus?') return send({ d1live: 'focus', id: m.id, field: document.activeElement && document.activeElement.id || '' });
    // Where the presenter is, for ⌥P: the New page, a session, or a session with its canvas open; and the field focused
    // in a canvas, if that's where she is.
    if (m.d1live === 'sent?') return (async () => {
      const inSession = /\/(workspaces|sessions)\//.test(location.pathname);
      const canvas = visibleFrame();
      let field = '';
      if (canvas && document.activeElement === canvas) {
        const id = 'f' + (++kidSeq);
        field = await new Promise((res, rej) => { kidWaits.set(id, { win: canvas.contentWindow, res, rej }); canvas.contentWindow.postMessage({ d1live: 'focus?', id }, '*'); setTimeout(() => { if (kidWaits.delete(id)) res(''); }, 500); }).catch(() => '');
      }
      send({ d1live: 'done', id: m.id, ok: true, sent: promptsSent, context: !inSession ? 'new' : canvas ? 'canvas' : 'session', field });
    })();
    if (m.d1live === 'step') chain = chain.then(async () => { if (held) await held.ready; }).then(async () => { await step(m.step, m.fast); if (m.fast) { await quiet(); rest(); } }).then(() => send({ d1live: 'done', id: m.id, ok: true }), err => send({ d1live: 'done', id: m.id, ok: false, error: String(err && err.message || err) }));
  });
  // A presenter key that's a dead key on her layout (⌥N is ˜ on a US Mac) brings a composition preventDefault can't stop:
  // its character would land in the field she's in, or in the one the next step types into. Until the key comes up
  // (60 ms at most) the field she's in lets go of focus, text arriving anywhere is turned away, and steps wait; then the
  // field gets focus and its caret back. shell.js holdDeadKey does the same for captured apps.
  let held = null;
  const holdDeadKey = () => {
    if (held) return;
    let el = document.activeElement;
    if (!el || el === document.body || !(el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName))) el = null;
    const sel = getSelection(), range = el && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const at = el && 'selectionStart' in el ? [el.selectionStart, el.selectionEnd] : null;
    if (el) el.blur();
    let done;
    const back = () => {
      if (!held) return;
      held = null; removeEventListener('keyup', back, true); clearTimeout(t);
      if (el && el.isConnected && document.activeElement !== el) {
        el.focus({ preventScroll: true });
        try { if (at) el.setSelectionRange(at[0], at[1]); else if (range) { sel.removeAllRanges(); sel.addRange(range); } } catch (x) {}
      }
      done();
    };
    const t = setTimeout(back, 60);
    held = { ready: new Promise(r => { done = r; }) };
    addEventListener('keyup', back, true);
  };
  const turnAway = e => { if (!held || deleting) return; if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'compositionstart' && e.target && e.target.blur) e.target.blur(); };
  for (const type of ['beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'keypress']) addEventListener(type, turnAway, true);
  // Text that still lands while held (an IME commit puts the field back in focus and skips beforeinput) is taken out
  // again: from a plain field directly, unseen by the page; from an editor (contenteditable) by deleting it, which the
  // editor sees as a delete.
  let deleting = false;
  const takeBack = e => {
    if (!held || deleting || !e.data || !/^insert(Text|CompositionText|FromComposition|ReplacementText)$/.test(e.inputType || '')) return;
    const t = e.target, n = e.data.length;
    if (t && /^(INPUT|TEXTAREA)$/.test(t.tagName)) {
      const p = t.selectionStart;
      if (p >= n && t.value.slice(p - n, p) === e.data) { e.stopImmediatePropagation(); t.value = t.value.slice(0, p - n) + t.value.slice(p); t.setSelectionRange(p - n, p - n); }
    } else if (t && t.isContentEditable) {
      const sel = getSelection();
      deleting = true;
      try { for (let i = 0; i < n; i++) sel.modify('extend', 'backward', 'character'); if (sel.toString() === e.data) document.execCommand('delete'); else sel.collapseToEnd(); } finally { deleting = false; }
    }
    if (t && t.blur) t.blur();
  };
  document.addEventListener('input', takeBack, true);
  // ⌥ keys belong to the player (⌥N, ⌥P, ⌥C, ⌥0…): Ctrl+Alt counts too, as on Windows.
  addEventListener('keydown', e => {
    if (!e.altKey || e.metaKey || /^(Alt|Control|Shift|Meta)/.test(e.code)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Dead' || e.isComposing) holdDeadKey();
    send({ d1live: 'key', code: e.code, key: e.key, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
  }, true);
  // The app's own title and icon, for the player's tab: the player can't read a frame from another origin.
  let shown = '';
  const chrome = () => { const i = document.querySelector('link[rel~="icon"]'), c = { title: document.title, icon: i ? i.href : '' }; if (JSON.stringify(c) !== shown) { shown = JSON.stringify(c); send({ d1live: 'chrome', ...c }); } };
  const ready = () => { send({ d1live: 'ready' }); chrome(); new MutationObserver(chrome).observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true }); };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
})();
