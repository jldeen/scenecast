import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The driver runs in the browser's agent; its checkpoint hash is read from its own lines.
const src = readFileSync(new URL('./driver.js', import.meta.url), 'utf8');
const ckHash = new Function(src.match(/^const ckHash = docs => \{[\s\S]*?\n\};$/m)[0] + '\nreturn ckHash;')();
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
