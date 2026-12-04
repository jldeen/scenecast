// Architecture B (experiment): serves a checkpoint replica folder on 127.0.0.1, files only, nothing from the network.
//   node experiments/checkpoints/serve.mjs <replica dir> <port>
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4' };

export function serve(dir, port) {
  const root = resolve(dir);
  const s = createServer(async (q, r) => {
    let p;
    try { p = decodeURIComponent(new URL(q.url, 'http://x').pathname); } catch (e) { r.writeHead(400); return r.end(); }
    const f = resolve(root, '.' + sep + (p.replace(/^[/\\]+/, '') || 'index.html'));
    if (f !== root && !f.startsWith(root + sep)) { r.writeHead(403); return r.end(); }
    try {
      const b = await readFile(f);
      r.writeHead(200, { 'content-type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'max-age=3600' });
      r.end(b);
    } catch (e) { r.writeHead(404); r.end(); }
  });
  return new Promise(res => s.listen(port, '127.0.0.1', () => res(s)));
}

if (process.argv[1] && process.argv[1].endsWith('serve.mjs')) {
  const [dir, port] = process.argv.slice(2);
  await serve(dir, +port);
  console.log(`replica: http://127.0.0.1:${port}/`);
}
