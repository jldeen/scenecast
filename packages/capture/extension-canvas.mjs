// Extension canvases in a Copilot-app replica. The app draws extension canvases (a plugin's own web page, such as
// the Foundry Agent Playground) in a native desktop webview, so a recording of the app's browser window has only a
// placeholder in the canvas pane: "Extension canvases require the desktop app". extension-canvas-host.mjs serves the
// canvas as a page of its own, a separate recording captures it (as an app of its own demo), and this puts that
// capture into the pane: the native host becomes an iframe of the captured page, and the placeholder goes.
//   canvases: { '<the canvas tab's title>': '<captured page: a built snap's .html>' }
// A build hook calls it on every page (see the 7382 demo's shared/copilot-app-hook.mjs). The captured page's assets
// must be in the replica's data/assets too (copyCanvasAssets, after the build).
import { readFileSync, readdirSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const PLACEHOLDER = 'Extension canvases require the desktop app.';
const HOST = 'data-extension-canvas-native-host=""';
const attr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export function canvasInjector(canvases, { elementEnd }) {
  const pages = Object.fromEntries(Object.entries(canvases).map(([title, file]) => [title, readFileSync(file, 'utf8')]));
  let n = 0, missing = new Set();
  function html(s) {
    for (let at = s.indexOf(HOST); at >= 0; at = s.indexOf(HOST, at + 1)) {
      const st = s.lastIndexOf('<div', at);
      const panel = s.lastIndexOf('role="tabpanel"', st);
      const title = panel >= 0 ? (s.slice(panel, s.indexOf('>', panel)).match(/aria-label="([^"]*)"/) || [])[1] : undefined;
      const page = title && pages[title];
      if (!page) { if (title) missing.add(title); continue; }
      const end = elementEnd(s, st);
      const frame = `<iframe ${HOST} data-extension-canvas="${attr(title)}" title="${attr(title)}" srcdoc="${attr(page)}" style="display:block;width:100%;height:100%;border:0;background:transparent"></iframe>`;
      s = s.slice(0, st) + frame + s.slice(end);
      // The placeholder over it: the next sibling holding the "requires the desktop app" line.
      const ph = s.indexOf(PLACEHOLDER, st + frame.length);
      if (ph >= 0 && ph - (st + frame.length) < 600) { const pst = s.lastIndexOf('<div', s.lastIndexOf('<p', ph)); if (pst >= st + frame.length) s = s.slice(0, pst) + s.slice(elementEnd(s, pst)); }
      // The iframe carries the marker too: the next search starts after it, not inside it.
      at = st + frame.length - 1;
      n++;
    }
    return s;
  }
  return { html, report: () => `${n} extension canvas pane(s) filled${missing.size ? `; no capture for: ${[...missing].join(', ')}` : ''}`, leftovers: t => (t.includes(PLACEHOLDER) ? [PLACEHOLDER] : []) };
}

// Copies a captured canvas's assets into the replica's data/assets (its page names them /assets/<file>).
export function copyCanvasAssets(fromData, toData) {
  const src = join(fromData, 'assets'), dst = join(toData, 'assets');
  if (!existsSync(src)) return 0;
  mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const f of readdirSync(src)) if (!existsSync(join(dst, f))) { copyFileSync(join(src, f), join(dst, f)); n++; }
  return n;
}
