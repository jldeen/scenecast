// Architecture B (experiment): the checkpoint player. Each state is a complete captured document (cp/<id>.html, no
// scripts); a transition loads the next one in a hidden frame and swaps when it's ready, so nothing half-styled shows.
// A click or key does what she did on that screen when it hits the very node she hit (its data-sdn id), nothing
// else: no selectors, no borrowing from other screens. Presenter keys: ⌥N (or Ctrl+Alt+N) the next step of the
// recorded path, ⌥0 back to the start.
(() => {
  const P = { flow: null, cur: null, cursor: 0, front: document.getElementById('f0'), back: document.getElementById('f1'), byFrom: {}, dead: [], times: [], busy: null, queue: [] };
  window.__sd = P;
  const deep = (root, sel) => {
    const out = [...root.querySelectorAll(sel)];
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot) out.push(...deep(e.shadowRoot, sel));
    return out;
  };
  const POPUP = '[role=menu],[role=listbox],[role=tooltip],[role=dialog],[role=tree],[role=grid][aria-label]';
  const byId = (doc, id) => doc.querySelector(`[data-sdn="${id}"]`) || deep(doc, `[data-sdn="${id}"]`)[0] || null;

  // Where a script had placed an overlay from the control that opened them: kept at any window size. Like the app's
  // own placement (Floating UI's flip and size): on the side it opened, flipped when the other side has more room,
  // and shortened to the room there is; never over its control.
  const anchor = (doc, st) => {
    for (const a of st.anchors || []) {
      const pop = byId(doc, a.pop), trig = byId(doc, a.trig);
      if (!pop || !trig) continue;
      // Recorded over its control (a dialog over the row that opened it): not anchored.
      const tw = a.tw != null ? a.tw : a.w - a.rdx + a.dx, th = a.th != null ? a.th : Math.min(48, Math.max(1, a.dy));
      if (a.dx < tw && a.dx + a.w > 0 && a.dy < th && a.dy + a.h > 0) continue;
      // Only an overlay right by its control (a menu, a list, a tooltip, a card), not a positioned part of the page.
      if (Math.max(a.dy - th, -(a.dy + a.h), a.dx - tw, -(a.dx + a.w)) > 32 || !(pop.matches(POPUP) || pop.querySelector(POPUP))) continue;
      pop.style.translate = ''; pop.style.maxHeight = ''; pop.style.overflowY = '';
      // As wide as its control when it was (both edges lined up): it follows the control's width.
      if (Math.abs(a.dx) < 2 && Math.abs(a.rdx) < 2) { pop.style.boxSizing = 'border-box'; pop.style.width = `${trig.getBoundingClientRect().width}px`; }
      const pr = pop.getBoundingClientRect(), tr = trig.getBoundingClientRect();
      const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight;
      let x = Math.abs(a.rdx) < Math.abs(a.dx) ? tr.right + a.rdx - pr.width : tr.left + a.dx;
      if (pr.width < vw) x = Math.max(4, Math.min(x, vw - pr.width - 4));
      let y = tr.top + a.dy;
      const below = a.dy >= tr.height - 2, gap = below ? a.dy - tr.height : -(a.dy + pr.height);
      if (y + pr.height > vh - 4 || y < 4) {
        const roomBelow = vh - tr.bottom - gap - 4, roomAbove = tr.top - gap - 4;
        const down = below ? roomBelow >= pr.height || roomBelow >= roomAbove : !(roomAbove >= pr.height || roomAbove >= roomBelow);
        const room = down ? roomBelow : roomAbove;
        y = down ? tr.bottom + gap : tr.top - gap - Math.min(pr.height, room);
        if (pr.height > room) { pop.style.maxHeight = `${Math.max(80, Math.floor(room))}px`; pop.style.overflowY = 'auto'; }
      }
      const dx = x - pr.left, dy = y - pr.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) pop.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
    }
  };

  // What the serializer wrote as markers: scroll offsets, open popovers and modals, canvases.
  const restore = (doc, st) => {
    for (const e of deep(doc, '[data-d1-scroll]')) { const [t, l] = e.getAttribute('data-d1-scroll').split(',').map(Number); e.scrollTop = t; e.scrollLeft = l; }
    if (st.scroll && doc.scrollingElement) doc.scrollingElement.scrollTo(st.scroll.left || 0, st.scroll.top || 0);
    for (const e of deep(doc, '[data-d1-popover]')) try { e.showPopover(); } catch (x) {}
    for (const e of deep(doc, 'dialog[data-d1-modal]')) try { if (e.open) e.close(); e.showModal(); } catch (x) {}
    for (const c of deep(doc, 'canvas[data-d1-canvas]')) {
      const img = new Image();
      img.onload = () => { try { c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); } catch (x) {} };
      img.src = new URL(c.getAttribute('data-d1-canvas'), doc.baseURI).href;
    }
    anchor(doc, st);
  };

  // Hovers she made: resting on the control shows its recorded screen; leaving the control (and what it showed) goes
  // back to the screen it came from.
  const hoverEdge = path => {
    const ids = path.map(e => +(e.getAttribute && e.getAttribute('data-sdn')) || 0);
    return (P.byFrom[P.cur] || []).find(e => e.type === 'hover' && ids.includes(e.act));
  };
  let hoverT = null;
  function onOver(ev) {
    if (P.hovering) return;
    const e = hoverEdge(ev.composedPath().filter(x => x && x.nodeType === 1));
    clearTimeout(hoverT);
    if (!e) return;
    const from = P.cur;
    hoverT = setTimeout(() => run(async () => { if (P.cur !== from) return; await show(e.to, { by: 'hover' }); P.hovering = { from, act: e.act, state: e.to }; }), 250);
  }
  function onMove(ev) {
    const h = P.hovering;
    if (!h || P.cur !== h.state) { P.hovering = null; return; }
    const doc = P.front.contentDocument;
    const boxes = [byId(doc, h.act), ...((P.flow.states[h.state].anchors || []).map(a => byId(doc, a.pop)))].filter(Boolean).map(e => e.getBoundingClientRect());
    const inside = boxes.some(r => ev.clientX >= r.left - 4 && ev.clientX <= r.right + 4 && ev.clientY >= r.top - 4 && ev.clientY <= r.bottom + 4);
    if (inside) return;
    P.hovering = null;
    const back = (P.byFrom[h.state] || []).find(e => e.type === 'unhover' && e.act === h.act);
    run(() => show(back ? back.to : h.from, { by: 'unhover' }));
  }
  const wire = doc => {
    doc.addEventListener('mouseover', onOver, true);
    doc.addEventListener('mousemove', onMove, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey, true);
    doc.addEventListener('submit', e => e.preventDefault(), true);
    doc.addEventListener('auxclick', e => e.preventDefault(), true);
  };

  const load = (frame, file) => new Promise(res => {
    frame.onload = () => res();
    frame.src = file;
  });

  async function show(id, how = {}) {
    if (!P.flow.states[id]) return;
    const t0 = performance.now();
    const st = P.flow.states[id];
    const b = P.back;
    await load(b, st.file);
    const doc = b.contentDocument;
    try { await doc.fonts.ready; } catch (x) {}
    wire(doc);
    restore(doc, st);
    await new Promise(r => requestAnimationFrame(() => r()));
    b.className = 'front'; P.front.className = 'back';
    [P.front, P.back] = [b, P.front];
    P.back.removeAttribute('src');
    P.cur = id;
    P.times.push({ id, ms: Math.round(performance.now() - t0), how: how.by || '' });
    window.__sdState = { state: id, cursor: P.cursor, at: Date.now() };
    try { P.front.contentWindow.focus(); } catch (x) {}
  }

  // A streamed answer: its recorded changes played with their timing (rrweb), over the screen it started on, then the
  // checkpoint it ended on. The replay's frame fills the window, so it reflows as the checkpoints do.
  let rrLoaded = null;
  const loadRr = () => rrLoaded || (rrLoaded = new Promise((res, rej) => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'rrweb/rrweb.css'; document.head.appendChild(l);
    const st = document.createElement('style');
    st.textContent = '.sd-stream{position:fixed;inset:0;z-index:2;background:#fff;overflow:hidden}.sd-stream .replayer-wrapper{width:100%;height:100%;transform:none!important}.sd-stream iframe{width:100%!important;height:100%!important;border:0!important;display:block}.replayer-mouse,.replayer-mouse-tail{display:none!important}';
    document.head.appendChild(st);
    const sc = document.createElement('script'); sc.src = 'rrweb/rrweb.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc);
  }));
  async function playStream(e) {
    try { await playSegment(e); } catch (x) { console.error(x); document.querySelectorAll('.sd-stream').forEach(b => b.remove()); await show(e.to, { by: 'stream-failed' }); }
  }
  async function playSegment(e) {
    const t0 = performance.now();
    const [seg] = await Promise.all([fetch(e.stream.file).then(r => r.json()), loadRr()]);
    const box = document.createElement('div'); box.className = 'sd-stream'; document.body.appendChild(box);
    const r = new rrweb.Replayer(seg, { root: box, mouseTail: false, showWarning: false, skipInactive: false, triggerFocus: false });
    window.__sdStream = { edge: e, startedMs: Math.round(performance.now() - t0) };
    await new Promise(res => { r.on('finish', res); r.play(e.stream.startAt); setTimeout(res, e.stream.ms + 5000); });
    await show(e.to, { by: 'stream' });
    box.remove();
    window.__sdStream = { ...window.__sdStream, doneMs: Math.round(performance.now() - t0) };
  }
  const go = e => run(async () => { follow(e.to); if (e.stream && e.stream.file) await playStream(e); else await show(e.to, { by: e.type }); });

  // One transition at a time; presses made meanwhile wait their turn.
  // A step that fails is logged and the next one still runs.
  const run = fn => {
    P.queue.push(fn);
    if (!P.busy) P.busy = (async () => { try { while (P.queue.length) { try { await P.queue.shift()(); } catch (e) { console.error(e); } } } finally { P.busy = null; } })();
  };

  const follow = to => {
    const path = P.flow.path;
    if (path[P.cursor + 1] && path[P.cursor + 1].state === to) P.cursor++;
    else { const j = path.findIndex((p, k) => k >= P.cursor && p.state === to); if (j >= 0) P.cursor = j; }
  };

  function onClick(ev) {
    const path = ev.composedPath().filter(e => e && e.nodeType === 1);
    const ids = path.map(e => +(e.getAttribute && e.getAttribute('data-sdn')) || 0);
    let best = null, bi = Infinity;
    for (const e of P.byFrom[P.cur] || []) {
      if (e.type !== 'click' || e.noop) continue;
      const i = ids.indexOf(e.act);
      if (i >= 0 && i < bi) { best = e; bi = i; }
    }
    if (best) { ev.preventDefault(); ev.stopPropagation(); go(best); return; }
    if (path.some(e => e.localName === 'a' && e.hasAttribute('href'))) ev.preventDefault();
    const t = path[0];
    P.dead.push({ state: P.cur, tag: t && t.localName, text: t && (t.getAttribute('aria-label') || t.textContent || '').trim().slice(0, 60) });
  }

  const presenter = ev => (ev.altKey && !ev.metaKey) || (ev.ctrlKey && ev.altKey);
  function onKey(ev) {
    if (presenter(ev)) {
      if (ev.code === 'KeyN') { ev.preventDefault(); ev.stopPropagation(); run(next); return; }
      if (ev.code === 'Digit0') { ev.preventDefault(); ev.stopPropagation(); run(reset); return; }
    }
    const e = (P.byFrom[P.cur] || []).find(x => x.type === 'keydown' && !x.noop && x.key === ev.key);
    if (e) { ev.preventDefault(); go(e); }
  }

  async function next() {
    const path = P.flow.path;
    if (!path[P.cursor] || path[P.cursor].state !== P.cur) {
      const j = path.findIndex((p, k) => k >= P.cursor && p.state === P.cur);
      if (j >= 0) P.cursor = j;
      else return show(path[P.cursor].state, { by: 'next' });
    }
    if (P.cursor + 1 >= path.length) return;
    const from = path[P.cursor].state, to = path[P.cursor + 1].state;
    P.cursor++;
    const e = (P.byFrom[from] || []).find(x => x.to === to && x.stream && x.stream.file);
    if (e) await playStream(e); else await show(to, { by: 'next' });
  }
  async function reset() { P.cursor = 0; await show(P.flow.path[0].state, { by: 'reset' }); }

  P.go = id => new Promise(r => run(async () => { await show(id, { by: 'go' }); r(); }));
  addEventListener('keydown', onKey, true);
  addEventListener('resize', () => { const d = P.front.contentDocument; if (d && P.cur) anchor(d, P.flow.states[P.cur]); });

  fetch('flow.json').then(r => r.json()).then(f => {
    P.flow = f;
    for (const e of f.edges) (P.byFrom[e.from] = P.byFrom[e.from] || []).push(e);
    run(reset);
  });
})();
