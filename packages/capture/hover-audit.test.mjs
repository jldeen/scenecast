import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The flow runs inside the recorder (build.mjs inlines it), so its helper is read from its own line.
const src = readFileSync(new URL('./flows/hover-audit.js', import.meta.url), 'utf8').match(/^async function untilUndone\(.*$/m)[0];
const untilUndone = new Function(src + '\nreturn untilUndone;')();

test('a tooltip that hides a moment after the pointer leaves counts as the hover\'s; a change that stays does not', async () => {
  let t = 0; const wait = async ms => { t += ms; };
  // The page is quiet when the pointer leaves; the tooltip goes 300 ms later.
  assert.equal(await untilUndone(async () => t >= 300 ? 'rest' : 'tooltip', 'tooltip', 2500, wait), true);
  t = 0;
  assert.equal(await untilUndone(async () => 'banner', 'banner', 2500, wait), false);
  assert.ok(t >= 2500 && t < 2600);
});
