import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { textOverlaps } from './overlap.mjs';

const app = cover => `<!doctype html><body style="margin:0;font:16px sans-serif">
  <p style="position:absolute;top:100px;left:10px;margin:0">These are reference results under the composer</p>
  ${cover ? '<div style="position:absolute;top:90px;left:0;width:600px;height:40px;background:#fff;pointer-events:none;z-index:10"></div>' : ''}
  <div style="position:absolute;top:100px;left:10px;z-index:20">GPT-6.1 Sol Medium</div></body>`;

test('text hidden by a cover that takes no clicks is not an overlap; with no cover it is', async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  try {
    const p = await b.newPage({ viewport: { width: 800, height: 400 } });
    const found = async cover => {
      await p.setContent(`<iframe data-app="a" style="width:700px;height:300px;border:0"></iframe>`);
      await p.evaluate(html => new Promise(r => { const f = document.querySelector('iframe'); f.onload = r; f.srcdoc = html; }), app(cover));
      return p.evaluate(textOverlaps, 'a');
    };
    assert.deepEqual(await found(true), []);
    assert.equal((await found(false)).length, 1);
  } finally { await b.close(); }
});
