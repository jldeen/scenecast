import test from 'node:test';
import assert from 'node:assert/strict';
import { cssFor } from './compose.mjs';

test('a selector\'s escaped quotes don\'t hide the rules after it', () => {
  // Tailwind writes content-[""] as .content-\[\"\"\]: outside a string, so not a quote.
  const source = '<style>@layer utilities {.before\\:content-\\[\\"\\"\\]::before { content: ""; }\n.x-gap-4 { gap: 1rem; }}</style>';
  assert.equal(cssFor('<div class="x-gap-4"></div>', source, ''), '@layer utilities {.x-gap-4 { gap: 1rem; }}');
});
