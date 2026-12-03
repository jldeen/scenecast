import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { canvasInjector } from './extension-canvas.mjs';
import { elementEnd } from './compose.mjs';

test('a native host whose marker is the first attribute is replaced once, and its siblings stay', () => {
  const dir = mkdtempSync(join(import.meta.dirname, '.t-'));
  try {
    writeFileSync(join(dir, 'p.html'), '<p>canvas</p>');
    const inject = canvasInjector({ Other: join(dir, 'p.html'), Playground: join(dir, 'p.html') }, { elementEnd });
    const out = inject.html('<div role="tabpanel" aria-label="Other"></div><div role="tabpanel" aria-label="Playground"><div data-extension-canvas-native-host=""></div><div id="keep">sibling</div></div>');
    assert.equal(out.match(/<iframe /g).length, 1);
    assert.match(out, /<div role="tabpanel" aria-label="Playground"><iframe /);
    assert.match(out, /id="keep"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
