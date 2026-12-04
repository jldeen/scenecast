// Architecture B (experiment): writes checkpoints straight into a replica folder as they're taken.
//   cp/<id>.html     one complete document per checkpoint (child frames: cp/<id>.<key>.html), no scripts
//   c/<sha>.css      each stylesheet the page had, once, shared by every checkpoint that had it
//   a/<sha>.<ext>    images, fonts and other files, once
// Resource bodies come from what the browser itself downloaded (CDP Network, record.mjs); a resource it didn't (or
// whose body it no longer has) is fetched once with a GET. Nothing but stylesheets, images, fonts and media is kept:
// no API response is written.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const EXT = { 'text/css': 'css', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf',
  'font/otf': 'otf', 'application/font-woff2': 'woff2', 'application/font-woff': 'woff', 'application/x-font-ttf': 'ttf', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3' };
const extOf = (mime, url) => {
  const m = String(mime || '').split(';')[0].trim().toLowerCase();
  if (EXT[m]) return EXT[m];
  const p = (() => { try { return new URL(url).pathname; } catch (e) { return ''; } })();
  const x = /\.([a-z0-9]{2,5})$/i.exec(p);
  return x ? x[1].toLowerCase() : 'bin';
};
const sha = b => createHash('sha256').update(b).digest('hex').slice(0, 24);
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; frame-src 'self'; script-src 'none'">`;

export function bundle(dir, { fetchMissing, log = () => {} } = {}) {
  for (const d of ['cp', 'c', 'a']) mkdirSync(join(dir, d), { recursive: true });
  const net = new Map();     // url → { body: Buffer, mime } the browser downloaded
  const assets = new Map();  // url → 'a/<sha>.<ext>' | null (missing)
  const sheets = new Map();  // sha → bytes, for stats
  const stats = { checkpoints: 0, htmlBytes: 0, cssBlocks: 0, cssBlockBytes: 0, cssFiles: 0, cssFileBytes: 0, assetFiles: 0, assetBytes: 0,
    fromBrowser: 0, fetched: 0, missing: [], writeMs: 0 };

  const putFile = (rel, buf) => { const p = join(dir, rel); if (!existsSync(p)) { writeFileSync(p, buf); return true; } return false; };
  const putAsset = (buf, mime, url) => {
    const rel = `a/${sha(buf)}.${extOf(mime, url)}`;
    if (putFile(rel, buf)) { stats.assetFiles++; stats.assetBytes += buf.length; }
    return rel;
  };
  // A url's local file: the browser's copy, else one GET, else nothing (counted).
  const resolve = async (url, inline) => {
    if (assets.has(url)) return assets.get(url);
    let rel = null;
    if (/^blob:/i.test(url)) {
      const d = inline && inline[url];
      const m = d && /^data:([^;,]*)(;base64)?,(.*)$/s.exec(d);
      if (m) rel = putAsset(m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3])), m[1], url);
    } else if (net.has(url)) {
      const n = net.get(url); rel = putAsset(n.body, n.mime, url); stats.fromBrowser++;
    } else if (fetchMissing && /^https?:/i.test(url)) {
      const r = await fetchMissing(url).catch(() => null);
      if (r && r.body) { net.set(url, r); rel = putAsset(r.body, r.mime, url); stats.fetched++; }
    }
    if (!rel) stats.missing.push(url.slice(0, 160));
    assets.set(url, rel);
    return rel;
  };
  // A stylesheet the page couldn't read (cross-origin): its text from the browser, with its url()s made absolute.
  const absCss = (text, base) => text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) => {
    if (/^(data:|#)/i.test(u)) return m;
    try { return `url("${new URL(u, base).href}")`; } catch (e) { return m; }
  });
  // Every d1res://N (and every absolute url() of a fetched sheet) to its local file, relative to cp/ or c/ (both one
  // level down, so ../a/ from either).
  const local = async (text, urls, inline) => {
    const toks = [...new Set([...text.matchAll(/d1res:\/\/(\d+)/g)].map(m => +m[1]))];
    const map = new Map();
    for (const n of toks) { const rel = await resolve(urls[n], inline); map.set(n, rel ? '../' + rel : 'data:,'); }
    return text.replace(/d1res:\/\/(\d+)/g, (m, n) => map.get(+n));
  };
  const localAbs = async text => {
    const found = [...new Set([...text.matchAll(/url\("(https?:[^"]+)"\)/g)].map(m => m[1]))];
    const map = new Map();
    for (const u of found) { const rel = await resolve(u); map.set(u, rel ? '../' + rel : 'data:,'); }
    return text.replace(/url\("(https?:[^"]+)"\)/g, (m, u) => `url("${map.get(u)}")`);
  };
  const putCss = text => {
    const buf = Buffer.from(text);
    const h = sha(buf);
    if (putFile(`c/${h}.css`, buf)) { stats.cssFiles++; stats.cssFileBytes += buf.length; }
    sheets.set(h, buf.length);
    return `../c/${h}.css`;
  };

  // One document: its <style> bodies become shared files (not inside <svg>, where a <link> doesn't apply).
  const writeDoc = async (doc, file, frameFile, frames) => {
    let html = doc.html;
    let out = '', i = 0, svg = 0;
    const re = /<style([^>]*)>([\s\S]*?)<\/style>|<svg[\s>]|<\/svg>/g;
    let m;
    while ((m = re.exec(html))) {
      if (m[0].startsWith('<svg')) { svg++; continue; }
      if (m[0] === '</svg>') { svg = Math.max(0, svg - 1); continue; }
      let [all, attrs, body] = m;
      const fetchTok = /data-d1-fetch="d1res:\/\/(\d+)"/.exec(attrs);
      if (fetchTok) {
        const url = doc.urls[+fetchTok[1]], n = net.get(url) || (fetchMissing ? await fetchMissing(url).catch(() => null) : null);
        body = n && n.body ? await localAbs(absCss(n.body.toString('utf8'), url)) : '';
        if (!body) stats.missing.push(url.slice(0, 160));
        attrs = attrs.replace(fetchTok[0], '');
      } else body = await local(body, doc.urls, doc.inline);
      stats.cssBlocks++; stats.cssBlockBytes += body.length;
      if (svg || body.length < 512) { out += html.slice(i, m.index) + `<style${attrs}>${body}</style>`; i = m.index + all.length; continue; }
      const media = /\smedia="([^"]*)"/.exec(attrs);
      out += html.slice(i, m.index) + `<link rel="stylesheet" href="${putCss(body)}"${media ? ` media="${media[1]}"` : ''} data-sd-style="">`;
      i = m.index + all.length;
    }
    html = out + html.slice(i);
    html = await local(html, doc.urls, doc.inline);
    html = html.replace(/src="d1frame:\/\/([\w-]+)"/g, (m, k) => `src="${frames.has(k) ? frameFile(k) : 'about:blank'}"`);
    // Canvases as pictures: the player draws each one back.
    html = html.replace(/data-d1-canvas="([^"]+)"/g, (m, k) => {
      const d = doc.inline && doc.inline[k];
      const x = d && /^data:([^;,]*);base64,(.*)$/s.exec(d);
      return x ? `data-d1-canvas="../${putAsset(Buffer.from(x[2], 'base64'), x[1], 'x.png')}"` : '';
    });
    html = html.replace(/<head>/i, `<head>${CSP}`);
    writeFileSync(join(dir, file), html);
    stats.htmlBytes += html.length;
  };

  return {
    stats, net,
    // The browser's own copy of a response (record.mjs feeds it from the Network domain).
    keep(url, body, mime) { if (!net.has(url)) net.set(url, { body, mime }); },
    has: url => net.has(url),
    async checkpoint(id, docs) {
      const t0 = Date.now();
      const main = docs.find(d => d.key === 'main');
      const frameFile = k => `${id}.${k}.html`;
      // An <iframe> points at its frame's file only when that frame was written with this checkpoint.
      const frames = new Set(docs.filter(d => d.key !== 'main').map(d => d.key));
      for (const d of docs) await writeDoc(d, d.key === 'main' ? `cp/${id}.html` : `cp/${frameFile(d.key)}`, frameFile, frames);
      stats.checkpoints++;
      stats.writeMs += Date.now() - t0;
      return { file: `cp/${id}.html`, url: main.meta.url, title: main.meta.title, viewport: main.meta.viewport, scroll: main.meta.scroll, fonts: main.meta.fonts };
    },
    assets: () => assets.entries(),
    sheetStats: () => ({ unique: sheets.size, bytes: [...sheets.values()].reduce((a, b) => a + b, 0) }),
  };
}
