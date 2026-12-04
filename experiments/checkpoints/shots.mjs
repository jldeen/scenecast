// Architecture B (experiment): pictures of replica screens at a given size (her Chrome by default), for review.
//   node experiments/checkpoints/shots.mjs <replica dir> <port> <out dir> <WxHxDPR> <state id> [<state id> …]
import { openCaptureBrowser } from '@stuntdouble/capture/browser.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { serve } from './serve.mjs';
const [dir, port, out, size, ...ids] = process.argv.slice(2);
const [width, height, dpr] = size.split('x').map(Number);
mkdirSync(out, { recursive: true });
const server = await serve(resolve(dir), +port);
const cb = await openCaptureBrowser({ viewport: { width, height, dpr }, light: true });
const page = await cb.open('about:blank');
await page.goto(`http://127.0.0.1:${port}/`); await page.waitForFunction(() => window.__sdState);
for (const id of ids) { await page.evaluate(id => window.__sd.go(id), id); await page.waitForTimeout(700); writeFileSync(join(out, `${id}-${size}.png`), await page.screenshot()); }
await cb.close(); server.close(); process.exit(0);
