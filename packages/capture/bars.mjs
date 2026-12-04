// Scrollbars in the replica: the ones the capture's picture showed, whatever the presenter's browser draws.
// A clean picture on a Mac hides every scrollbar (driver.js, cleanFor), and the page lays out without their gutter;
// the replica in a browser with classic scrollbars (macOS with a mouse, Windows) put a 15 px gutter back and moved
// every centred column (Dec 2026, demo 7382: 4 of 197 screens within 0.5% of the real pages).
// Each page's <html> gets data-sd-bars: 0 (no scrollbars, scrolling kept) or the gutter the page had (classic bars,
// drawn by the player only where the browser's own differ: player/app/variants.js, matchBars).

// The gutter a captured page's scrollbars take in the replica. meta: the serializer's (capture/serialize.js).
//   meta.shotBars 'hidden': the picture hid them. meta.scrollbar: the room a scrollbar took on the live page (0:
//   overlay ones, drawn over the page and gone at rest). Neither (captures before Dec 2026): none, macOS's look, as
//   cleaning hid them on every Mac capture.
export function barsOf(meta = {}) {
  if (meta.shotBars === 'hidden') return 0;
  const w = Math.round(+meta.scrollbar);
  return Number.isFinite(w) && w > 0 ? w : 0;
}

// Not on a platform variant's look (applyPlatform: Windows draws its own bars on a Mac capture, macOS none).
const NONE = ':is(html[data-sd-bars="0"]:not([data-sd-platform="windows"]),html[data-sd-bars="0"]:not([data-sd-platform="windows"]) *)';
export function barsCss(gutter, mode = 'light') {
  if (!gutter) return `${NONE}{scrollbar-width:none!important}${NONE}::-webkit-scrollbar{display:none!important}`;
  const thumb = mode === 'dark' ? '#6b6b6b' : '#8b8b8b', track = mode === 'dark' ? '#2b2b2b' : '#f0f0f0';
  // Low specificity and first in <head>: a page's own scrollbar styles win.
  const html = 'html[data-sd-bars-draw]:not([data-sd-platform="macos"])', on = `:where(${html},${html} *)`;
  return `${on}::-webkit-scrollbar{width:${gutter}px;height:${gutter}px;background:${track}}` +
    `${on}::-webkit-scrollbar-thumb{background:${thumb};border:4px solid ${track};border-radius:8px;min-height:30px}`;
}

// A built page with its scrollbars: the attribute on <html> and the style first in <head>.
export function withBars(html, gutter, mode) {
  if (/<html\b[^>]*\sdata-sd-bars=/i.test(html)) return html;
  const style = `<style data-sd-bars="">${barsCss(gutter, mode)}</style>`;
  let out = html.replace(/<html\b/i, `<html data-sd-bars="${gutter}"`);
  if (out === html) return html;
  out = /<head\b[^>]*>/i.test(out) ? out.replace(/<head\b[^>]*>/i, m => m + style) : out.replace(/(<html\b[^>]*>)/i, `$1<head>${style}</head>`);
  return out;
}
