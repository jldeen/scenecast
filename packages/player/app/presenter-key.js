// Presenter keys: ⌥ (Option) on the Mac; Ctrl+Alt on Windows, where Edge and Windows keep Alt alone for their menus
// (Edge's Alt+F opens its Settings menu, and the page never sees it). Ctrl+Alt works on the Mac too. Detected at
// runtime from the browser's platform, so one replica works on both.
const browserPlatform = () => globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || '';
export const isWindows = (platform = browserPlatform()) => /^win/i.test(platform);
export function presenterKey(event, platform = browserPlatform()) {
  return event.altKey && !event.metaKey && (!isWindows(platform) || event.ctrlKey);
}
// How a key reads on this platform: '⌥F' → 'Ctrl+Alt+F' on Windows, '⌥⇧F' → 'Ctrl+Alt+Shift+F', '⌘R' → 'Ctrl+R'.
export function keyLabel(text, platform = browserPlatform()) {
  if (!isWindows(platform)) return String(text);
  return String(text)
    .replace(/⌃?⌥(⇧?)(\S)/g, (m, sh, k) => `Ctrl+Alt+${sh ? 'Shift+' : ''}${k}`)
    .replace(/⌘(\S)/g, 'Ctrl+$1').replace(/⇧(\S)/g, 'Shift+$1');
}
// A presenter key that's a dead key on her layout (⌥N is ˜ on a US Mac) brings a composition preventDefault can't
// stop, and its character lands in the field she's in. guardDeadKeys(doc) → hold(): until the key comes up (60 ms at
// most) that field lets go of focus and text arriving in the document is turned away; then the field gets focus and
// its caret back. → a promise for that moment. live-agent.js holdDeadKey is the same, for a live app's own window.
export function guardDeadKeys(doc) {
  const win = doc.defaultView;
  let held = null;
  const turnAway = e => { if (!held || deleting) return; if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation(); if (e.type === 'compositionstart' && e.target && e.target.blur) e.target.blur(); };
  for (const type of ['beforeinput', 'compositionstart', 'compositionupdate', 'compositionend', 'keypress']) doc.addEventListener(type, turnAway, true);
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
      const sel = doc.defaultView.getSelection();
      deleting = true;
      try { for (let i = 0; i < n; i++) sel.modify('extend', 'backward', 'character'); if (sel.toString() === e.data) doc.execCommand('delete'); else sel.collapseToEnd(); } finally { deleting = false; }
    }
    if (t && t.blur) t.blur();
  };
  doc.addEventListener('input', takeBack, true);
  return function hold() {
    if (held) return held;
    let el = doc.activeElement;
    if (!el || el === doc.body || !(el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName))) el = null;
    const sel = win.getSelection(), range = el && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const at = el && 'selectionStart' in el ? [el.selectionStart, el.selectionEnd] : null;
    if (el) el.blur();
    let done;
    const back = () => {
      if (!held) return;
      held = null; doc.removeEventListener('keyup', back, true); win.clearTimeout(t);
      if (el && el.isConnected && doc.activeElement !== el) {
        el.focus({ preventScroll: true });
        try { if (at) el.setSelectionRange(at[0], at[1]); else if (range) { sel.removeAllRanges(); sel.addRange(range); } } catch (x) {}
      }
      done();
    };
    const t = win.setTimeout(back, 60);
    held = new Promise(r => { done = r; });
    doc.addEventListener('keyup', back, true);
    return held;
  };
}
