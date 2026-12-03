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

test("a Fluent tooltip Floating UI placed goes with its portal; one rendered in place and hidden stays", () => {
  const inPlace = '<div role="tooltip" class="fui-Tooltip__content" id="t1">AI-generated content may be incorrect</div>';
  const placed = '<div class="fui-FluentProvider" data-portal-node="true"><div role="tooltip" id="t2" class="fui-Tooltip__content" style="position: absolute; transform: translate3d(310px, 381px, 0px);" data-popper-placement="top-end"><span>contracts</span></div><span hidden=""></span></div>';
  const r = stripHoverLeftovers(`<body><p>${inPlace}</p>${placed}</body>`);
  assert.equal(r.tooltips, 1);
  assert.equal(r.html, `<body><p>${inPlace}</p></body>`);
  assert.equal(stripHoverLeftovers(placed, { keepTooltips: true }).html, placed);
});
