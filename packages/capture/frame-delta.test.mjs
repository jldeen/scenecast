import test from 'node:test';
import assert from 'node:assert/strict';
import { deltaFrame, expandFrames } from './frame-delta.mjs';

const frame = (n, html, urls = ['https://x.test/a.png'], inline = {}) => ({ stream: 's001', n, t: n * 250, html, urls, inline, meta: { url: 'https://x.test/' }, delta: true });

test('a streamed answer\'s frames are written as what changed, and come back whole', () => {
  const words = 'The supplier delay on PO-450101 comes from a late customs release at the port of entry'.split(' ');
  const frames = words.map((w, i) => frame(i, `<body><main><h1>Answer</h1><p>${words.slice(0, i + 1).join(' ')}</p></main><footer>Send</footer></body>`));
  frames[7].urls = ['https://x.test/a.png', 'https://x.test/b.png'];
  frames[9].inline = { canvas0: 'data:image/png;base64,AA' };
  let prev = null;
  const written = frames.map(f => { const w = deltaFrame(prev, f); prev = (({ delta, ...x }) => x)(f); return JSON.parse(JSON.stringify(w)); });
  assert.equal(written[0].html, frames[0].html);
  assert.ok(written.slice(1).every(w => w.keep && !('html' in w)));
  assert.ok(written[3].sameUrls && !('urls' in written[3]) && !written[7].sameUrls);
  const { frames: back, missing } = expandFrames(written);
  assert.deepEqual(missing, []);
  assert.deepEqual(back.map(f => [f.n, f.html, f.urls, f.inline]), frames.map(f => [f.n, f.html, f.urls, f.inline]));
  assert.ok(back.every(f => !('delta' in f) && !('keep' in f)));
});

test('a frame is written whole unless it repeats most of the frame right before it', () => {
  const a = frame(4, '<body><p>' + 'x'.repeat(100) + '</p></body>');
  assert.ok(deltaFrame({ ...a, n: 3 }, { ...a, html: a.html.replace('</p>', 'y</p>') }).keep);
  // Not the frame right before (a raw folder outlives a take; the next take's s001 starts at frame 0 again).
  assert.equal(deltaFrame({ ...a, n: 9 }, a).html, a.html);
  assert.equal(deltaFrame({ ...a, n: 3 }, { ...a, html: '<body><div>' + 'z'.repeat(100) + '</div></body>' }).keep, undefined);
  // A frame whose base isn't there is left out, never made up.
  const { frames, missing } = expandFrames([{ stream: 's001', n: 2, base: 1, keep: [3, 3], mid: 'x' }]);
  assert.deepEqual([frames, missing], [[], [2]]);
});
