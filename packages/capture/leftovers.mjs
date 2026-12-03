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
export function stripHoverLeftovers(html) {
  let out = html, n = 0, from = 0;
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
  return { html: out, tooltips: n, highlighted: before !== out.length };
}
