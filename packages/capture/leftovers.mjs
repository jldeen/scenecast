// What the pointer left in a captured screen: a tooltip open over the control it rested on (Copilot's "Model &
// reasoning" over the composer), and a menu row shown hovered (data-highlighted). The replica shows a tooltip when
// she hovers, and highlights a row under her pointer; a capture that already has them shows them for good, at the
// recording's place. Taken out of every screen at build.
import { elementEnd } from './compose.mjs';

// A Base UI tooltip: its positioner is open, takes no pointer events, and holds no menu, dialog, list or link.
const POSITIONER = /<div\b[^>]*\bdata-side="[a-z]+"[^>]*>/g;
function isTooltip(tag, body) {
  return /\sdata-open=""/.test(tag) && /\bpointer-events-none\b/.test((/\sclass="([^"]*)"/.exec(tag) || [])[1] || '')
    && !/\srole="(menu|dialog|alertdialog|listbox)"|<a\s|<button\s|<input\s/.test(body);
}
// A Fluent tooltip placed by Floating UI (an inline translate, data-popper-placement): Teams' "contracts" over the chat
// row the recorder clicked. (Fluent's tooltips rendered in place and hidden carry no position, and stay.)
const PLACED_TIP = /<div\b(?=[^>]*\srole="tooltip")(?=[^>]*\sstyle="[^"]*translate)[^>]*>/g;
function stripPlacedTooltips(html) {
  let out = html, n = 0, from = 0;
  for (;;) {
    PLACED_TIP.lastIndex = from;
    const m = PLACED_TIP.exec(out);
    if (!m) break;
    let st = m.index, en = elementEnd(out, m.index);
    // Its portal node too, when nothing else there shows (Fluent leaves a hidden <span> next to it).
    const root = out.lastIndexOf('<div', st - 1);
    if (root >= 0 && /\sdata-portal-node="true"/.test(out.slice(root, out.indexOf('>', root) + 1)) && out.slice(out.indexOf('>', root) + 1, st).trim() === '') {
      const rEnd = elementEnd(out, root);
      if (out.slice(en, rEnd).replace(/<span hidden=""><\/span>/g, '').replace(/<\/div>$/, '').trim() === '') { st = root; en = rEnd; }
    }
    out = out.slice(0, st) + out.slice(en);
    from = st; n++;
  }
  return { html: out, n };
}
export function stripHoverLeftovers(html, { keepTooltips = false } = {}) {
  const placed = keepTooltips ? { html, n: 0 } : stripPlacedTooltips(html);
  let out = placed.html, n = placed.n, from = 0;
  for (;;) {
    POSITIONER.lastIndex = from;
    const m = POSITIONER.exec(out);
    if (!m) break;
    const end = elementEnd(out, m.index);
    if (!isTooltip(m[0], out.slice(m.index + m[0].length, end))) { from = m.index + m[0].length; continue; }
    // The whole portal it sits in, when it's alone there.
    let st = m.index, en = end;
    const root = out.lastIndexOf('<div', st - 1);
    if (root >= 0 && /\sdata-base-ui-portal=""/.test(out.slice(root, out.indexOf('>', root) + 1)) && out.slice(out.indexOf('>', root) + 1, st).trim() === '') {
      const rEnd = elementEnd(out, root);
      if (out.slice(en, rEnd).replace(/<\/div>/, '').trim() === '') { st = root; en = rEnd; }
    }
    out = out.slice(0, st) + out.slice(en);
    from = st; n++;
  }
  // The control it belonged to, marked open: not a menu's (those say aria-expanded="true").
  if (n) out = out.replace(/<([a-z][\w-]*)\b([^>]*?)\sdata-popup-open=""([^>]*)>/g, (t, tag, a, b) => /\saria-expanded="true"/.test(a + b) ? t : `<${tag}${a}${b}>`);
  const before = out.length;
  out = out.replace(/(<[a-z][\w-]*\b[^>]*?)\sdata-highlighted=""/g, '$1');
  // Keyboard focus the recorder left (its zoom keys, Esc out of a menu): Tabster's data-keyboard-nav and Fluent's
  // data-fui-focus-visible/-within draw a focus ring for good (Teams' ⋯ in every zoom capture). The replica shows
  // one when she uses the keyboard, from her own focus.
  const keyed = out.length;
  out = out.replace(/<[a-z][\w-]*\s[^>]*>/g, t => t.includes('data-fui-focus') || t.includes('data-keyboard-nav') ? t.replace(/\s(?:data-fui-focus-visible|data-fui-focus-within|data-keyboard-nav)(?:="[^"]*")?(?=[\s/>])/g, '') : t);
  return { html: out, tooltips: n, highlighted: before !== keyed, focus: keyed !== out.length };
}
