// Architecture B (experiment): one replica screen next to the live app's picture of it, and where they differ (red).
//   node experiments/checkpoints/diffshot.mjs <replica dir> <port> <out dir> <state id> [<state id> …]
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from './serve.mjs';
const [dir, port, out, ...ids] = process.argv.slice(2);
const DIR = resolve(dir); mkdirSync(out, { recursive: true });
const flow = JSON.parse(readFileSync(join(DIR, 'flow.json'), 'utf8'));
const server = await serve(DIR, +port);
// The same kind of window the live pictures came from (the installed Chrome, a real window off the screen), unless --headless.
const headless = process.env.HEADLESS === '1';
let browser, page;
if (headless) {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await (await browser.newContext({ viewport: { width: flow.viewport.width, height: flow.viewport.height }, deviceScaleFactor: flow.viewport.dpr, colorScheme: 'light' })).newPage();
} else {
  const { openCaptureBrowser } = await import('@stuntdouble/capture/browser.mjs');
  const cb = await openCaptureBrowser({ viewport: { width: flow.viewport.width, height: flow.viewport.height, dpr: flow.viewport.dpr }, light: true });
  browser = { close: () => cb.close() };
  page = await cb.open('about:blank');
}
await page.goto(`http://127.0.0.1:${port}/`);
await page.waitForFunction(() => window.__sdState);
for (const id of ids) {
  await page.evaluate(id => window.__sd.go(id), id);
  await page.waitForTimeout(300);
  const shot = await page.screenshot();
  const ref = readFileSync(join(DIR, 'ref', id + '.png'));
  const mask = await page.evaluate(async ([a, b]) => {
    const load = s => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = 'data:image/png;base64,' + s; });
    const [x, y] = await Promise.all([load(a), load(b)]);
    const W = Math.min(x.width, y.width), H = Math.min(x.height, y.height);
    const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
    g.drawImage(x, 0, 0); const p = g.getImageData(0, 0, W, H);
    g.drawImage(y, 0, 0); const q = g.getImageData(0, 0, W, H);
    const o = g.createImageData(W, H);
    for (let i = 0; i < p.data.length; i += 4) {
      const d = Math.abs(p.data[i] - q.data[i]) > 40 || Math.abs(p.data[i + 1] - q.data[i + 1]) > 40 || Math.abs(p.data[i + 2] - q.data[i + 2]) > 40;
      const l = (q.data[i] + q.data[i + 1] + q.data[i + 2]) / 3;
      o.data[i] = d ? 255 : 255 - (255 - l) * 0.25; o.data[i + 1] = d ? 0 : 255 - (255 - l) * 0.25; o.data[i + 2] = d ? 0 : 255 - (255 - l) * 0.25; o.data[i + 3] = 255;
    }
    g.putImageData(o, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/png' });
    return await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
  }, [shot.toString('base64'), ref.toString('base64')]).catch(e => null);
  writeFileSync(join(out, `${id}-replica.png`), shot);
  if (mask) writeFileSync(join(out, `${id}-diff.png`), Buffer.from(mask, 'base64'));
}
await browser.close(); server.close();
