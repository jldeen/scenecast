// Recorder (driver side), inlined by build.mjs after driver.js. A person (or an agent) runs the demo once in
// Chrome; this watches every app tab through capture/recorder-page.js and, for each action:
//   typing     after a pause in typing (or before Enter / a click), the screen with the text in the box
//   Enter      held back by the page, the typed screen captured, then Enter pressed here and what it changed captured
//   click      what it changed, frame by frame while it changes, then the settled screen
//   Escape     the same, recorded as the screen's esc
// A change that keeps changing for streamMinMs over streamMinFrames frames (an AI answer streaming in) is kept as
// a stream (its frames replay at their real times); anything quicker is a plain move to the next state. A screen
// that's the same as one already captured (same text, same open/selected/checked controls, same field values)
// reuses that state, so closing a pane goes back to the screen before it.
// Checkpoint recording (record.mode "checkpoints", docs/recorder.md): what she does and nothing else. No side states
// are swept and nothing is reached again in another window; a step's screen is saved once the page is quiet (no change,
// request or animation for quietMs, nothing busy); a screen is the same as one already saved only if its documents are
// (the serializer's output, its ids aside: ckHash), never by its words; each recorded control names the node it hit
// (sdn); and a click on something the last save of the page didn't have saves the page as she saw it first.
// Side paths (recordSide): hovers (the hover audit), zoom (the page at other browser zooms), list (every row of a
// virtualized list). recordStop posts the recording to the receiver (recording.json in the raw folder); the kit's
// compile/flow.mjs turns it into flow.json.
const RECX = o => `(${REC_PAGE})(${JSON.stringify(o || {})})`;
const REC = { on: false };
const rslug = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'x';
const rlogr = msg => { const l = `${((Date.now() - (REC.t0 || Date.now())) / 1000).toFixed(1)}s ${msg}`; (REC.log = REC.log || []).push(l); if (REC.log.length > 400) REC.log.shift(); return rlog('rec: ' + msg); };
const recApp = id => { const A = REC.apps.find(a => a.id === id); if (!A) throw new Error('no app ' + id); return A; };
// The take's timeline (recording.json "timeline", summed up in "timing"): one entry per span of the recorder's work,
// wall clock, in ms from the start. what: start.ready, start.capture (each app's start screen), action (a click, Enter
// or Escape: from the action until its screen was captured; productMs is the product's own part, an answer
// streaming), typed, sweep (one kind of side state on one screen: why start | screen | side, waits: its deliberate
// waits), held (the presenter's action waiting for the recorder), stop. The rest of the take is the presenter's.
const recTl = (what, t0, meta = {}) => { const e = { what, at: t0 - REC.t0, ms: Date.now() - t0, ...meta }; (REC.tl = REC.tl || []).push(e); if (REC.tl.length > 5000) REC.tl.shift(); return e; };

// Leave out (the capture browser only: host-ops capLeaveOut puts its gate in globalThis): nothing is saved that shows
// what she leaves out of the replica. Each snapshot, hover's parts and stream frame is checked first; one that shows it
// isn't saved, and the gate refuses every save after it (the run stops at its next step).
const recLeave = () => globalThis.__stuntdoubleLeaveOut || null;
// Her own status (the capture browser only: host-ops capOwnStatus): before a screen of an app whose pack names her
// status control is saved, it must show what the recording does (Teams: Available); read again for a while, else the
// take stops there. First, so Leave out's check reads the screen as it's saved.
const recOwn = () => globalThis.__stuntdoubleOwnStatus || null;
const recNotice = () => globalThis.__stuntdoubleNotices || null;
const recCounts = () => globalThis.__stuntdoubleCounts || null;
// The recording's own hovers (the capture browser only: host-ops capHoverFloor): per app, the controls the demo's
// recording has a hover for. The hovers sweep never skips them for their kind, tries them twice, and says how each went.
const recFloor = () => globalThis.__stuntdoubleHoverFloor || null;
const recAppOfPage = p => { if (REC.quick && REC.quick.pages.has(p)) return REC.quick.pages.get(p); const A = (REC.apps || []).find(a => a.page === p); return A ? A.id : REC.active; };
const recAppOfState = s => { const st = REC.states && REC.states[String(s || '').replace(/^click-/, '')]; return st ? st.app : REC.active; };
if (!H.leaveGated) {
  const snap0 = H.snap, post0 = H.post;
  H.snap = async (p, id, opts) => { if (REC.lost) throw new Error(`a screen wasn't saved: ${REC.lost.state} (${REC.lost.why})`); if (REC.unrestored) throw new Error(`a screen wasn't put back: ${REC.unrestored.state} after its ${REC.unrestored.after} (${REC.unrestored.left})`);
    // A page's first save after it loads (a new screen's; a list's or a sweep's after the click audit reloaded it,
    // admin's bell back without its count yet) waits for the counts its recording shows (capCounts): else a note.
    { const C = recCounts(); if (C) { const app = recAppOfPage(p); const r = await C.gate(p, app, id).catch(() => null); if (r && r.missing.length) for (const m of r.missing) REC.notes.push(`${app}: "${m.base}" shows no count; the recording has "${m.name}"`); } } const N = recNotice(); if (N) await N.gate(p, recAppOfPage(p), id); const O = recOwn(); if (O) await O.gate(p, recAppOfPage(p), id); const L = recLeave(); if (L) await L.gate(p, recAppOfPage(p), id); return snap0(p, id, opts); };
  H.post = async (path, data) => {
    const O = recOwn();
    if (O && path === '/hover') O.after();
    const L = recLeave();
    if (L && path === '/hover' && data && data.parts && data.parts.length) { const app = recAppOfState(data.page), A = (REC.apps || []).find(a => a.id === app); await L.gateHtml(data.parts.join('\n'), app, `hover ${data.page} ${data.n}`, A && A.page); }
    return post0(path, data);
  };
  H.leaveGated = true;
}

async function recFrameKey(p, f) { if (f === p.mainFrame()) return null; const keys = await frameKeys(p); return keys.get(f) || null; }
const withFrame = (m, fk) => fk ? { frame: fk, ...m } : m;
// The recorder's own small calls into each frame: one with no script context yet is skipped (it's asked again next
// time), and one that doesn't answer in REC_FRAME_MS is left out (frameEval).
const REC_FRAME_MS = 5000;
const recEval = (p, f, fn, arg) => frameEval(p, f, fn, arg, REC_FRAME_MS, { noContext: 'skip' });
// Recorded light (unless the demo's theme is dark): each app's tab is shown light for the take (H.light), so a dark
// Mac or Windows doesn't make a dark replica. Again after the tab was let go (Go on): it lasts while attached.
async function recLight(A) { if (REC.opts.theme === 'dark' || REC.opts.light === false) return; await H.light(A.page, true).catch(e => rlogr(`${A.id}: couldn't show it light: ${String(e.message || e).slice(0, 100)}`)); }
async function recInstall(p) { if (p.prune) await p.prune(); for (const f of p.frames()) await recEval(p, f, RECX(REC.opts)).catch(() => {}); }
async function recEach(p, fn, arg) { const out = []; for (const f of p.frames()) { const r = await recEval(p, f, fn, arg).catch(() => undefined); if (r !== undefined) out.push([f, r]); } return out; }
async function recSig(p) {
  const all = await recEach(p, () => window.__rkrec ? window.__rkrec.sig() : null);
  return all.filter(([, r]) => r).map(([f, r]) => (f === p.mainFrame() ? 'main' : 'frame') + '=' + r).sort().join(' ');
}
async function recSetBusy(p, on) { await recEach(p, on => { if (window.__rkrec) window.__rkrec.busy = on; }, on); }
async function recSetOff(p, on) { await recEach(p, on => { if (window.__rkrec) window.__rkrec.off = on; }, on); }
// A flow.drags rule from one handle of the drag audit: which element the page wrote while it moved (a pane's flex
// share, a width, a custom property), live or on release, which way, and the limits it stopped at.
function dragRule(rec) {
  const S = rec.samples || [], meta = rec.styleMeta || {};
  if (!S.length) return { why: rec.error || 'no samples' };
  const num = v => v === undefined || v === null || v === '' ? null : +v;
  const parse = v => {
    if (!v) return null;
    let m = /flex:\s*0 0 ([\d.]+)%/.exec(v); if (m) return { write: 'flexPercent', v: +m[1] };
    m = /(?:^|;\s*)width:\s*([\d.]+)px/.exec(v); if (m) return { write: 'px', v: +m[1] };
    m = /(--[\w-]+):\s*([\d.]+)(px|vw)/.exec(v); if (m) return { write: 'cssVar', name: m[1], unit: m[3], v: m[3] === 'vw' ? +m[2] * (rec.vw || 1920) / 100 : +m[2] };
    return null;
  };
  const keys = Object.keys(meta).filter(k => meta[k].attr === 'style');
  const live = keys.filter(k => new Set(S.map(s => (s.styles || {})[k]).filter(v => v !== undefined)).size > 1);
  const rel = rec.release || [];
  const released = keys.filter(k => rel.some(s => (s.styles || {})[k] !== ((s.before || {}).styles || {})[k]));
  const mode = live.length ? 'live' : released.length ? 'release' : null;
  if (!mode) return { why: 'dragging it changed nothing' };
  const seq = mode === 'live' ? S : rel;
  const sel = m => m.testid ? `${m.tag}[data-testid="${m.testid}"]` : m.label ? `${m.tag}[aria-label="${m.label}"]` : null;
  const order = { flexPercent: 0, px: 1, cssVar: 2 };
  const cands = (mode === 'live' ? live : released).map(k => ({ k, m: meta[k], p: parse(seq.map(s => (s.styles || {})[k]).find(Boolean)) })).filter(c => c.p && (c.p.write === 'flexPercent' || sel(c.m))).sort((a, b) => order[a.p.write] - order[b.p.write]);
  const c = cands[0];
  if (!c) return { why: 'the page wrote no width, flex share or size variable (add a drags rule by hand)' };
  const pts = seq.map(s => [s.d, parse((s.styles || {})[c.k])]).filter(x => x[1] && x[1].write === c.p.write).map(([d, x]) => [d, x.v]);
  const lo = pts.reduce((a, b) => b[0] < a[0] ? b : a), hi = pts.reduce((a, b) => b[0] > a[0] ? b : a);
  const dir = hi[1] >= lo[1] ? 1 : -1;
  const rule = { handle: rec.spec && rec.spec.sel, mode, write: c.p.write, dir, cursor: /resize/.test(rec.cursor || '') ? rec.cursor : undefined };
  if (c.p.write !== 'flexPercent') {
    rule.target = sel(c.m);
    if (c.p.write === 'cssVar') { rule.name = c.p.name; rule.unit = c.p.unit; }
    // Limits: where it stopped while dragging far both ways; on release only two sizes are seen, so the handle's
    // own aria-valuemin/max.
    const vs = pts.map(x => x[1]);
    rule.min = mode === 'live' ? Math.round(Math.min(...vs)) : num(rec.min) !== null ? num(rec.min) : Math.round(Math.min(...vs));
    rule.max = mode === 'live' ? Math.round(Math.max(...vs)) : num(rec.max) !== null ? num(rec.max) : Math.round(Math.max(...vs));
  }
  if (!rule.handle) return { why: 'no selector for the handle' };
  return { rule };
}
async function recBusyNow(p) { const r = await p.mainFrame().evaluate(b => window.__rkrec ? window.__rkrec.isBusy(b) : false, REC.opts.busy).catch(() => false); return !!r; }
async function recFocus(p) {
  for (const [f, r] of await recEach(p, () => { const R = window.__rkrec, a = document.activeElement; if (!R || !a || a === document.body) return null; const ed = a.isContentEditable || a.localName === 'textarea' || (a.localName === 'input' && !/^(checkbox|radio|button|submit)$/i.test(a.type)); return ed && document.hasFocus() ? R.specOf(a).m : null; })) {
    if (r) return withFrame(r, await recFrameKey(p, f));
  }
  return null;
}
// Waits until the page's text and controls stop changing for ms (and nothing busy shows), at most maxMs. A page
// that's quiet (no DOM change, request or animation: waitQuiet) is taken as settled after a short stable spell.
async function recSettle(p, ms, maxMs) {
  const t0 = Date.now(), fast = Math.min(ms, 250); let sig = await recSig(p), since = Date.now();
  while (Date.now() - t0 < maxMs) {
    await poll(Math.min(100, REC.opts.everyMs));
    const s = await recSig(p);
    if (s !== sig) { sig = s; since = Date.now(); continue; }
    const stable = Date.now() - since;
    if ((stable >= ms || (stable >= fast && await isQuiet(p, fast))) && !(await recBusyNow(p))) break;
  }
  return sig;
}
function recUniq(id) { let k = id, n = 1; while (REC.states[k]) k = `${id}-${++n}`; return k; }
// What's open on a screen, for putting it back after its side states (not a signature: admin's grid order changes on
// every load): overlays (menus, dialogs, listboxes, popovers), panes (asides, complementary and named regions and
// sections), each expandable control's state (numbers aside in names), and its title and first heading.
const OPEN_STATE = () => {
  const vis = e => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05; };
  const nm = e => (e.getAttribute('aria-label') || e.getAttribute('title') || (e.innerText || '').replace(/\s+/g, ' ').trim()).replace(/\d+/g, '#').slice(0, 60);
  const uniq = a => [...new Set(a)].sort();
  const overlays = uniq([...document.querySelectorAll('[role=menu],[role=dialog],[role=alertdialog],[role=listbox],[aria-modal=true],[popover]')].filter(vis).map(e => (e.getAttribute('role') || 'popover') + ': ' + nm(e).slice(0, 40)));
  const panes = uniq([...document.querySelectorAll('aside,[role=complementary],[role=region][aria-label],section[aria-label]')].filter(vis).map(e => (e.getAttribute('role') || e.localName) + ': ' + (e.getAttribute('aria-label') || '').replace(/\d+/g, '#')));
  const expanded = uniq([...document.querySelectorAll('[aria-expanded]')].filter(vis).map(e => nm(e) + '=' + e.getAttribute('aria-expanded')));
  // Text boxes and what's in them (a side path that typed or filled one: Copilot's composer).
  const seen = {}, boxes = [...document.querySelectorAll('textarea,input:not([type]),input[type=text],input[type=search],[contenteditable=true]')].filter(e => vis(e) && !(e.parentElement && e.parentElement.closest('[contenteditable=true]'))).map(e => { const k = (e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.localName).slice(0, 40); return [k + '#' + (seen[k] = (seen[k] || 0) + 1), (e.isContentEditable ? e.innerText : e.value || '').replace(/\s+/g, ' ').trim().slice(0, 200)]; });
  const h = document.querySelector('h1,[role=heading][aria-level="1"]');
  return { overlays, panes, expanded, boxes, title: document.title, heading: h ? (h.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80) : null, path: location.origin + location.pathname, href: location.href };
};
// A screen's title as a key: an unread count in front and numbers aside ("(3) Chat | Design | Launch plans").
const titleKey = t => String(t || '').replace(/^\(\d+\)\s*/, '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
// Back on a saved screen (want: OPEN_STATE's path, href and title) after a side path left it, or a reload landed
// elsewhere (Teams opens its last conversation; its address never changes): its address again when that's what
// differs, then the control its title names, most specific part first ("Launch plans" for "Chat | Design |
// Launch plans | Microsoft Teams"), clicked as a person would. The recorder steps aside. → true once it's there.
H.reland = async (p, want) => {
  if (!want || !want.title) return true;
  const here = () => p.mainFrame().evaluate(() => ({ path: location.origin + location.pathname, title: document.title })).catch(() => null);
  const there = h => !!h && titleKey(h.title) === titleKey(want.title) && (!want.path || h.path === want.path);
  let h = await here();
  if (there(h)) return true;
  if (h && want.path && h.path !== want.path && want.href) {
    await p.goto(want.href, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await recInstall(p); await recSetOff(p, true); await recSettle(p, 900, 20000);
    h = await here();
    if (there(h)) return true;
  }
  const parts = String(want.title).replace(/^\(\d+\)\s*/, '').split(/\s+[|·–—]\s+/).map(x => x.trim()).filter(Boolean);
  for (const part of parts.slice(0, -1).reverse()) {
    for (let i = 0; i < 10; i++) {
      const pt = await p.mainFrame().evaluate(name => {
        const vis = e => { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) return null; const cs = getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none' ? r : null; };
        const own = e => (e.getAttribute('aria-label') || (e.innerText || '')).replace(/\s+/g, ' ').trim();
        for (const sel of ['[role=treeitem]', '[role=tab],[role=option]', 'a[href],[role=link]', 'button,[role=button]']) for (const e of document.querySelectorAll(sel)) { if (own(e) !== name) continue; const r = vis(e); if (r) return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 }; }
        return null;
      }, part).catch(() => null);
      if (!pt) { await sleep(1000); continue; }
      await p.mouse.click(pt.x, pt.y);
      await sleep(1500); await recSettle(p, 900, 15000);
      h = await here();
      if (there(h)) { rlogr(`back on "${want.title}" (by "${part}")`); return true; }
      break;
    }
  }
  return there(await here());
};
// What a screen has now that its saved state didn't: overlays opened, panes opened or closed, controls whose
// expanded state flipped (only ones on both). null when it's as saved.
function recOpenDiff(want, now) {
  if (!want || !now) return null;
  const opened = now.overlays.filter(x => !want.overlays.includes(x));
  const panesIn = now.panes.filter(x => !want.panes.includes(x)), panesOut = want.panes.filter(x => !now.panes.includes(x));
  const was = new Map(want.expanded.map(x => [x.replace(/=(true|false)$/, ''), x])), flipped = now.expanded.filter(x => { const k = x.replace(/=(true|false)$/, ''); return was.has(k) && was.get(k) !== x; });
  const had = new Map(want.boxes || []), typed = (now.boxes || []).filter(([k, v]) => had.has(k) && had.get(k) !== v).map(([k, v]) => ({ key: k, was: had.get(k), now: v }));
  const moved = (want.path && now.path && want.path !== now.path) || (want.title !== undefined && titleKey(want.title) !== titleKey(now.title)) ? [`${want.title} → ${now.title}`] : [];
  return moved.length || opened.length || panesIn.length || panesOut.length || flipped.length || typed.length ? { moved, opened, panesIn, panesOut, flipped, typed } : null;
}
const recOpenSay = d => [(d.moved || []).length ? `another screen: ${d.moved.join('; ')}` : '', d.opened.length ? `open: ${d.opened.join('; ')}` : '', d.panesIn.length ? `pane opened: ${d.panesIn.join('; ')}` : '', d.panesOut.length ? `pane closed: ${d.panesOut.join('; ')}` : '', d.flipped.length ? `changed: ${d.flipped.join('; ')}` : '', (d.typed || []).length ? `text in: ${d.typed.map(t => `${t.key.replace(/#1$/, '')} ("${t.now.slice(0, 40)}")`).join('; ')}` : ''].filter(Boolean).join(' | ');
// After a side path, and at the end of a screen's sweep: the screen must be as it was saved. Closed (Escape, then each
// control whose expanded state flipped, flipped back), else the tab reloaded and the screen landed again (its title and
// first heading), else nothing more is saved: the next save stops (REC.unrestored, with a picture).
async function recPutBack(A, state, after) {
  if (A.bg) return recPutBackBg(A, state, after);
  const p = A.page, want = (REC.openFp || {})[state];
  if (!want || REC.unrestored) return !REC.unrestored;
  const now = () => p.mainFrame().evaluate(OPEN_STATE).catch(() => null);
  const n0 = await now();
  // A dialog the screen was saved with, gone (a side path closed it: Escape can't open it again). Said, so a later
  // step that doesn't land on it is explained.
  const dialogs = o => ((o && o.overlays) || []).filter(x => /^(dialog|alertdialog):/.test(x)).length;
  if (n0 && dialogs(want) > dialogs(n0)) REC.notes.push(`${state}: after ${after}, a dialog it was saved with is gone (${want.overlays.filter(x => /^(dialog|alertdialog):/.test(x) && !n0.overlays.includes(x)).join('; ') || 'one of them'})`);
  let d = recOpenDiff(want, n0);
  if (!d) return true;
  const first = recOpenSay(d), F = recFloor();
  const pic = async name => (F && F.pic ? F.pic(p, `putback-${state}-${name}`) : null);
  const before = await pic(String(after).replace(/\W+/g, '-'));
  const fix = { state, app: A.id, after, found: first, picture: before };
  // The recorder steps aside while it puts the screen back (an Escape or a click here is no step of the run's).
  await recSetOff(p, true);
  try { return await recPutBackOff(A, state, after, want, d, first, fix, now, pic); } finally { await recSetOff(p, false); }
}
async function recPutBackOff(A, state, after, want, d, first, fix, now, pic) {
  const p = A.page;
  // Another screen: back on it first (its address, else the control its title names).
  if (d && d.moved.length) { await H.reland(p, want); d = recOpenDiff(want, await now()); }
  for (let i = 0; i < 2 && d && (d.opened.length || d.panesIn.length); i++) { await p.keyboard.press('Escape').catch(() => {}); await sleep(500); d = recOpenDiff(want, await now()); }
  // Text a side path left in a box that was empty: cleared as a person would (click in, select all, Delete; never
  // Enter, never Send).
  if (d && d.typed.some(t => t.was === '')) {
    for (const t of d.typed.filter(x => x.was === '')) {
      const at = await p.mainFrame().evaluate(key => {
        const vis = e => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; };
        const seen = {};
        for (const e of document.querySelectorAll('textarea,input:not([type]),input[type=text],input[type=search],[contenteditable=true]')) {
          if (!vis(e) || (e.parentElement && e.parentElement.closest('[contenteditable=true]'))) continue;
          const k = (e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.localName).slice(0, 40), id = k + '#' + (seen[k] = (seen[k] || 0) + 1);
          if (id === key) { const r = e.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 80), y: r.y + Math.min(r.height / 2, 20) }; }
        }
        return null;
      }, t.key).catch(() => null);
      if (!at) continue;
      await p.mouse.click(at.x, at.y); await sleep(200);
      await p.keyboard.press((globalThis.process && globalThis.process.platform) === 'darwin' ? 'Meta+A' : 'Control+A'); await p.keyboard.press('Delete'); await sleep(400);
    }
    await p.mainFrame().evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }).catch(() => {});
    await sleep(300); d = recOpenDiff(want, await now());
  }
  if (d && d.flipped.length) {
    await p.mainFrame().evaluate(keys => { const nm = e => (e.getAttribute('aria-label') || e.getAttribute('title') || (e.innerText || '').replace(/\s+/g, ' ').trim()).replace(/\d+/g, '#').slice(0, 60); for (const e of document.querySelectorAll('[aria-expanded]')) if (keys.includes(nm(e) + '=' + e.getAttribute('aria-expanded'))) e.click(); }, d.flipped).catch(() => {});
    await sleep(800); d = recOpenDiff(want, await now());
  }
  if (!d) { fix.how = 'closed'; (REC.putBack = REC.putBack || []).push(fix); rlogr(`${state}: after ${after}, put back (${first})`); return true; }
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await recInstall(p); await recSetOff(p, true); await recSettle(p, 900, 20000);
  await H.reland(p, want);
  const n2 = await now();
  d = recOpenDiff(want, n2);
  if (!d && n2) { fix.how = 'reloaded'; (REC.putBack = REC.putBack || []).push(fix); rlogr(`${state}: after ${after}, put back by a reload (${first})`); return true; }
  fix.how = 'stopped'; fix.left = d ? recOpenSay(d) : `it landed elsewhere (${n2 ? n2.title : 'no page'})`; fix.after = after; fix.pictureAfter = await pic('after-reload');
  (REC.putBack = REC.putBack || []).push(fix);
  REC.unrestored = fix;
  rlogr(`${state}: after ${after}, not as saved even after a reload (${fix.left}); nothing more is saved`);
  REC.notes.push(`${state}: after its ${after}, the screen wasn't as saved (${first}) and a reload didn't put it back: the take stopped before its next save`);
  return false;
}
// known (checkpoint recording): a function from a screen's hash to a state it's the same as; then nothing is saved and
// { same } comes back.
async function recAddState(A, id, sig, known = null) {
  const tSnap = Date.now();
  const CK = REC.opts.mode === 'checkpoints';
  let saved = null;
  // A screen that couldn't be saved stops the saving: the browser is on it, the recording isn't, and anything recorded
  // from here would start from the wrong screen.
  try { saved = await H.snap(A.page, id, { clean: true, ...(CK ? { ids: true, known, seqOf: s => (REC.seqs || {})[s] } : {}) }); } catch (e) {
    if (!REC.lost && !REC.unrestored) { REC.lost = { state: id, why: String(e.message || e).slice(0, 200) }; REC.notes.push(`${id}: its capture wasn't saved (${REC.lost.why}): the take stopped saving there`); rlogr(`${id}: not saved; nothing more is saved`); }
    throw e;
  }
  if (saved && saved.same) { REC.time.capture += Date.now() - tSnap; return { same: saved.same, hash: saved.hash }; }
  (REC.openFp = REC.openFp || {})[id] = await A.page.mainFrame().evaluate(OPEN_STATE).catch(() => null);
  // Quick record: where the screen is and its words, for the background window to tell it got there.
  if (REC.quick) REC.quick.look[id] = { href: (REC.openFp[id] || {}).href || A.page.url(), text: await A.page.mainFrame().evaluate(QUICK_TEXT).catch(() => '') };
  REC.time.capture += Date.now() - tSnap;
  const meta = await A.page.mainFrame().evaluate(() => ({ title: document.title, cs: window.__rkrec ? window.__rkrec.colorScheme() : null })).catch(() => ({}));
  const st = { app: A.id, snap: id, sig: sig || await recSig(A.page), title: meta.title, on: [] };
  if (CK && saved && saved.hash) { st.hash = saved.hash; (REC.hashes[A.id] = REC.hashes[A.id] || new Map()).set(saved.hash, id); (REC.seqs = REC.seqs || {})[id] = saved.seq; }
  const focus = await recFocus(A.page);
  if (focus) st.focus = focus;
  // Light or dark, it's recorded as it looks; demo.json "theme" only says when a screen doesn't match it.
  if (meta.cs && meta.cs.theme) st.theme = meta.cs.theme;
  if (REC.opts.theme && st.theme && st.theme !== REC.opts.theme) REC.notes.push(`${id}: reads ${st.theme}, and the demo's theme is ${REC.opts.theme}`);
  REC.states[id] = st;
  REC.sigs[A.id].set(st.sig, id);
  rlogr(`state ${id}`);
  return st;
}
function recOn(from, t) {
  const st = REC.states[from];
  const key = JSON.stringify({ ...t, to: undefined, stream: undefined, empty: undefined });
  const same = st.on.findIndex(x => JSON.stringify({ ...x, to: undefined, stream: undefined, empty: undefined }) === key);
  if (same >= 0) { if (JSON.stringify(st.on[same]) !== JSON.stringify(t)) REC.notes.push(`${from}: ${Object.keys(t)[0]} on ${JSON.stringify(Object.values(t)[0]).slice(0, 80)} went somewhere else the second time; the first is kept`); return null; }
  st.on.push(t);
  return t;
}
// Checkpoint recording: the step that led to an app's screen, so a screen saved again as she saw it (recRefresh) is
// where that step lands. t: the transition kept (null when an earlier one was kept), esc: the screen whose Escape it is,
// beat: the beat the step made (a streamed answer's), set by recStepBeat.
const recLanded = (A, step) => { (REC.lastStep = REC.lastStep || {})[A.id] = { ...step, path: REC.path[REC.path.length - 1], at: Date.now() }; };
// A streamed answer's beat, kept with the step that made it (only one it made: an earlier beat on the same screen
// isn't this step's, and the start beat never is).
function recStepBeat(A, label) {
  const n = REC.beats.length;
  recBeat(label);
  const step = (REC.lastStep || {})[A.id];
  if (step && REC.beats.length > n) step.beat = REC.beats[REC.beats.length - 1];
}
// A click on something the screen's save doesn't have (it came after the save: late content, a toast, a list that
// filled in): the page is saved again as she saw it, before the click. The screen the last step made, and only that
// step's, is saved again in place; another one that's the same is used; else a new screen, and the step lands on it.
// A step that can't land elsewhere (one she made before, which an earlier visit shares; or none known, after a resume):
// the screen changing by itself is a step of its own (late), which the replica plays a moment after it arrives.
async function recRefresh(A) {
  const cur = REC.states[A.state];
  if (!cur) return;
  const fresh = (REC.fresh || {})[A.id] === A.state;
  const id = fresh ? A.state : recUniq(`${A.state}-now`);
  const keep = { on: cur.on, esc: cur.esc, fill: cur.fill, focus: cur.focus, typedOf: cur.typedOf };
  await recSetBusy(A.page, true);
  try {
    const r = await recAddState(A, id, null, h => h === cur.hash ? A.state : fresh ? null : (REC.hashes[A.id] || new Map()).get(h));
    if (r.same === A.state) return;
    if (fresh && !r.same) {
      for (const [h, v] of REC.hashes[A.id]) if (v === id && h !== REC.states[id].hash) REC.hashes[A.id].delete(h);
      Object.assign(REC.states[id], Object.fromEntries(Object.entries(keep).filter(([, v]) => v !== undefined)));
      return rlogr(`${id}: saved again, as it was when she clicked`);
    }
    const to = r.same || id, step = (REC.lastStep || {})[A.id];
    // A typed screen saved again is still the typed one: its text, and erasing it goes back to the screen before.
    if (cur.typedOf && !r.same) Object.assign(REC.states[to], { typedOf: cur.typedOf, fill: cur.fill, on: cur.on.filter(t => t.empty) });
    const i = REC.path.map(s => s.checkpoint).lastIndexOf(A.state);
    if (!step || i < 0 || REC.path[i] !== step.path || (!step.t && !step.esc)) {
      const ms = Math.max(300, Math.min(1500, step ? Date.now() - step.at : 800));
      REC.path.push({ late: true, ms, checkpoint: to });
      rlogr(`${A.state}: changed after it was saved; a step of its own to ${to}, ${ms} ms after it's reached`);
      A.state = to;
      REC.fresh[A.id] = r.same ? null : to;
      return;
    }
    if (step.esc) REC.states[step.esc].esc = to;
    else if (step.t.stream) REC.streams[step.t.stream].to = to;
    else step.t.to = to;
    REC.path[i].checkpoint = to;
    if (step.beat && step.beat.states[A.id] === A.state) step.beat.states[A.id] = to;
    rlogr(`${A.state}: changed after it was saved; its step lands on ${to}`);
    A.state = to;
    REC.fresh[A.id] = r.same ? null : to;
  } finally { await recSetBusy(A.page, false); }
}
function recBeat(label) {
  const b = { label, active: REC.active, states: Object.fromEntries(REC.apps.map(a => [a.id, a.state])) };
  const last = REC.beats[REC.beats.length - 1];
  if (last && last.active === b.active && JSON.stringify(last.states) === JSON.stringify(b.states)) return;
  REC.beats.push(b);
}
function recSwitch(A) {
  if (REC.active === A.id) return;
  REC.active = A.id;
  // The screen she comes back to is the path's again: a change to it from here on is a step of its own, never a save
  // in place (that would change it where she saw it before too).
  if (REC.fresh) REC.fresh[A.id] = null;
  REC.path.push({ app: A.id, checkpoint: A.state });
  recBeat(`${A.id}: ${A.state}`);
}
function recFill(A, T) {
  const typed = REC.states[A.state];
  if (!typed.typedOf) return;
  const f = [{ ...T.spec, value: T.value }];
  typed.fill = f; REC.states[typed.typedOf.base].fill = f;
  for (let i = (A.trail || []).length - 1; i >= 0; i--) if (A.trail[i].kind === 'type' && JSON.stringify(A.trail[i].spec) === JSON.stringify(T.spec)) { A.trail[i].text = T.value; break; }
  for (let i = REC.path.length - 1; i >= 0; i--) if (REC.path[i].type && JSON.stringify(REC.path[i].type) === JSON.stringify(T.spec)) { REC.path[i].text = T.value; break; }
}
// The screen with text in a field: a new state the first time, then only its fill value changes.
async function recTyped(A) {
  const T = A.typing; if (!T || T.done) return;
  T.done = true;
  await T.f.evaluate(() => { if (window.__rkrec) window.__rkrec.dirty = false; }).catch(() => {});
  recSwitch(A);
  const cur = REC.states[A.state];
  const key = JSON.stringify(T.spec);
  if (cur.typedOf && cur.typedOf.key === key) {
    if (!T.value) { recStep(A, { kind: 'clear', spec: T.spec, from: A.state, to: cur.typedOf.base }); A.state = cur.typedOf.base; REC.path.push({ clear: T.spec, checkpoint: A.state }); return; }
    return recFill(A, T);
  }
  if (!T.value) return;
  const id = recUniq(`${A.state}-typed`), tTyped = Date.now();
  await recSetBusy(A.page, true);
  try { await recAddState(A, id); } finally { await recSetBusy(A.page, false); }
  recOn(A.state, { type: T.spec, to: id });
  REC.states[id].on.push({ type: T.spec, empty: A.state });
  REC.states[id].typedOf = { key, base: A.state, spec: T.spec };
  REC.path.push({ type: T.spec, text: T.value, checkpoint: id });
  if (REC.fresh) REC.fresh[A.id] = null;
  recTl('typed', tTyped, { app: A.id, state: id });
  recStep(A, { kind: 'type', spec: T.spec, text: T.value, from: A.state, to: id });
  A.state = id;
  recFill(A, T);
}
// What an action changed. trigger() does the action (Enter, a held-back click); without one it already happened.
async function recCapture(A, ev, trigger) {
  const p = A.page, o = REC.opts, CK = o.mode === 'checkpoints';
  const from = REC.states[A.state];
  await recSetBusy(p, true);
  const name = `s${String(++REC.seq).padStart(3, '0')}`;
  const frames = []; let prev = null; const t0 = Date.now();
  let lastHtml = t0;
  const grab = async () => {
    try {
      const r = await p.mainFrame().evaluate(SERX({ body: true, css: false }));
      // The frame's time is when the page looked like this: not after its resources were fetched or it was sent.
      const t = Date.now() - t0;
      if (r.html === prev) return;
      prev = r.html; lastHtml = Date.now();
      const L = recLeave();
      if (L) await L.gateHtml(r.html, A.id, `${name} frame ${frames.length}`, p);
      // A notice on it (waited out or closed by now): not this frame, as it was; the next one, as it is.
      const N = recNotice();
      if (N && await N.gateHtml(r.html, A.id, `${name} frame ${frames.length}`, p)) { prev = null; return; }
      const O = recOwn();
      if (O) O.after();
      await fetchResources(p, [{ urls: r.urls, frame: p.mainFrame() }]);
      await post('/frame', { stream: name, n: frames.length, t, html: r.html, urls: r.urls, inline: r.inline, meta: r.meta });
      frames.push(t);
    } catch (e) { rlogr('frame: ' + String(e.message || e).slice(0, 120)); }
  };
  await grab();
  if (trigger) await trigger();
  let sig = await recSig(p), since = Date.now(), first = null, last = null;
  for (;;) {
    await sleep(o.everyMs);
    await grab();
    const s = await recSig(p);
    const now = Date.now();
    if (s !== sig) { sig = s; since = now; if (first === null) first = now - t0; last = now - t0; }
    if (now - t0 > o.maxS * 1000) { REC.notes.push(`${A.state}: still changing after ${o.maxS} s; captured as it was`); break; }
    const busy = await recBusyNow(p);
    // Checkpoint recording: settled once nothing is busy and the page is quiet (no change in its markup, no request,
    // no animation that ends) for quietMs.
    if (CK) { if (!busy && now - t0 >= (o.minMs || 300) && now - lastHtml >= o.quietMs && now - since >= o.quietMs && await isQuiet(p, o.quietMs)) break; continue; }
    // Settled: text and controls unchanged for settleMs, nothing busy, and the markup quiet too (or long enough
    // that what still moves is an animation).
    if (!busy && now - since >= o.settleMs && now - t0 >= o.settleMs && (now - lastHtml >= 600 || now - since >= 2 * o.settleMs)) break;
    // Where the requests are visible (the extension), a page with nothing changing, loading or animating for
    // quietMs is done: no need to sit out the whole settleMs.
    if (!busy && p.net && first !== null && now - since >= (o.quietMs || 800) && now - lastHtml >= (o.quietMs || 800) && await isQuiet(p, o.quietMs || 800)) break;
  }
  // The product's own time (from the action to its last change: an answer streaming in) apart from the recorder's
  // (capturing frames and making sure it's done).
  const tEnd = Date.now() - t0, product = last === null ? 0 : last;
  REC.time.product += product; REC.time.confirm += tEnd - product;
  let to = null;
  try {
    if (CK) {
      // The same documents as the screen it started on: nothing changed. As another saved screen: that one.
      const cand = recUniq(`${A.id}-${String(A.n + 1).padStart(2, '0')}-${rslug(ev.desc || ev.kind)}`);
      const r = await recAddState(A, cand, sig, h => h === from.hash ? A.state : (REC.hashes[A.id] || new Map()).get(h));
      if (r.same === A.state) return { changed: false };
      if (r.same) { to = r.same; REC.fresh[A.id] = null; } else { to = cand; A.n++; REC.fresh[A.id] = cand; }
    } else {
    if (sig === from.sig && first === null) return { changed: false };
    to = REC.sigs[A.id].get(sig);
    if (!to) { to = recUniq(`${A.id}-${String(++A.n).padStart(2, '0')}-${rslug(ev.desc || ev.kind)}`); await recAddState(A, to, sig); }
    }
    const isStream = frames.length >= o.streamMinFrames && last !== null && last >= o.streamMinMs;
    if (isStream) REC.streams[name] = { raw: name, frames: [0, frames.length - 1], to, timing: 'real', ms: Math.max(600, Math.min(o.streamMaxMs || 10000, last + 300)), realMs: last };
    rlogr(`${ev.kind} ${ev.desc ? '"' + ev.desc + '" ' : ''}→ ${to}${isStream ? ` (stream ${name}, ${frames.length} frames, ${(last / 1000).toFixed(1)} s)` : ''}`);
    return { changed: true, to, stream: isStream ? name : undefined };
  } finally { await recSetBusy(p, false); recTl('action', t0, { kind: ev.kind, app: A.id, from: from.snap, to, productMs: product, frames: frames.length }); }
}
async function recEnter(A, e) {
  const fk = await recFrameKey(A.page, e.f);
  const spec = withFrame(e.spec.m, fk);
  if (!A.typing || A.typing.done) A.typing = { spec, value: e.value, at: Date.now(), f: e.f, done: false };
  A.typing.value = e.value;
  await recTyped(A);
  const from = A.state;
  const res = await recCapture(A, { kind: 'enter', desc: e.spec.desc }, async () => { await e.f.evaluate(() => { window.__rkrec.pass++; }); await A.page.keyboard.press('Enter'); });
  A.typing = null;
  if (!res.changed) { REC.notes.push(`${from}: Enter in "${e.spec.desc}" changed nothing`); return; }
  const t = { enter: spec };
  if (res.stream) { t.stream = res.stream; if (e.value) REC.streams[res.stream].prompt = e.value; } else t.to = res.to;
  const kept = recOn(from, t);
  REC.path.push({ enter: spec, checkpoint: res.to });
  recLanded(A, { t: kept });
  // Enter sends (a chat box's prompt): a write, unless in a search box and nothing streamed.
  recStep(A, { kind: 'enter', spec, from, to: res.to, write: !!res.stream || !/search|filter|find/i.test(JSON.stringify(spec)) });
  A.state = res.to;
  if (res.stream) recStepBeat(A, `${A.id}: ${res.to}`);
  await recAuto(A);
}
async function recClick(A, e) {
  const fk = await recFrameKey(A.page, e.f);
  let spec = withFrame(e.spec.m, fk);
  // A click held back because the box had text not yet captured: capture the typed screen, then click for real.
  if (A.typing && !A.typing.done) await recTyped(A);
  // Clicking into a field only puts the cursor there: no capture (typing makes the next state).
  if (e.field && !e.held) return;
  // Checkpoint recording: what she clicked came after the screen was saved: the screen as she saw it, first.
  if (e.stale && REC.opts.mode === 'checkpoints') {
    await recRefresh(A);
    // What she clicked, as the screen's save names it (a screen matched to a save takes the save's ids).
    const again = await e.f.evaluate(([x, y]) => window.__rkrec && window.__rkrec.specAt(x, y), [e.x, e.y]).catch(() => null);
    if (again && again.m) spec = withFrame(again.m, fk);
  }
  const from = A.state, typedOf = REC.states[from].typedOf;
  const trigger = e.held ? async () => {
    let off = { x: 0, y: 0 };
    if (e.f !== A.page.mainFrame()) { const bb = await (await e.f.frameElement()).boundingBox(); if (bb) off = bb; }
    await e.f.evaluate(() => { window.__rkrec.pass++; });
    await A.page.mouse.click(off.x + e.x, off.y + e.y);
  } : null;
  const res = await recCapture(A, { kind: 'click', desc: e.spec.desc }, trigger);
  // A combobox's text box that opened nothing (it opens on typing): only the cursor put there.
  if (!res.changed) { if (!e.opens) REC.notes.push(`${from}: click on "${e.spec.desc}" changed nothing (a dead control in the replica too)`); return; }
  const t = { click: spec };
  if (res.stream) t.stream = res.stream; else t.to = res.to;
  // A send button: it sends what's in the box, like Enter.
  if (typedOf && !e.field && res.to !== typedOf.base && res.to !== from) { t.typedFrom = typedOf.spec; if (res.stream) { const fl = REC.states[from].fill; if (fl && fl[0]) REC.streams[res.stream].prompt = fl[0].value; } }
  const kept = recOn(from, t);
  const dx = e.spec.rect && e.spec.rect.w > 160 ? Math.round(Math.max(4, Math.min(e.x - e.spec.rect.x, e.spec.rect.w - 4))) : undefined;
  REC.path.push({ click: spec, dx, checkpoint: res.to });
  recLanded(A, { t: kept });
  recStep(A, { kind: 'click', spec, dx, from, to: res.to, write: !!(res.stream || t.typedFrom) });
  A.state = res.to;
  if (res.stream) recStepBeat(A, `${A.id}: ${res.to}`);
  await recAuto(A);
}
async function recEsc(A, e) {
  const from = A.state;
  const res = await recCapture(A, { kind: 'esc', desc: 'escape' }, null);
  if (!res.changed) return;
  REC.states[from].esc = res.to;
  REC.path.push({ key: 'Escape', checkpoint: res.to });
  recLanded(A, { esc: from });
  recStep(A, { kind: 'esc', from, to: res.to });
  A.state = res.to;
  await recAuto(A);
}
async function recHandle(e) {
  const A = e.A;
  if (e.kind === 'blocked') { REC.blocked = (REC.blocked || 0) + 1; return rlogr(`held back a ${e.what} while capturing: do it again once the screen has settled`); }
  if (e.kind === 'input') { const fk = await recFrameKey(A.page, e.f); A.typing = { spec: withFrame(e.spec.m, fk), value: e.value, at: Date.now(), f: e.f, done: false }; return; }
  recSwitch(A);
  if (e.kind === 'enter') return recEnter(A, e);
  if (e.kind === 'click') return recClick(A, e);
  if (e.kind === 'esc') return recEsc(A, e);
  if (e.kind === 'drag') { REC.drags.push({ app: A.id, state: A.state, spec: e.spec && e.spec.m, dx: Math.round(e.x1 - e.x0), dy: Math.round(e.y1 - e.y0) }); return rlogr(`drag on "${e.spec && e.spec.desc}" by ${Math.round(e.x1 - e.x0)} px (a pane resize: add a drags rule)`); }
}
// Where the loop is, and since when (record status shows it: a loop that's stuck says where).
const recAt = what => { REC.at = what; REC.atSince = Date.now(); };
async function recLoop() {
  while (!REC.stop) {
    // The browser's "debugging" bar was closed: nothing is recorded until Go on (the screens so far are kept).
    if (!REC.held && recBarClosed()) { REC.held = { why: 'bar', since: Date.now() }; rlogr('paused: the browser\'s debugging bar was closed'); }
    if (REC.held) { recAt('paused'); await sleep(200); continue; }
    recAt('waiting for your next step');
    try {
      // The start screens' side states first (and after a resume, the screens left without them).
      if (!REC.paused && REC.autoQueue.length) {
        REC.busyNow = true;
        REC.sweepWhy = 'start';
        try {
          // The capture browser (parallel): an app per window, each window draws on its own, so their start sweeps
          // run side by side. Elsewhere one at a time (the extension's tabs only draw at the front).
          if (REC.parallel && REC.autoQueue.length > 1) {
            const ids = REC.autoQueue.splice(0);
            for (const r of await Promise.allSettled(ids.map(id => REC.stop ? null : recAuto(recApp(id))))) if (r.status === 'rejected') rlogr('auto: ' + String(r.reason && r.reason.message || r.reason).slice(0, 200));
            recCheckpoint();
          }
          while (REC.autoQueue.length && !REC.stop) { const A = recApp(REC.autoQueue.shift()); await recAuto(A); recCheckpoint(); }
          const act = REC.apps.find(a => a.id === REC.active); if (act) await act.page.bringToFront(); }
        finally { REC.busyNow = false; REC.sweepWhy = 'screen'; }
      }
      let got = 0;
      if (!REC.paused) {
        const evs = [];
        for (const A of REC.apps) for (const f of A.page.frames()) {
          recAt(`reading ${A.id}'s events (${f.url().slice(0, 60)})`);
          // Through recEval: one frame that stops answering held the whole loop (Copilot, Nov 20: every Enter and click
          // after it was held back and never done, while status said not busy).
          const q = await recEval(A.page, f, 'window.__rkrec ? window.__rkrec.drain() : null').catch(() => undefined);
          if (q === null) { await recEval(A.page, f, RECX(REC.opts)).catch(() => {}); continue; }
          if (q && q.length) for (const e of q) evs.push({ ...e, A, f });
        }
        evs.sort((a, b) => a.t - b.t || a.seq - b.seq);
        got = evs.length;
        for (const e of evs) {
          if (REC.stop) break;
          // How long the presenter's action waited for the recorder (the page holds it while a screen is captured).
          if (e.kind !== 'input' && e.t && Date.now() - e.t > 300) recTl('held', e.t, { kind: e.kind, app: e.A.id });
          REC.busyNow = true; recAt(`${e.kind} in ${e.A.id}`); try { await recHandle(e); REC.actions++; } catch (err) { rlogr('error: ' + String(err.stack || err).slice(0, 300)); } finally { REC.busyNow = false; } }
        if (evs.some(e => e.kind !== 'input')) recCheckpoint();
        for (const A of REC.apps) if (A.typing && !A.typing.done && Date.now() - A.typing.at > REC.opts.typeIdleMs) { recAt(`capturing what was typed in ${A.id}`); await recTyped(A); }
      }
      REC.quiet = got ? 0 : (REC.quiet || 0) + 1;
    } catch (err) { rlogr('loop: ' + String(err.message || err).slice(0, 200)); }
    await sleep(120);
  }
}
// What the automatic side paths have already done in an app: hovers by control ("sel|text"), clicks by name,
// step groups by region, screen kinds.
function recSeen(kind, key) { const m = REC.seen[kind] = REC.seen[kind] || {}; return m[key] = m[key] || new Set(); }
// The automatic side paths (record.auto): on each new settled screen, the side states a presenter can reach from it,
// so one recording is all the Chrome time a demo needs. Each runs only where it has something new to find:
//   groups  closed step groups not opened before          chips   once per kind of screen, at a couple of widths
//   hovers  controls not hovered on another screen          clicks  expanders and menus not clicked before
//   drags   resize handles, once per kind of screen         zoom    once per kind of screen
//   list    a list with more rows than it shows (all of them, last: it changes the page)
// The same for each frame that holds most of the screen (hovers and clicks). Budget: auto.maxS per screen, not
// counting the recording's own hovers (the floor): their first tries are outside it, and the ones that showed nothing
// are tried once more after everything else, within auto.floorRetryS of their own.
const recAutoOpts = () => { const a = REC.opts.auto; return a === false ? null : { hovers: true, clicks: true, groups: true, chips: true, lists: true, drags: true, zoom: true, maxS: 90, hoverMax: 40, hoverMaxS: 45, clickMax: 25, clickMaxS: 45, zoomMinS: 30, zoomMaxS: 90, floorRetryS: 45, chipWidths: [1366, 1100], ...(a || {}) }; };
// how: { inTab, why }: record stop's sweep, in the tab, of a screen quick record couldn't reach. A (bg): quick record's
// background window, on the screen.
async function recAuto(A, how = {}) {
  const o = recAutoOpts(), state = A.state, st = REC.states[state];
  if (!o || !st || st.typedOf) return;
  if (!A.bg && !how.inTab) {
    if (REC.autoDone.has(state)) return;
    REC.autoDone.add(state);
    // Quick record: the screen goes to the background sweep, and the presenter goes on.
    if (REC.quick) return recQuickQueue(A);
  }
  const why = A.bg ? 'quick' : how.why || REC.sweepWhy || 'screen';
  const p = A.page, t0 = Date.now(), did = [];
  await p.bringToFront();
  const f = await p.mainFrame().evaluate(sel => window.__rkrec ? window.__rkrec.features(sel) : null, REC.opts.groups.button).catch(() => null);
  if (!f) return;
  // Once per kind of screen (chips, zoom, drags): counted done only when it ran, so a screen whose time ran out
  // leaves it to the app's next screen of that kind.
  recSeen('kinds', A.id).add(f.kind);
  const need = k => !recSeen('kinds-' + k, A.id).has(f.kind), ran = k => recSeen('kinds-' + k, A.id).add(f.kind);
  let floorMs = 0;
  const again = [];
  const run = async (kind, c = {}) => {
    // One budget for the whole screen (the presenter waits for it): groups, chips, hovers and clicks each get what's
    // left. On real apps a screen's sweep ran 9 to 13 minutes before this.
    // The recorded hovers' time isn't in it: the kinds after them get what they had without them.
    const left = o.maxS - (Date.now() - t0 - floorMs) / 1000;
    // The recording's own hovers and menus are never out of time (only the rest of their kind are); zoom, lists and
    // drags have their own time (zoom: auto.zoomMaxS), outside the screen's budget, as the floor's first tries are.
    const own = kind === 'zoom' || kind === 'list' || kind === 'drags';
    const floorHere = (kind === 'hovers' && (c.floor || []).length > 0) || (kind === 'clicks' && (c.floorClicks || []).length > 0);
    if (A.bg && (A.lost || REC.quick.halt)) { did.push(`${kind} (the background window ${A.lost ? `lost the screen: ${A.lost}` : 'stopped'})`); return false; }
    if (left < 5 && !floorHere && !own) { did.push(kind + ' (out of time: record side ' + kind + ' on ' + state + ' if needed)'); return false; }
    if (kind === 'hovers' || kind === 'clicks') c = { ...c, maxS: Math.max(0.1, Math.min(c.maxS || left, left)) };
    if (kind === 'zoom') c = { ...c, maxS: o.zoomMaxS };
    if (!A.bg) REC.side = `${kind} on ${state}`;
    const t1 = Date.now(), s1 = SLEPT.ms;
    let n = null, r = null, ok = false;
    try {
      r = await recSide(A, { kind, ...c });
      ok = !r.error;
      floorMs += r.floorMs || 0;
      if (kind === 'hovers') { if ((r.floorDeferred || []).length) again.push({ frameRe: c.frameRe, page: c.page || state, ids: r.floorDeferred, firm: (r.floorTries || []).filter(t => t.result === 'other card' && t.key !== 'other' && !t.deferred).map(t => t.key) }); }
      const what = r.error ? 'failed: ' + r.error : kind === 'hovers' ? `${r.n} of ${r.tried}${r.skipped ? ` (${r.skipped} seen before)` : ''}${r.skippedKinds ? ` (${r.skippedKinds} of kinds that never show)` : ''}, waits ${c.waitMs} ms` : kind === 'clicks' ? `${(r.clicks || []).length} of ${(r.controls || []).length}` : kind === 'groups' ? `${(r.groups || []).length}` : kind === 'chips' ? (r.rule ? 'found' : 'none') : kind === 'drags' ? `${(r.rules || []).length}` : kind === 'zoom' ? `${(r.zooms || []).length}` : kind === 'list' ? `${r.list && r.list.seen} rows` : 'done';
      n = kind === 'hovers' ? r.n : kind === 'clicks' ? (r.clicks || []).length : kind === 'groups' ? (r.groups || []).length : kind === 'zoom' ? (r.zooms || []).length : kind === 'drags' ? (r.rules || []).length : kind === 'chips' ? (r.rule ? 1 : 0) : null;
      did.push(`${kind}${c.frameRe ? ' (frame)' : ''} ${what}, ${((Date.now() - t1) / 1000).toFixed(1)} s${A.bg ? '' : ` (${((SLEPT.ms - s1) / 1000).toFixed(1)} s fixed waits)`}`);
    } catch (e) { did.push(`${kind} failed: ${String(e.message || e).slice(0, 120)}`); REC.notes.push(`${state}: the automatic ${kind} failed (${String(e.message || e).slice(0, 120)}); record side ${kind} on it if it matters`); }
    finally {
      if (own) floorMs += Date.now() - t1;
      // A background sweep's fixed waits can't be told from the presenter's or another window's (one counter): none.
      recTl('sweep', t1, { why, kind, app: A.id, state, frame: !!c.frameRe || undefined, n, waits: A.bg ? undefined : SLEPT.ms - s1, ...(r && r.floorMs ? { floorMs: r.floorMs } : {}), ...(own ? { own: true } : {}) });
    }
    await recPutBack(A, state, kind);
    return ok;
  };
  const gseen = recSeen('groups', A.id);
  if (o.groups && f.groups.some(id => !gseen.has(id))) { await run('groups'); f.groups.forEach(id => gseen.add(id)); }
  if (o.chips && need('chips') && await run('chips', { widths: o.chipWidths })) ran('chips');
  // How long to wait for a hover to show: learned per app from its own (a Fluent tooltip shows after 250–400 ms in
  // Teams and the admin center, up to 800 ms in Copilot): 1.5× the slowest seen, 450–900 ms, once three have shown.
  // A control that shows nothing costs that wait, and most show nothing.
  const hs = (REC.hoverStats = REC.hoverStats || {})[A.id] = (REC.hoverStats || {})[A.id] || { firsts: [], kinds: {} };
  const learned = hs.firsts.length >= 3 ? Math.round(Math.min(900, Math.max(450, 1.5 * Math.max(...hs.firsts)))) : 900;
  const skipSels = Object.entries(hs.kinds).filter(([, k]) => k.tried >= 10 && !k.shown).map(([sel]) => sel);
  const F = recFloor(), floor = F ? F.keys(A.id) : [];
  const hv = c => ({ waitMs: o.hoverWaitMs || learned, settleMaxMs: 2500, perSel: 8, max: o.hoverMax, maxS: o.hoverMaxS, skipSels, ...(floor.length ? { floor, floorDefer: true, floorShot: name => F.shot(A.page, name), floorMatch: F.match } : {}), ...c });
  if (o.hovers && A.bg) { const n = await recQuickListeners(p).catch(e => { rlogr(`quick: ${state}: listeners: ${String(e.message || e).slice(0, 120)}`); return 0; }); if (n) did.push(`${n} more controls by their own hover listeners`); }
  if (o.hovers) await run('hovers', hv({ skipKeys: [...recSeen('hovers', A.id)] }));
  // The recording's menus are a floor too: clicked whatever the cap or the time, before the ones the audit picks.
  // (Never one the replica can't play: a menu the last recording captured before its pack dropped it.)
  const fc = inFrame => F && F.clicks ? { floorClicks: F.clicks(A.id, inFrame).filter(e => !dropped().includes(e.name)), floorShot: name => F.shot(A.page, name) } : {};
  // The clicks the demo's build dropped (its flow's clickPages drop: a click that goes elsewhere): never clicked again.
  // And the ones the app's pack says the replica can't play (packs flow.dropClicks, in the recording's options).
  const dropped = () => [...(F && F.dropped ? F.dropped(A.id) : []), ...((REC.opts.dropClicks || {})[A.id] || [])];
  if (o.clicks) await run('clicks', { pick: { max: o.clickMax }, maxS: o.clickMaxS, skipNames: [...recSeen('clicks', A.id), ...dropped()], reland: (REC.openFp || {})[state] || null, ...fc(false) });
  for (const [i, fu] of f.frames.entries()) {
    const frameRe = '^' + fu.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (o.hovers) await run('hovers', hv({ frameRe, page: `${state}-frame${i}`, skipKeys: [...recSeen('hovers', A.id + fu)] }));
    if (o.clicks) await run('clicks', { frameRe, page: `${state}-frame${i}`, pick: { max: o.clickMax }, maxS: o.clickMaxS, skipNames: [...recSeen('clicks', A.id + fu), ...dropped()], reland: (REC.openFp || {})[state] || null, ...fc(true) });
  }
  if (o.zoom && need('zoom') && await run('zoom', { zooms: o.zooms || REC.zooms })) ran('zoom');
  if (o.lists && f.list) await run('list');
  // Last: the drag audit moves panes (and puts them back).
  if (o.drags && need('drags') && f.handles && await run('drags', { range: 240, step: 40 })) ran('drags');
  // The recorded hovers that showed nothing the first time: each once more, last, its control found again from
  // scratch (the page may have moved), waiting 2.5 s, within floorRetryS for the screen; not the controls that
  // showed another card (a firm answer). Those still missed, or not
  // tried again, go to her with a picture (the run's hover outcomes).
  if (again.length) {
    const tA = Date.now(), byId = new Map(floor.map(e => [e.id, e]));
    for (const d of again) {
      const entries = d.ids.map(id => byId.get(id)).filter(Boolean);
      if (!entries.length) continue;
      const capS = Math.max(1, o.floorRetryS - (Date.now() - tA) / 1000);
      if (!A.bg) REC.side = `recorded hovers again on ${state}`;
      const t1 = Date.now();
      let shown = 0, capped = false;
      try {
        const r = await recSide(A, { kind: 'hovers', ...hv({ frameRe: d.frameRe, page: `${d.page}-again`, floor: entries, floorDefer: false, floorRetry: true, floorWaitMs: 2500, maxS: capS, skipKeys: d.firm || [] }) });
        shown = entries.filter(e => r.floor && r.floor[e.id] && r.floor[e.id].shown).length; capped = !!r.floorCapped;
        if (capped) { REC.floorRetryCapped = (REC.floorRetryCapped || 0) + 1; REC.notes.push(`${state}: the recorded hovers' second tries reached their ${o.floorRetryS} s before all were tried`); }
        did.push(`recorded hovers again${d.frameRe ? ' (frame)' : ''} ${shown} of ${entries.length}${capped ? ` (stopped at ${o.floorRetryS} s)` : ''}, ${((Date.now() - t1) / 1000).toFixed(1)} s`);
      } catch (e) { did.push(`recorded hovers again failed: ${String(e.message || e).slice(0, 120)}`); }
      finally { recTl('sweep', t1, { why, kind: 'hovers-again', app: A.id, state, frame: !!d.frameRe || undefined, n: shown, tried: entries.length, capped }); }
    }
  }
  if (!A.bg) REC.side = null;
  const tRest = Date.now();
  await recSetBusy(p, true); await recSettle(p, 700, 8000); await recSetBusy(p, false);
  recTl('sweep', tRest, { why, kind: 'restore', app: A.id, state });
  // The screen as it was saved (its side paths each put it back; this is the last look).
  await recPutBack(A, state, 'side states');
  if (A.bg) REC.quick.ms += Date.now() - t0; else REC.time.sweep += Date.now() - t0;
  REC.autos.push({ state, secs: Math.round((Date.now() - t0) / 1000), did, ...(A.bg ? { quick: true } : how.inTab ? { inTab: true } : {}) });
  rlogr(`auto ${state} (${Math.round((Date.now() - t0) / 1000)} s): ${did.join('; ') || 'nothing new'}`);
}
// Quick record (the capture browser only: demo.json capture.quick, or record start --quick). The presenter's tab never
// sweeps a screen's side states: the screen goes to a queue, and a background window of the same browser (same
// profile, same sign-in; off the screen and drawing, as every window there), one per app, sweeps it while she goes on.
// That window may never write (browser.mjs background: every request that isn't a read failed, a socket's send muted).
// It gets to the screen by its address, else by her own steps since a screen it reached by address, when none of them
// writes (Enter, unless in a search box with nothing streamed; a send; a click that started an answer). A screen it
// can't reach is left for record stop: swept in the tab when the tab is still on it, else listed as skipped (record
// side on it, if it matters). The sweep is the same one (recAuto), so the build reads its parts as it always has.
const recBg = () => globalThis.__stuntdoubleBg || null;
const QUICK_TEXT = () => (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').trim().slice(0, 20000);
const recQuickNew = () => ({ queue: [], running: {}, workers: {}, wins: {}, pages: new Map(), look: {}, reached: {}, fallback: [], lost: [], done: 0, queued: 0, ms: 0, stopMs: 0, sendsDropped: 0, max: 4, halt: false });
const recStep = (A, step) => { (A.trail = A.trail || []).push(step); if (A.trail.length > 400) A.trail.shift(); };
// How alike two screens' words are (0 to 1): the words both have over all of them, repeats counted.
function recAlike(a, b) {
  const bag = t => { const m = new Map(); for (const w of String(t || '').toLowerCase().split(' ')) if (w) m.set(w, (m.get(w) || 0) + 1); return m; };
  const A = bag(a), B = bag(b); let both = 0, all = 0;
  for (const k of new Set([...A.keys(), ...B.keys()])) { const x = A.get(k) || 0, y = B.get(k) || 0; both += Math.min(x, y); all += Math.max(x, y); }
  return all ? both / all : 1;
}
function recQuickQueue(A) {
  const Q = REC.quick;
  Q.queue.push({ app: A.id, state: A.state, trail: (A.trail || []).slice(-60) });
  Q.queued++;
  rlogr(`quick: ${A.state} queued for the background sweep`);
  recQuickKick();
}
// One worker per app (its screens in the order she reached them, so what's seen on one isn't swept again on the
// next, as in the tab), up to Q.max apps at once.
function recQuickKick() {
  const Q = REC.quick;
  if (!Q || Q.halt) return;
  for (const app of new Set(Q.queue.map(i => i.app))) {
    if (Q.workers[app] || Object.keys(Q.workers).length >= Q.max) continue;
    Q.workers[app] = recQuickWorker(app).catch(e => rlogr('quick: ' + String(e.message || e).slice(0, 200))).finally(() => { delete Q.workers[app]; recQuickKick(); });
  }
}
async function recQuickWorker(app) {
  const Q = REC.quick;
  while (!Q.halt) {
    const i = Q.queue.findIndex(x => x.app === app);
    if (i < 0) return;
    const item = Q.queue.splice(i, 1)[0];
    Q.running[app] = item.state;
    try { await recQuickOne(item); }
    catch (e) { if (Q.halt) Q.queue.unshift(item); else recQuickFall(item, 'its sweep failed: ' + String(e.message || e).slice(0, 160)); }
    finally { delete Q.running[app]; recCheckpoint(); }
  }
}
function recQuickFall(item, why) {
  REC.quick.fallback.push({ app: item.app, state: item.state, why });
  rlogr(`quick: ${item.state}: not swept in the background (${why}); left for record stop`);
}
async function recQuickOne(item) {
  const Q = REC.quick, A = recApp(item.app), t1 = Date.now();
  let W = Q.wins[item.app];
  if (!W || W.page.isClosed()) {
    const page = await recBg().open();
    W = Q.wins[item.app] = { id: A.id, match: A.match, page, state: null, n: 0, typing: null, viewport: A.viewport, bg: true };
    Q.pages.set(page, A.id);
    await recLight(W);
  }
  W.lost = null; W.state = item.state;
  W.reach = () => recQuickReach(W, item);
  const got = await W.reach().catch(e => ({ why: String(e.message || e).slice(0, 160) }));
  recTl('quick.reach', t1, { app: A.id, state: item.state, how: got.how || undefined, why: got.why || undefined });
  if (Q.halt) { Q.queue.unshift(item); return; }
  if (!got.how) return recQuickFall(item, got.why);
  // Not a screen that isn't done or failed (an error banner, a spinner): a spinner gets time, an error one more
  // reach; else her tab sweeps it at record stop (what a background window saved would show the banner in the replica).
  const stale = await recQuickSettled(W);
  if (stale) return recQuickFall(item, `its screen in the background window showed ${stale}`);
  Q.reached[item.state] = got.how;
  rlogr(`quick: ${item.state}: in the background window by its ${got.how === 'address' ? 'address' : `steps (${got.steps})`}`);
  await recAuto(W);
  // Stopped part way (record start --resume picks it up again).
  if (Q.halt) { const k = REC.autos.map(a => a.state).lastIndexOf(item.state); if (k >= 0 && REC.autos[k].quick) REC.autos.splice(k, 1); Q.queue.unshift(item); return; }
  if (W.lost) Q.lost.push({ state: item.state, why: W.lost });
  Q.done++;
}
// Controls that show something by their own listeners (mouseenter, mouseover, pointerenter, pointerover, focus,
// focusin; a click on one with no address) that the hovers sweep's selector doesn't name (a div with a tooltip
// script): found through the DevTools protocol (DOMDebugger.getEventListeners), handed to the sweep in the page
// (window.__sdListens, read by hover-page.js candidates). Listeners an app puts on its root (React's) aren't any
// control's: those stay with the selector. Main frame, visible elements, at most 1500 looked at. → how many.
const QUICK_LISTEN = /^(mouseenter|mouseover|pointerenter|pointerover|focus|focusin|click)$/;
async function recQuickListeners(p) {
  const s = await ctx.newCDPSession(p);
  try {
    const { result } = await s.send('Runtime.evaluate', { objectGroup: 'sd-listens', expression: `(() => { const named = 'a[href],button,input,textarea,select,summary,label,[role],[tabindex],[title],[aria-describedby],[aria-haspopup],[aria-expanded]'; const out = []; for (const e of document.body ? document.body.querySelectorAll('*') : []) { if (out.length >= 1500) break; if (e.matches(named) || /^(script|style|svg|path|html|body|head)$/.test(e.localName)) continue; const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight || r.width * r.height > innerWidth * innerHeight / 4) continue; out.push(e); } return out; })()` });
    if (!result || !result.objectId) return 0;
    const { result: props } = await s.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    let n = 0;
    for (const pr of props) {
      if (!/^\d+$/.test(pr.name) || !pr.value || !pr.value.objectId) continue;
      const { listeners } = await s.send('DOMDebugger.getEventListeners', { objectId: pr.value.objectId, depth: 0 }).catch(() => ({ listeners: [] }));
      if (!listeners.some(l => QUICK_LISTEN.test(l.type))) continue;
      await s.send('Runtime.callFunctionOn', { objectId: pr.value.objectId, functionDeclaration: 'function () { if (this.closest("a[href]")) return; (window.__sdListens = window.__sdListens || new Set()).add(this); }' }).catch(() => {});
      n++;
    }
    return n;
  } finally { await s.send('Runtime.releaseObjectGroup', { objectGroup: 'sd-listens' }).catch(() => {}); await s.detach().catch(() => {}); }
}
// The element a recorded step names (the recorder page's own matcher: smallest first, shown before hidden), in view.
const QUICK_FIND = m => {
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  let els; try { els = [...document.querySelectorAll(m.sel || '*')]; } catch (e) { return null; }
  els = els.filter(e => (!m.in || e.closest(m.in)) && (m.text === undefined || norm(e.innerText) === m.text) && (m.textStarts === undefined || norm(e.innerText).startsWith(m.textStarts)));
  const area = e => { const r = e.getBoundingClientRect(); return r.width * r.height; }, vis = e => area(e) > 0;
  els.sort((a, b) => area(a) - area(b));
  const e = [...els.filter(vis), ...els.filter(x => !vis(x))][m.nth || 0];
  if (!e) return null;
  let r = e.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) { e.scrollIntoView({ block: 'center' }); r = e.getBoundingClientRect(); }
  return { x: r.x, y: r.y, w: r.width, h: r.height };
};
async function recQuickDo(p, s) {
  const at = async m => { const r = await p.mainFrame().evaluate(QUICK_FIND, m); if (!r) throw new Error(`"${m.text || m.textStarts || m.sel}" isn't there`); return r; };
  const field = async m => { const r = await at(m); await p.mouse.click(r.x + Math.min(r.w / 2, 80), r.y + Math.min(r.h / 2, 20)); await sleep(150); };
  const all = (globalThis.process && globalThis.process.platform) === 'darwin' ? 'Meta+A' : 'Control+A';
  if (s.kind === 'click') { const r = await at(s.spec); await p.mouse.click(r.x + (s.dx !== undefined ? s.dx : r.w / 2), r.y + r.h / 2); }
  else if (s.kind === 'type') { await field(s.spec); await p.keyboard.press(all); await p.keyboard.press('Backspace'); await p.keyboard.type(s.text || '', { delay: 5 }); }
  else if (s.kind === 'clear') { await field(s.spec); await p.keyboard.press(all); await p.keyboard.press('Delete'); }
  else if (s.kind === 'enter') await p.keyboard.press('Enter');
  else if (s.kind === 'esc') await p.keyboard.press('Escape');
  else throw new Error('a step it can\'t do: ' + s.kind);
}
// The background window on a screen: { how: 'address' | 'steps', steps } or { why }.
async function recQuickSettled(W) {
  const look = () => W.page.mainFrame().evaluate(STALE_PAGE).catch(() => null);
  for (let tries = 0, t0 = Date.now(); ; tries++) {
    const s = await look();
    if (!s || s.empty) return null;
    if (s.spinner && !s.error && Date.now() - t0 < 10000) { await poll(800); continue; }
    if (s.error && tries < 1) { const again = await W.reach().catch(() => ({})); if (again.how) continue; }
    return s.error ? `an error ("${s.error}")` : `a spinner (${s.spinner})`;
  }
}
async function recQuickReach(W, item) {
  const p = W.page, Q = REC.quick, state = item.state;
  const at = async () => { await recInstall(p); await recSetOff(p, true); await recSettle(p, 900, 20000); };
  const go = async href => { Q.sendsDropped += await p.evaluate(() => window.__sdSendsDropped || 0).catch(() => 0); await p.goto(href, { waitUntil: 'domcontentloaded', timeout: 60000 }); await at(); };
  // On it: the same signature, else nothing open that it hasn't (and the reverse) and nearly all the same words.
  const on = async id => {
    const look = Q.look[id], st = REC.states[id];
    if (!look || !st) return false;
    if ((await recSig(p)) === st.sig) return true;
    const want = (REC.openFp || {})[id];
    if (want && recOpenDiff(want, await p.mainFrame().evaluate(OPEN_STATE).catch(() => null))) return false;
    return recAlike(await p.mainFrame().evaluate(QUICK_TEXT).catch(() => ''), look.text) >= 0.97;
  };
  const look = Q.look[state];
  if (!look) return { why: 'no address saved for it' };
  await go(look.href);
  if (await on(state)) return { how: 'address' };
  // Her steps back from the screen to one the window reached by its address.
  const steps = [];
  let to = state, from = null;
  for (let i = item.trail.length - 1; i >= 0 && steps.length < 12; i--) {
    const s = item.trail[i];
    if (s.to !== to) continue;
    steps.unshift(s);
    if (Q.reached[s.from] === 'address') { from = s.from; break; }
    to = s.from;
  }
  if (!from) return { why: steps.length >= 12 ? 'more than 12 steps from a screen with an address of its own' : 'not at its address, and no screen before it is' };
  const bad = steps.find(s => s.write || (s.spec && s.spec.frame));
  if (bad) return { why: `its steps include ${bad.write ? `a write (${bad.kind}${bad.spec ? ` on "${bad.spec.text || bad.spec.sel}"` : ''})` : 'one in a frame'}` };
  await go(Q.look[from].href);
  if (!(await on(from))) return { why: `${from} wasn't at its address any more` };
  for (const s of steps) { await recQuickDo(p, s); await sleep(200); await at(); }
  if (await on(state)) return { how: 'steps', steps: steps.length };
  return { why: `her ${steps.length} step${steps.length > 1 ? 's' : ''} from ${from} came to another screen` };
}
// Put back, in the background window: Escape, else the screen reached again; else it's lost (the rest of its sweep
// is left out: never the presenter's take stopped for it).
async function recPutBackBg(W, state, after) {
  if (W.lost) return false;
  const want = (REC.openFp || {})[state], p = W.page;
  const now = () => p.mainFrame().evaluate(OPEN_STATE).catch(() => null);
  let d = want ? recOpenDiff(want, await now()) : null;
  for (let i = 0; i < 2 && d && (d.opened.length || d.panesIn.length); i++) { await p.keyboard.press('Escape').catch(() => {}); await sleep(500); d = recOpenDiff(want, await now()); }
  if (!d) return true;
  const r = await W.reach().catch(e => ({ why: String(e.message || e).slice(0, 160) }));
  if (r.how) { rlogr(`quick: ${state}: after ${after}, reached again`); return true; }
  W.lost = `after ${after}: ${r.why}`;
  rlogr(`quick: ${state}: after ${after}, lost (${r.why})`);
  return false;
}
// Record stop: the background sweep finished, then the screens it couldn't reach swept in the tab where the tab is
// still on one; the rest stay listed as skipped.
async function recQuickFinish() {
  const Q = REC.quick, t0 = Date.now();
  if (Q.queue.length || Object.keys(Q.running).length) rlogr(`quick: waiting for the background sweep (${Q.queue.length} queued, ${Object.keys(Q.running).length} running)`);
  recQuickKick();
  while ((Q.queue.length || Object.keys(Q.workers).length) && Date.now() - t0 < 30 * 60000) await poll(200);
  for (const f of Q.fallback) {
    const A = recApp(f.app);
    if (A.state !== f.state || f.swept) continue;
    f.swept = 'in the tab, at stop';
    await recAuto(A, { inTab: true, why: 'quick-stop' });
  }
  for (const W of Object.values(Q.wins)) { Q.sendsDropped += await W.page.evaluate(() => window.__sdSendsDropped || 0).catch(() => 0); await W.page.close().catch(() => {}); }
  Q.wins = {};
  Q.stopMs = Date.now() - t0;
}
// What quick record has done (record status, record stop, recording.json).
function recQuickSay() {
  const Q = REC.quick;
  if (!Q) return undefined;
  const tl = REC.tl || [], bg = recBg() ? recBg().log() : { held: [], reads: 0 };
  return {
    queued: Q.queue.length, running: Object.values(Q.running), done: Q.done, total: Q.queued,
    byAddress: Object.values(Q.reached).filter(h => h === 'address').length, bySteps: Object.values(Q.reached).filter(h => h === 'steps').length,
    parts: tl.filter(e => e.what === 'sweep' && e.why === 'quick').reduce((n, e) => n + (e.n || 0), 0),
    fallbacks: Q.fallback.map(f => ({ state: f.state, why: f.why, swept: f.swept || 'skipped' })), lost: Q.lost,
    heldWrites: bg.held.length, held: bg.held.slice(-50), sendsDropped: Q.sendsDropped, assetsFromMemory: bg.served || 0, secs: Math.round(Q.ms / 100) / 10,
  };
}
// The recording so far, kept by the receiver after every step (raw/recording-partial.json): record start --resume
// picks up from it after an interruption (the agent restarted, Chrome reloaded).
function recSnapshot() {
  const states = Object.fromEntries(Object.entries(REC.states).map(([k, st]) => [k, { ...st }]));
  return { kit: 1, savedAt: new Date().toISOString(), t0: REC.t0, opts: REC.opts, zooms: REC.zooms, apps: REC.apps.map(a => ({ id: a.id, match: a.match, state: a.state, n: a.n, viewport: a.viewport, trail: a.trail })), states, sigs: Object.fromEntries(Object.entries(REC.sigs).map(([k, m]) => [k, [...m]])), streams: REC.streams, beats: REC.beats, path: REC.path, notes: REC.notes, drags: REC.drags, sides: REC.sides, seq: REC.seq, seqs: REC.seqs, active: REC.active, actions: REC.actions, time: REC.time, tl: REC.tl, hoverStats: REC.hoverStats, autoDone: [...REC.autoDone], autos: REC.autos, quick: REC.quick ? recQuickKeep() : undefined, seen: Object.fromEntries(Object.entries(REC.seen).map(([k, m]) => [k, Object.fromEntries(Object.entries(m).map(([kk, v]) => [kk, [...v]]))])) };
}
// Quick record's queue and what it knows, for a resume (the screens being swept go back in the queue).
const recQuickKeep = () => { const Q = REC.quick; return { queue: Q.queue, look: Q.look, reached: Q.reached, fallback: Q.fallback, lost: Q.lost, done: Q.done, queued: Q.queued, ms: Q.ms, sendsDropped: Q.sendsDropped }; };
let recSaving = null;
function recCheckpoint() { if (!REC.on) return; const snap = recSnapshot(); recSaving = (recSaving || Promise.resolve()).then(() => post('/recording-partial', snap)).catch(() => {}); }

// record start --resume: the recording from the receiver's last checkpoint. Each app's tab has to be on the screen it
// was on (the status lists any that aren't); the screens left without side states get them first.
async function recResume(c) {
  const snap = await page0.request.get(RX + '/recording-partial', { timeout: 30000 }).then(r => r.ok() ? r.json() : null).catch(() => null);
  if (!snap || !snap.states) { REC.on = false; return { error: 'nothing to resume (no checkpoint in the raw folder)' }; }
  Object.assign(REC, { t0: snap.t0, opts: { ...snap.opts, ...(c.record || {}) }, zooms: snap.zooms || c.zooms, states: snap.states, streams: snap.streams, beats: snap.beats, path: snap.path, notes: snap.notes, drags: snap.drags, sides: snap.sides, seq: snap.seq, active: snap.active, actions: snap.actions, time: snap.time || REC.time, tl: snap.tl || [], hoverStats: snap.hoverStats || {}, autos: snap.autos || [], autoDone: new Set(snap.autoDone || []) });
  REC.opts.groups = { button: 'button[aria-expanded][aria-controls]', ...(REC.opts.groups || {}) };
  REC.quick = (snap.quick || c.quick) && recBg() ? Object.assign(recQuickNew(), snap.quick || {}) : null;
  REC.sigs = Object.fromEntries(Object.entries(snap.sigs).map(([k, v]) => [k, new Map(v)]));
  REC.opts = recModeOpts(REC.opts);
  REC.hashes = {}; REC.fresh = {}; REC.lastStep = {}; REC.seqs = snap.seqs || {};
  for (const [id, st] of Object.entries(REC.states)) if (st.hash) (REC.hashes[st.app] = REC.hashes[st.app] || new Map()).set(st.hash, id);
  REC.seen = Object.fromEntries(Object.entries(snap.seen || {}).map(([k, m]) => [k, Object.fromEntries(Object.entries(m).map(([kk, v]) => [kk, new Set(v)]))]));
  const off = [];
  for (const a of snap.apps) {
    const p = await pageFor(a.match);
    REC.apps.push({ id: a.id, match: a.match, page: p, state: a.state, n: a.n, typing: null, viewport: a.viewport, trail: a.trail || [] });
    if (REC.opts.mode === 'checkpoints') recWatchNet(p);
    // Light again: the worker that set it is gone, and with it the tab's emulation.
    await recLight(REC.apps[REC.apps.length - 1]);
    await recInstall(p);
    const sig = await recSettle(p, 600, 8000);
    if (sig !== (REC.states[a.state] || {}).sig && (REC.sigs[a.id] || new Map()).get(sig) !== a.state) off.push(`${a.id}: bring the tab back to ${a.state} (as captured in raw/shots/${(REC.states[a.state] || {}).snap}.png), then go on`);
    // Checkpoint recording: the tab (reloaded, or another window) takes its screen's ids. One that isn't that screen
    // as saved takes them at its first click: every control is new to it, so the click waits for the screen's save.
    const cur = REC.states[a.state];
    if (REC.opts.mode === 'checkpoints' && cur && cur.hash) {
      const r = await H.snap(p, a.state, { ids: true, probe: true, shot: false, known: h => h === cur.hash ? a.state : null, seqOf: s => REC.seqs[s] }).catch(() => null);
      if (!r || r.same !== a.state) await recEach(p, () => { window.__sdSeen = new WeakSet(); });
    }
  }
  REC.autoQueue = REC.apps.filter(a => !REC.autoDone.has(a.state) && !(REC.states[a.state] || {}).typedOf).map(a => a.id);
  rlogr(`resumed: ${Object.keys(REC.states).length} screens, ${REC.path.length} steps`);
  REC.loopP = recLoop();
  recQuickKick();
  REC.resumed = { at: new Date().toISOString(), states: Object.keys(REC.states).length, steps: REC.path.length, notOnTheirScreen: off };
  return { recording: true, resumed: true, states: Object.keys(REC.states).length, steps: REC.path.length, active: REC.active, notOnTheirScreen: off };
}

// Checkpoint recording's options: ids on, nothing swept, a quiet page (quietMs) is a settled one.
function recModeOpts(opts) {
  if (opts.mode !== 'checkpoints') return opts;
  return { ...opts, ids: true, auto: false, quietMs: opts.quietMs || 500, minMs: opts.minMs || 300 };
}
// Requests in flight, for "quiet" (driver isQuiet): the extension's pages count them already; a Playwright page (the
// capture browser, the agent) from its own request events. Sockets and event streams stay open and don't count.
function recWatchNet(p) {
  if (p.net || typeof p.on !== 'function') return;
  p.net = new Map(); p.netAt = Date.now();
  const skip = /^(websocket|eventsource|ping|other|manifest)$/;
  p.on('request', r => { try { if (skip.test(r.resourceType())) return; } catch (e) { return; } p.net.set(r, Date.now()); p.netAt = Date.now(); });
  const done = r => { if (p.net.delete(r)) p.netAt = Date.now(); };
  p.on('requestfinished', done); p.on('requestfailed', done);
}
OPS.recordStart = async c => {
  if (REC.on) return { error: 'already recording' };
  const opts = recModeOpts({ everyMs: 400, settleMs: 2500, typeIdleMs: 1200, streamMinMs: 1500, streamMinFrames: 4, streamMaxMs: 10000, maxS: 240, busy: [], ignore: [], ...(c.record || {}) });
  opts.groups = { button: 'button[aria-expanded][aria-controls]', ...(opts.groups || {}) };
  Object.assign(REC, { on: true, resumed: undefined, held: null, time: { sweep: 0, capture: 0, confirm: 0, product: 0 }, stop: false, paused: false, opts, apps: [], states: {}, sigs: {}, streams: {}, beats: [], path: [], notes: [], drags: [], log: [], sides: { zoom: [], lists: [], hovers: [], clicks: [], drags: [], groups: [], chips: [] }, actions: 0, blocked: 0, t0: Date.now(), seq: 0, active: null, autoDone: new Set(), autos: [], autoQueue: [], seen: {}, side: null, zooms: c.zooms, tl: [], sweepWhy: 'start', hoverStats: {}, openFp: {}, putBack: [], unrestored: null, lost: null, hashes: {}, fresh: {}, lastStep: {}, seqs: {} });
  REC.parallel = !!c.parallel;
  REC.quick = null;
  if (c.resume) return recResume(c);
  if (c.quick && opts.mode === 'checkpoints') { REC.notes.push('checkpoint recording sweeps nothing: capture.quick is left off'); c = { ...c, quick: false }; }
  if (c.quick) { if (recBg()) REC.quick = recQuickNew(); else REC.notes.push('quick record needs the capture browser (demo.json "recorder": "capture"): recorded the usual way'); }
  // Every app's tab, or nothing starts: which aren't open, all at once.
  const missing = [];
  for (const a of c.apps || []) {
    const p = await pageFor(a.match).catch(() => null);
    if (!p) { missing.push(`${a.id} (a tab whose address has ${a.match})`); continue; }
    REC.apps.push({ id: a.id, match: a.match, page: p, state: null, n: 0, typing: null });
    REC.sigs[a.id] = new Map();
    if (opts.mode === 'checkpoints') { REC.hashes[a.id] = new Map(); recWatchNet(p); }
  }
  if (missing.length || !REC.apps.length) { REC.on = false; return { error: missing.length ? `not open: ${missing.join(', ')}. Open ${missing.length > 1 ? 'them' : 'it'} in the browser the recorder is in, then start again` : 'the demo has no apps to record' }; }
  // A new take starts clean: the page keeps what was clicked since the last one (its queue outlives Stop, and a
  // reload), and Nov 20's second take began with a click made between takes.
  for (const A of REC.apps) { const t1 = Date.now(); rlogr(`start: ${A.id}: getting ready (${A.page.frames().length} frames)`); await A.page.bringToFront(); await recLight(A); await recInstall(A.page); await recEach(A.page, () => { if (window.__rkrec) window.__rkrec.drain(); }); A.viewport = await A.page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: Math.round(devicePixelRatio * 100) / 100 })).catch(() => null); if (A.viewport) { A.viewport.zoom = Math.round(((A.page.zoom ? await A.page.zoom() : 1) || 1) * 1000) / 1000; A.viewport.browser = await A.page.evaluate(() => { const b = ((navigator.userAgentData && navigator.userAgentData.brands) || []).map(x => x.brand).join(' '); return /Microsoft Edge/.test(b) ? 'msedge' : /Google Chrome/.test(b) ? 'chrome' : 'chromium'; }).catch(() => 'chromium'); const ts = A.page.tabSize ? await A.page.tabSize() : null; if (ts) { A.viewport.tabWidth = ts.width; A.viewport.tabHeight = ts.height; } } recTl('start.ready', t1, { app: A.id, frames: A.page.frames().length }); }
  // A start screen that can't be saved (Leave out refused it) ends the take before it begins: nothing to stop after.
  try {
    for (const A of REC.apps) {
      const t1 = Date.now();
      rlogr(`start: ${A.id}: capturing its start screen`);
      await A.page.bringToFront();
      if (c.neutral) await A.page.mouse.move(c.neutral[0], c.neutral[1]);
      const sig = await recSettle(A.page, 800, 15000);
      await recSetBusy(A.page, true);
      try { await recAddState(A, `${A.id}-start`, sig); } finally { await recSetBusy(A.page, false); }
      A.state = `${A.id}-start`;
      REC.fresh[A.id] = A.state;
      recTl('start.capture', t1, { app: A.id, state: A.state });
    }
  } catch (e) { REC.on = false; await CDPX_release().catch(() => {}); throw e; }
  const first = c.first ? recApp(c.first) : REC.apps[0];
  await first.page.bringToFront();
  REC.active = first.id;
  REC.path.push({ app: first.id, checkpoint: first.state });
  recBeat('start');
  if (recAutoOpts()) REC.autoQueue = [...REC.apps.filter(a => a.id !== first.id).map(a => a.id), first.id];
  recCheckpoint();
  REC.loopP = recLoop();
  return { recording: true, states: Object.keys(REC.states), auto: !!recAutoOpts(), quick: !!REC.quick, mode: opts.mode || undefined, go: opts.mode === 'checkpoints' ? `run the demo in ${first.id} at your own pace: each screen is saved once it's quiet, and nothing else is swept` : REC.quick ? `run the demo in ${first.id} at your own pace: each new screen's side states are swept in a background window while you go on` : `${recAutoOpts() ? 'the recorder first captures each start screen\'s side states (status busy); then ' : ''}run the demo in ${first.id}; after each action wait until record status shows busy: false (each new screen's side states are captured then)` };
};
// Paused (by the presenter, or because the browser's "debugging" bar was closed): nothing they do is recorded. Go on
// picks up where it stopped once each tab is back on the screen it was on (what they did while paused is dropped);
// a tab that isn't says which (anyway: go on from where it is).
// In the extension, every tab the recorder attached to (side tabs too); with Playwright (the CLI), nothing to do.
const CDPX_release = async () => { if (typeof CDPX !== 'undefined') await CDPX.ctx.detachAll(); };
const recBarClosed = () => REC.apps.some(A => A.page.detachReason === 'canceled_by_user');
OPS.recordPause = async () => {
  if (!REC.on) return { error: 'not recording' };
  if (!REC.held) {
    REC.held = { why: 'you', since: Date.now(), sigs: {} };
    // How the tab being recorded looks now, to tell on Go on whether it's been moved on.
    const A = REC.apps.find(a => a.id === REC.active);
    if (A) REC.held.sigs[A.id] = await recSig(A.page).catch(() => null);
    rlogr('paused');
  }
  return { held: REC.held.why };
};
OPS.recordGoOn = async c => {
  if (!REC.on) return { error: 'not recording' };
  if (!REC.held) return { recording: true };
  for (let i = 0; i < 100 && REC.busyNow; i++) await sleep(100);
  const off = [];
  for (const A of REC.apps) {
    A.page.detachReason = null;
    // After the bar was closed the tab was let go: attaching again shows the bar again.
    if (A.page.attach) await A.page.attach().catch(e => rlogr(`going on: ${A.id}: ${e.message || e}`));
    await recLight(A);
    await recInstall(A.page);
    for (const f of A.page.frames()) await recEval(A.page, f, 'window.__rkrec ? window.__rkrec.drain() : null').catch(() => {});
    A.typing = null;
    // Only the tab being recorded is checked: the others sat in the background, where live content (a time, a
    // count) moves on by itself and a signature from minutes ago no longer matches (Nov 21, on real tabs: all four
    // apps "moved" when one was touched). It's compared with how it looked at Pause, else with its recorded screen.
    if (A.id !== REC.active) continue;
    const sig = await recSettle(A.page, 600, 8000), was = (REC.held.sigs || {})[A.id];
    if (sig !== was && sig !== (REC.states[A.state] || {}).sig && (REC.sigs[A.id] || new Map()).get(sig) !== A.state) off.push(A.id);
  }
  if (off.length && !(c && c.anyway)) return { held: REC.held.why, off };
  rlogr(`going on${off.length ? ` (${off.join(', ')} not on the screen it was paused on)` : ''}`);
  REC.held = null;
  return { recording: true, goOn: true, states: Object.keys(REC.states).length };
};
// For the selftest: what closing the browser's "debugging" bar does (every tab let go, the reason given).
OPS.testCloseBar = async () => {
  for (const A of REC.apps) { await chrome.debugger.detach({ tabId: A.page.tabId }).catch(() => {}); A.page.onDetach(); A.page.detachReason = 'canceled_by_user'; }
  return { closed: REC.apps.length };
};
// Stops recording without writing the recording, as if the agent had died (for testing record start --resume).
OPS.recordAbort = async () => { if (!REC.on) return { error: 'not recording' }; REC.stop = true; await REC.loopP; await recQuickHalt(); await recSaving; for (const A of REC.apps) await recSetBusy(A.page, false).catch(() => {}); REC.on = false; await CDPX_release(); return { aborted: true }; };
// Quick record stopped short (record abort): its windows closed, the screens it was on back in the queue, kept.
async function recQuickHalt() {
  const Q = REC.quick;
  if (!Q) return;
  Q.halt = true;
  for (const W of Object.values(Q.wins)) await W.page.close().catch(() => {});
  const t0 = Date.now();
  while (Object.keys(Q.workers).length && Date.now() - t0 < 60000) await poll(200);
  Q.wins = {}; Q.pages = new Map(); Q.halt = false;
  recCheckpoint();
}
// Where the time went: the recorder's own work (side states swept, screens captured, making sure an action was done)
// apart from the product's (its answers), in seconds.
// From the timeline: the take's wall clock split into what the recorder did (start, start-screen sweeps, each screen's
// sweeps by kind, captures), the product (answers streaming), the presenter's actions held for the recorder, and the
// presenter's own time (everything else: reading, moving, typing). Spans don't overlap (one loop does the work).
function recTiming() {
  const t = REC.time, r = x => Math.round(x / 100) / 10, tl = REC.tl || [];
  const sum = f => tl.filter(f).reduce((n, e) => n + e.ms, 0);
  const wall = Date.now() - REC.t0;
  const start = sum(e => /^start\./.test(e.what)), stop = sum(e => e.what === 'stop');
  const startSweeps = sum(e => e.what === 'sweep' && e.why === 'start'), screenSweeps = sum(e => e.what === 'sweep' && e.why === 'screen'), sideSweeps = sum(e => e.what === 'sweep' && e.why === 'side');
  const actions = sum(e => e.what === 'action'), typed = sum(e => e.what === 'typed');
  const product = tl.filter(e => e.what === 'action').reduce((n, e) => n + (e.productMs || 0), 0);
  // Quick record's background sweep runs beside her (not in the take's split); record stop's wait for it is stop's.
  const quick = sum(e => (e.what === 'sweep' && e.why === 'quick') || e.what === 'quick.reach');
  const kinds = {};
  for (const e of tl.filter(e => e.what === 'sweep')) { const k = kinds[e.kind] = kinds[e.kind] || { secs: 0, waitSecs: 0, runs: 0, found: 0 }; k.secs += e.ms; k.waitSecs += e.waits || 0; k.runs++; k.found += e.n || 0; }
  for (const k of Object.values(kinds)) { k.secs = r(k.secs); k.waitSecs = r(k.waitSecs); }
  const busy = start + startSweeps + screenSweeps + sideSweeps + actions + typed + stop;
  return {
    wallSecs: r(wall), startSecs: r(start), startSweepSecs: r(startSweeps), screenSweepSecs: r(screenSweeps), sideSweepSecs: r(sideSweeps),
    actionSecs: r(actions), typedSecs: r(typed), productSecs: r(product), heldSecs: r(sum(e => e.what === 'held')), stopSecs: r(stop),
    presenterSecs: r(Math.max(0, wall - busy)), sweepKinds: kinds, screens: Object.keys(REC.states || {}).length,
    // As before (the app's Recorded line): the recorder's own time and the product's.
    recorderSecs: r(start + startSweeps + screenSweeps + sideSweeps + actions + typed - product), sweepSecs: r(t.sweep), captureSecs: r(t.capture), confirmSecs: r(t.confirm),
    ...(REC.quick ? { quickSecs: r(quick), quickStopSecs: r(REC.quick.stopMs) } : {}),
  };
}
OPS.recordStatus = async () => REC.on ? { recording: true, quick: recQuickSay(), unrestored: REC.unrestored || undefined, lost: REC.lost || undefined, gateWait: (recOwn() && recOwn().waiting()) || (recNotice() && recNotice().waiting()) || undefined, held: REC.held ? { why: REC.held.why, secs: Math.round((Date.now() - REC.held.since) / 1000) } : undefined, at: REC.at, atSecs: REC.atSince ? Math.round((Date.now() - REC.atSince) / 1000) : null, resumed: REC.resumed, timing: recTiming(), busy: !!REC.busyNow || REC.autoQueue.length > 0, side: REC.side || undefined, autos: REC.autos.length, chromeSecs: Math.round((Date.now() - REC.t0) / 1000), typing: REC.apps.filter(a => a.typing && !a.typing.done).map(a => a.id), actions: REC.actions, blocked: REC.blocked, active: REC.active, states: Object.fromEntries(REC.apps.map(a => [a.id, a.state])), count: Object.keys(REC.states).length, streams: Object.keys(REC.streams).length, log: REC.log.slice(-8), steps: REC.path.length, recent: REC.path.slice(-8) } : { recording: false };
OPS.recordStop = async () => {
  if (!REC.on) return { error: 'not recording' };
  // What the page still holds (a click it's waiting to do: the loop picks it up a second or more later on a busy app)
  // is done and captured first. Nov 20: Record for me's last click was dropped here, so its screen never existed.
  // Paused (Pause, or the debugging bar closed): nothing done since counts, so there's nothing to wait for.
  REC.quiet = 0;
  if (REC.held) for (const A of REC.apps) A.typing = null;
  const tStop = Date.now();
  for (const t0 = Date.now(); !REC.paused && !REC.held && REC.quiet < 2 && Date.now() - t0 < 300000;) await poll(150);
  REC.stop = true; await REC.loopP;
  if (REC.quick) await recQuickFinish();
  recTl('stop', tStop);
  for (const A of REC.apps) { if (A.typing && !A.typing.done) await recTyped(A); await recSetBusy(A.page, false); }
  const states = Object.fromEntries(Object.entries(REC.states).map(([k, s]) => { const { typedOf, hash, ...rest } = s; return [k, rest]; }));
  const rec = { kit: 1, recordedAt: new Date(REC.t0).toISOString(), secs: Math.round((Date.now() - REC.t0) / 1000), opts: REC.opts,
    timing: recTiming(), apps: REC.apps.map(a => ({ id: a.id, match: a.match, start: `${a.id}-start`, end: a.state, viewport: a.viewport || undefined })),
    // The window it was recorded in (the first app's): the replica is compared and laid out at this size, not demo.json's default.
    viewport: (REC.apps.find(a => a.viewport) || {}).viewport || undefined, states, streams: REC.streams, beats: REC.beats, path: REC.path, notes: REC.notes, drags: REC.drags, sides: REC.sides, autos: REC.autos, log: REC.log, timeline: REC.tl, ...(REC.putBack && REC.putBack.length ? { putBack: REC.putBack } : {}), ...(REC.quick ? { quick: recQuickSay() } : {}) };
  await post('/recording', rec);
  REC.on = false;
  // The recording's done: let go of every tab, so Chrome's debugging bar isn't on the stage when you rehearse or present.
  await CDPX_release();
  return { states: Object.keys(states).length, streams: Object.keys(REC.streams).length, beats: REC.beats.length, steps: REC.path.length, notes: REC.notes, blocked: REC.blocked, secs: rec.secs, timing: rec.timing, autoSecs: REC.autos.reduce((n, a) => n + a.secs, 0), autos: REC.autos.map(a => `${a.state} ${a.secs} s: ${a.did.join('; ') || 'nothing new'}`), ...(REC.quick ? { quick: rec.quick } : {}) };
};
// Step groups on this screen (record side groups): each closed group is opened (the page's own click), the screen is
// captured with them open, and they're closed again. What the build needs: a real closed/open pair (the screen's own
// capture and this one), each group's list as the product shows it open, and which groups keep their list in the page
// and open by a class swap (grid) rather than a list put in and slid open. Main frame only.
async function recGroups(A, state, c) {
  const p = A.page, sel = c.button || REC.opts.groups.button, label = c.label || REC.opts.groups.label || null;
  const look = () => p.mainFrame().evaluate(([sel, label]) => {
    const norm = s => (s || '').replace(/\s+/g, ' ').trim();
    const key = b => { const el = (label && b.querySelector(label)) || b; const c = el.cloneNode(true); c.querySelectorAll('[aria-hidden="true"]').forEach(e => e.remove()); return norm(c.textContent); };
    return [...document.querySelectorAll(sel)].map(b => {
      const id = b.getAttribute('aria-controls'), r = id && document.getElementById(id), br = b.getBoundingClientRect();
      if (!r || br.width < 2) return null;
      return { id, label: key(b), expanded: b.getAttribute('aria-expanded') === 'true', cls: r.getAttribute('class') || '', style: r.getAttribute('style') || '', innerKids: r.firstElementChild ? r.firstElementChild.childElementCount : -1 };
    }).filter(Boolean);
  }, [sel, label]);
  const press = async id => {
    const pt = await p.mainFrame().evaluate(id => { const b = document.querySelector(`[aria-controls="${CSS.escape(id)}"]`); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + Math.min(40, r.width / 2), y: r.y + r.height / 2 }; }, id);
    if (!pt) return false;
    await p.mouse.move(pt.x, pt.y, { steps: 3 }); await sleep(150); await p.mouse.click(pt.x, pt.y); await sleep(200);
    await recSettle(p, 700, 8000);
    return true;
  };
  const rest = REC.states[state].sig;
  const before = (await look()).filter(g => !g.expanded);
  if (!before.length) return { state, groups: 0, note: `no closed groups (${sel}) on this screen` };
  for (const g of before) await press(g.id);
  const after = await look();
  const snap = 'grp-' + state;
  await p.mouse.move(c.neutral ? c.neutral[0] : 4, c.neutral ? c.neutral[1] : 4); await sleep(300);
  await H.snap(p, snap);
  const groups = before.map(g => {
    const o = after.find(x => x.id === g.id) || {};
    const cA = new Set(g.cls.split(/\s+/).filter(Boolean)), oA = new Set((o.cls || '').split(/\s+/).filter(Boolean));
    // Kept in the page and opened by a class swap (grid), or put in and slid open to its height (list).
    const grid = g.innerKids > 0 && !/height:/.test(o.style || '') && [...oA].some(x => !cA.has(x));
    return { id: g.id, label: g.label, opened: !!o.expanded, kind: grid ? 'grid' : 'list', closedOnly: [...cA].filter(x => !oA.has(x)), openOnly: [...oA].filter(x => !cA.has(x)) };
  });
  for (const g of [...groups].reverse()) if (g.opened) await press(g.id);
  await p.mouse.move(4, 4); await recSettle(p, 700, 8000);
  if ((await recSig(p)) !== rest) REC.notes.push(`${state}: after the step groups the page isn't as it was; check the screen before going on`);
  REC.sides.groups.push({ app: A.id, state, closed: REC.states[state].snap, open: snap, button: sel, label: label || undefined, chevron: c.chevron || REC.opts.groups.chevron || undefined, groups });
  return { state, snap, groups: groups.map(g => `${g.label}: ${g.opened ? g.kind : "didn't open"}`) };
}
// A chip list that shows a few rows and then "+N" (record side chips): if the screen shows no "+N", the window is
// narrowed until it does (widths), the screen is captured there (the chip's markup, marked data-d1-plusmark), "+N" is
// clicked to see what it becomes ("Show less", its label), and clicked again; then the window goes back. Writes a
// chips layout rule. ARGS: { list?: selector, widths?: [px] }
async function recChips(A, state, c) {
  const p = A.page;
  const probe = () => p.mainFrame().evaluate(listSel => {
    const norm = s => (s || '').replace(/\s+/g, ' ').trim();
    // A list can keep a copy of its "+N" out of sight to measure it (Copilot's Workspace chips: visibility hidden): not the chip.
    const vis = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.display !== 'none' && cs.visibility !== 'hidden'; };
    for (const ul of document.querySelectorAll(listSel || 'ul,ol,[role=list]')) {
      const items = [...ul.children].filter(e => !/^(script|template|style)$/.test(e.localName));
      const plus = items.find(e => vis(e) && /^\+\d+$/.test(norm(e.textContent)));
      if (!plus) continue;
      plus.setAttribute('data-d1-plusmark', '');
      const btn = plus.querySelector('button,[role=button]') || plus;
      const shown = items.filter(vis);
      const rows = new Set(shown.map(e => Math.round(e.getBoundingClientRect().top))).size;
      const cs = getComputedStyle(ul);
      let gap = parseFloat(cs.columnGap);
      if (!(gap >= 0)) { const [a, b] = shown; gap = a && b ? Math.round(b.getBoundingClientRect().left - a.getBoundingClientRect().right) : 4; }
      const lm = ul.closest('aside,nav,main,header,footer,[role=complementary],[role=navigation],[role=main],[role=region][aria-label],section[aria-label]');
      const q = v => v.replace(/"/g, '\\"');
      const tagSel = e => e.localName + (e.getAttribute('role') ? `[role="${e.getAttribute('role')}"]` : '') + (e.getAttribute('aria-label') ? `[aria-label="${q(e.getAttribute('aria-label'))}"]` : '');
      const r = btn.getBoundingClientRect();
      return { list: (lm ? tagSel(lm) + ' ' : '') + tagSel(ul), item: tagSel(plus).replace(/\[aria-label="[^"]*"\]/, ''), tag: plus.localName, rows: Math.max(1, rows), gap, n: items.length - 1, label: btn.getAttribute('aria-label'), text: norm(btn.textContent), x: r.x + r.width / 2, y: r.y + r.height / 2, vw: innerWidth };
    }
    return null;
  }, c.list || null);
  const base = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
  const s = await ctx.newCDPSession(p);
  let found = await probe(), narrowed = false;
  // Narrowing the window only finds a "+N" in a row of chips: a list with a few items side by side. None, no sweep.
  if (!found && !(await p.mainFrame().evaluate(listSel => [...document.querySelectorAll(listSel || 'ul,ol,[role=list]')].some(ul => {
    const tops = [...ul.children].map(e => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? Math.round(r.top) : null; }).filter(t => t !== null);
    return tops.length >= 3 && tops.length - new Set(tops).size >= 1;
  }), c.list || null).catch(() => true))) { await s.detach().catch(() => {}); return { state, note: 'no row of chips on this screen' }; }
  try {
    for (const w of c.widths || [1366, 1280, 1180, 1100, 1024, 960, 900, 800, 700]) {
      if (found || w >= base.w) continue;
      await s.send('Emulation.setDeviceMetricsOverride', { width: w, height: base.h, deviceScaleFactor: base.dpr, mobile: false });
      narrowed = true;
      await poll(100); await recSettle(p, 700, 8000);
      found = await probe();
    }
    if (!found) return { state, note: 'no "+N" chip on this screen at any width' };
    const snap = 'chips-' + state;
    // The page can draw the chip again at any time (a resize, a re-render): it's found again, and marked, each time:
    // "+N", else the item that's open, else the last one.
    const mark = () => p.mainFrame().evaluate(list => {
      const ul = document.querySelector(list); if (!ul) return null;
      document.querySelectorAll('[data-d1-plusmark]').forEach(e => e.removeAttribute('data-d1-plusmark'));
      const items = [...ul.children].filter(e => !/^(script|template|style)$/.test(e.localName) && getComputedStyle(e).visibility !== 'hidden');
      const m = items.find(e => /^\+\d+$/.test((e.textContent || '').replace(/\s+/g, ' ').trim())) || items.find(e => e.getAttribute('aria-expanded') === 'true' || e.querySelector('[aria-expanded="true"]')) || items[items.length - 1];
      if (!m) return null;
      m.setAttribute('data-d1-plusmark', '');
      const b = m.querySelector('button,[role=button]') || m, r = b.getBoundingClientRect();
      return { label: b.getAttribute('aria-label'), text: (b.textContent || '').replace(/\s+/g, ' ').trim(), expanded: b.getAttribute('aria-expanded'), x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, found.list);
    await p.mouse.move(2, 2); await sleep(300);
    await mark();
    // A source capture only: no screenshot (taking one can make the page draw the chip again, without the mark).
    await H.snap(p, snap, { shot: false });
    const read = mark, at = mark;
    let pt = await at();
    await p.mouse.move(pt.x, pt.y, { steps: 3 }); await sleep(150); await p.mouse.click(pt.x, pt.y); await sleep(300); await recSettle(p, 700, 8000);
    const open = await read();
    pt = await at();
    if (pt) { await p.mouse.move(pt.x, pt.y, { steps: 3 }); await sleep(150); await p.mouse.click(pt.x, pt.y); await sleep(300); await recSettle(p, 700, 8000); }
    const back = await read();
    await p.mainFrame().evaluate(() => document.querySelectorAll('[data-d1-plusmark]').forEach(e => e.removeAttribute('data-d1-plusmark'))).catch(() => {});
    if (!open || open.text === found.text) REC.notes.push(`${state}: clicking "${found.text}" didn't change it; the chips rule shows no "Show less"`);
    if (!back || back.text !== found.text) REC.notes.push(`${state}: "${found.text}" didn't go back after the second click; check the screen`);
    const more = found.label && /\d+/.test(found.label) ? found.label.replace(/\d+/, '{n}') : undefined;
    const rule = { app: A.id, state, list: found.list, item: found.item, rows: found.rows, gap: found.gap, plus: { from: snap, marker: 'data-d1-plusmark=""', tag: found.tag, less: open && open.text !== found.text ? open.text : undefined, labelMore: more, labelLess: open && open.label !== found.label ? open.label || undefined : undefined } };
    REC.sides.chips.push(rule);
    return { state, width: found.vw, rule: `${rule.list} > ${rule.item}: ${rule.rows} rows, gap ${rule.gap}, "${found.text}" → "${open && open.text}"`, labels: [rule.plus.labelMore, rule.plus.labelLess] };
  } finally {
    if (narrowed) { await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); await recViewport(p); await poll(100); }
    await s.detach().catch(() => {});
    await recSettle(p, 700, 8000);
  }
}
// Side paths, from the screen an app is on now. The recorder pauses while they run.
// One side path on the screen an app is on now (for record side, and the automatic ones while recording).
async function recSide(A, c) {
  const state = A.state, p = A.page;
  // Clicks, drags, groups and chips drive the page themselves: the recorder steps aside (off); the others only read.
  const drives = /^(clicks|drags|groups|chips)$/.test(c.kind);
  await (drives ? recSetOff(p, true) : recSetBusy(p, true));
  try {
    await p.bringToFront();
    if (c.kind === 'clicks') {
      const page = c.page || state;
      const out = await SIDE_CLICKS({ ...c, p, page, snapId: 'hov-click-' + page, skip: c.skip || REC.opts.groups.button });
      let frame = null;
      if (out.frameUrl) { const f = p.frames().find(x => x.url().split('?')[0] === out.frameUrl); if (f) frame = await recFrameKey(p, f); }
      const results = out.results.map(r => ({ name: r.name, n: r.n, restore: r.restore, ops: r.ops, portals: r.portals, lazyCss: r.lazyCss, skip: r.skip, effect: r.effect, navigated: r.navigated, ...(r.stayed ? { stayed: r.stayed } : {}), ...(r.again ? { again: true } : {}), ...(r.dismissed ? { dismissed: true } : {}), error: r.error }));
      // Every control tried is known now (another screen of the app won't try it again); a page only if one opened.
      const seen = recSeen('clicks', A.id + (out.frameUrl || '')); for (const r of out.results) if (!r.floor) seen.add(r.name);
      const F = recFloor();
      if (F && F.seenClicks && Object.keys(out.floorClicks || {}).length) F.seenClicks({ app: A.id, state, page, floor: out.floorClicks });
      if (results.some(r => r.restore)) REC.sides.clicks.push({ page, app: A.id, base: REC.states[state].snap, frame: frame || undefined, results, ...(out.relearns ? { relearns: out.relearns, relearnMs: out.relearnMs } : {}), ...(out.relanded ? { relanded: out.relanded } : {}), ...(out.lost ? { lost: out.lost } : {}), ...(out.hardReloads ? { hardReloads: out.hardReloads } : {}) });
      await recInstall(p); await recSettle(p, 900, 12000);
      await recPutBack(A, state, 'click audit');
      return { page, frame, controls: out.controls, clicks: results.filter(r => r.restore).map(r => `${r.name}: closes by ${r.restore}${r.lazyCss ? `, ${r.lazyCss} lazy stylesheet(s)` : ''}`), skipped: results.filter(r => !r.restore).map(r => `${r.name}: ${r.skip || r.effect || r.navigated || r.error || 'no effect'}`), secs: out.secs };
    }
    if (c.kind === 'groups') return await recGroups(A, state, c);
    if (c.kind === 'chips') return await recChips(A, state, c);
    if (c.kind === 'drags') {
      const out = await SIDE_DRAGS({ ...c, p, page: c.page || state });
      let frame = null;
      if (out.frameUrl) { const f = p.frames().find(x => x.url().split('?')[0] === out.frameUrl); if (f) frame = await recFrameKey(p, f); }
      const rules = [], why = [];
      for (const rec of out.recs || []) {
        const r = dragRule(rec);
        if (r.rule) rules.push({ app: A.id, frame: frame || undefined, state, ...r.rule, restoredOk: rec.restoredOk });
        else why.push(`${rec.label || rec.testid || 'handle'}: ${r.why}`);
        if (rec.restoredOk === false) REC.notes.push(`${state}: the ${rec.label || 'handle'} drag didn't go back to its size; check the pane`);
      }
      REC.sides.drags.push(...rules);
      await recInstall(p);
      return { found: out.found, rules: rules.map(r => `${r.handle}: ${r.write} ${r.mode}${r.min !== undefined ? ` ${r.min}–${r.max}` : ''} dir ${r.dir}`), skipped: why };
    }
    if (c.kind === 'hovers') {
      const hk = A.id + '|' + (c.frameRe || '');
      REC.hoverCtx = REC.hoverCtx || {};
      const out = await SIDE_HOVERS({ ...c, p, page: c.page || state, ctx: REC.hoverCtx[hk] });
      if (out.ctx && out.ctx.neutral) REC.hoverCtx[hk] = out.ctx;
      let frame = null;
      if (out.frameUrl) { const f = p.frames().find(x => x.url().split('?')[0] === out.frameUrl); if (f) frame = await recFrameKey(p, f); }
      // A recorded hover that showed nothing here is tried again on the app's next screens.
      const missed = k => (out.floorMissKeys || []).includes(k);
      const seen = recSeen('hovers', A.id + (out.frameUrl || '')); for (const k of out.keys || []) if (!missed(k)) seen.add(k);
      const F = recFloor();
      if (F && (out.floorFound || (out.cards || []).length)) F.seen({ app: A.id, state, page: c.page || state, floor: out.floor || {}, found: out.floorFound || {}, tries: out.floorTries || [], cards: out.cards || [] });
      const hs = (REC.hoverStats = REC.hoverStats || {})[A.id] = (REC.hoverStats || {})[A.id] || { firsts: [], kinds: {} };
      hs.firsts.push(...(out.firsts || []));
      for (const [sel, k] of Object.entries(out.kinds || {})) { const t = hs.kinds[sel] = hs.kinds[sel] || { tried: 0, shown: 0 }; t.tried += k.tried; t.shown += k.shown; }
      if (out.n) REC.sides.hovers.push({ page: c.page || state, app: A.id, base: state, frame: frame || undefined });
      return { ...out, frame };
    }
    if (c.kind === 'list') {
      const out = await SIDE_LIST({ ...c, p, id: REC.states[state].snap });
      const sig = await recSig(p);
      REC.sigs[A.id].set(sig, state);
      REC.sides.lists.push({ app: A.id, state, ...out.list });
      return out;
    }
    if (c.kind === 'zoom') {
      const base = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
      const s = await ctx.newCDPSession(p);
      const out = [], t0 = Date.now();
      const domOf = () => p.mainFrame().evaluate(() => { let h = 0; const add = s => { for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; }; for (const e of document.body.getElementsByTagName('*')) { add(e.localName); add(e.getAttribute('class') || ''); add(e.getAttribute('style') || ''); add(e.childElementCount + ''); } return h; }).catch(() => null);
      // The 100% page's markup: a level that matches it needs no capture either.
      let lastDom = await domOf(), prevVw = base.w;
      try {
        for (const z of c.zooms || [110, 125, 150, 175, 200]) {
          if (z === 100) continue;
          // Each zoom is a full snapshot (half a minute on a heavy Power BI page): stop at the screen's budget.
          if (c.maxS && Date.now() - t0 > c.maxS * 1000) { REC.notes.push(`${state}: zoom stopped at the screen's time budget before ${z}%; record side zoom on it if it matters`); break; }
          const k = z / 100;
          const vw = Math.round(base.w / k), vh = Math.round(base.h / k);
          // The override is in the tab's own pixels, and a tab at Chrome's 110% scales them again: the page has to be
          // vw CSS px wide (Nov 2026: a 110% tab's "110%" level was 1135 px, not 1249, and its layout the 125% one).
          const pz = (A.viewport && A.viewport.zoom) || 1;
          const ov = { width: Math.round(vw * pz), height: Math.round(vh * pz), deviceScaleFactor: base.dpr * k / pz, mobile: false };
          await s.send('Emulation.setDeviceMetricsOverride', ov);
          await poll(100); await recSettle(p, 900, 12000);
          const id = `v${z}-${state}`;
          // The page's markup at this size (every element, its classes and inline style): unchanged since the last
          // level captured, its snapshot is used again. The page's CSS (media queries) already lays it out at any
          // size in the replica; a capture is only needed where script changed the page. Each one took up to a
          // minute on a heavy page (Copilot, Nov 20: 279 s for one screen's five levels).
          const dom = await domOf();
          // Unchanged: no capture and no band of its own; the replica shows the level below at this size (the same
          // markup), and its CSS lays it out.
          if (dom !== null && dom === lastDom) { out.push(`${z}% as the level below`); prevVw = vw; continue; }
          lastDom = dom;
          await H.snap(p, id, { clean: true });
          const lm = await p.evaluate(sel => { const o = {}; for (const q of sel) o[q] = [...document.querySelectorAll(q)].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }).filter(b => b[2] > 0 && b[3] > 0).slice(0, 3); return o; }, c.landmarks || ['nav', 'main', 'aside', 'header', '[role=navigation]', '[role=main]', '[role=dialog]', '[role=grid]', '[contenteditable=true]', 'textarea', 'input[type=search]']);
          // bw: the window's width at 100% (the bands are placed from it); pw: the width of the last level checked, whose
          // markup was still the one below (this level's band starts halfway between).
          REC.sides.zoom.push({ app: A.id, state, z, snap: id, vw, vh, dpr: base.dpr * k, bw: base.w, pw: prevVw, ov, landmarks: lm });
          prevVw = vw;
          out.push(`${id} ${vw}x${vh}`);
        }
      } finally { await s.send('Emulation.clearDeviceMetricsOverride').catch(() => {}); await s.detach().catch(() => {}); await recViewport(p); await poll(100); }
      await recSettle(p, 900, 12000);
      return { state, zooms: out };
    }
    throw new Error('side kind: hovers, clicks, drags, groups, chips, list or zoom');
  } finally { await (drives ? recSetOff(p, false) : recSetBusy(p, false)); }
}
// After a window override is cleared: a page with a Playwright viewport (headless) gets it back (the same size again
// is a no-op, hence the 1 px nudge), else the next
// screenshot puts it back late and the page redraws mid-capture (a virtualized list drops the rows it had placed).
async function recViewport(p) { const v = p.viewportSize(); if (v) { await p.setViewportSize({ width: v.width, height: v.height + 1 }).catch(() => {}); await p.setViewportSize(v).catch(() => {}); } }
OPS.recordSide = async c => {
  if (!REC.on) return { error: 'not recording' };
  const A = recApp(c.app || REC.active);
  while (REC.busyNow) await sleep(100);
  REC.paused = true;
  const t1 = Date.now(), s1 = SLEPT.ms;
  try { const r = await recSide(A, c); recCheckpoint(); return r; } finally { REC.paused = false; recTl('sweep', t1, { why: 'side', kind: c.kind, app: A.id, state: A.state, waits: SLEPT.ms - s1 }); }
};
