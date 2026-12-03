import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripHoverLeftovers } from './leftovers.mjs';

const tip = '<div id="_r_1_" data-base-ui-portal=""><div data-open="" data-side="top" data-align="center" role="presentation" class="pointer-events-none z-context-menu" style="transform: translate(1058px, 619px);"><div data-open="" data-side="top" class="pointer-events-auto bg-emphasis">Model &amp; reasoning</div></div></div>';
const menu = '<div data-base-ui-portal=""><div data-open="" data-side="bottom" class="z-overlay outline-none"><div role="menu"><div role="menuitem" data-highlighted="">Tool permissions</div></div></div></div>';

test('a tooltip left open in a capture goes, with its control\'s open mark; a menu stays, its row not hovered', () => {
  const html = `<body><button data-popup-open="" aria-label="Model">GPT</button><button aria-expanded="true" data-popup-open="">Mode</button>${tip}${menu}</body>`;
  const r = stripHoverLeftovers(html);
  assert.equal(r.tooltips, 1);
  assert.equal(r.html, '<body><button aria-label="Model">GPT</button><button aria-expanded="true" data-popup-open="">Mode</button>' + menu.replace(' data-highlighted=""', '') + '</body>');
  assert.equal(r.highlighted, true);
  assert.deepEqual(stripHoverLeftovers('<p>none</p>'), { html: '<p>none</p>', tooltips: 0, highlighted: false });
});
