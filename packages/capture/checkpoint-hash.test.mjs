import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The driver runs in the browser's agent; its checkpoint hash is read from its own lines.
const src = readFileSync(new URL('./driver.js', import.meta.url), 'utf8');
// From its first line (CK_SIGNED) to the end of ckHash.
const block = src.slice(src.indexOf('const CK_SIGNED'), src.indexOf('\n};\n', src.indexOf('const ckHash = docs =>')) + 3);
const ckHash = new Function(block + '\nreturn ckHash;')();
const doc = (html, key = 'main') => ({ key, html });

test('two captures of the same screen are the same checkpoint, whatever ids and marks the recording gave them', () => {
  const a = ckHash([doc('<html><body><button data-sdn="12" data-sd-anchor="3 0 38 0 200 38">Run</button></body></html>')]);
  const b = ckHash([doc('<html><body><button data-sdn="40">Run</button></body></html>')]);
  assert.equal(a, b);
});

test('a screen that differs in anything else is another checkpoint', () => {
  const base = ckHash([doc('<p data-sdn="1">Loading…</p>')]);
  assert.notEqual(base, ckHash([doc('<p data-sdn="1">Loaded</p>')]));
  assert.notEqual(base, ckHash([doc('<p data-sdn="1" class="x">Loading…</p>')]));
  // A frame's document counts too.
  assert.notEqual(ckHash([doc('<p>a</p>'), doc('<i>b</i>', 'f0')]), ckHash([doc('<p>a</p>'), doc('<i>c</i>', 'f0')]));
});

test('an image swapped for another, or a canvas drawn again, is another checkpoint; a signed address isn\'t', () => {
  const img = (u, inline = {}) => ({ key: 'main', html: '<img src="d1res://0">', urls: [u], inline });
  const a = ckHash([img('https://x.test/a.png?sig=1')]);
  assert.equal(a, ckHash([img('https://x.test/a.png?sig=2')]));
  assert.notEqual(a, ckHash([img('https://x.test/b.png?sig=1')]));
  assert.notEqual(ckHash([img('https://x.test/avatar?id=alice')]), ckHash([img('https://x.test/avatar?id=bob')]));
  assert.equal(ckHash([img('blob:https://x.test/1111', { 'blob:https://x.test/1111': 'data:image/png;base64,AA' })]), ckHash([img('blob:https://x.test/2222', { 'blob:https://x.test/2222': 'data:image/png;base64,AA' })]));
  const cv = px => ({ key: 'main', html: '<canvas data-d1-canvas="canvas0"></canvas>', urls: [], inline: { canvas0: px } });
  assert.notEqual(ckHash([cv('data:image/png;base64,AA')]), ckHash([cv('data:image/png;base64,BB')]));
});

const ckSeq = new Function(src.match(/^const ckSeq = docs => [\s\S]*?\n\}\)\);$/m)[0] + '\nreturn ckSeq;')();
test('a checkpoint\'s ids, in the order written, per document, as runs', () => {
  const html = '<html data-sdn="40"><p data-sdn="1"><b data-sdn="2"></b><i data-sdn="3"></i></p><a data-sdn="9" data-sd-anchor="2 0 0 0 1 1"></a></html>';
  assert.deepEqual(ckSeq([{ key: 'main', html }, { key: 'f0', html: '<p>no ids</p>' }]), { main: [40, 1, 1, 3, 9, 1], f0: [] });
});
