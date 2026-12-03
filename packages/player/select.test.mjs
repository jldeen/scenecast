import test from 'node:test';
import assert from 'node:assert/strict';
import { relaxSel, layoutOnlyOp, cssNotOnPage } from './app/select.js';

test('a text or search input is found whichever type it has now', () => {
  const any = ':is([type=text],[type=search],:not([type]))';
  assert.equal(relaxSel('input[role="combobox"][type="search"]'), `input[role="combobox"]${any}`);
  assert.equal(relaxSel('input[type=text][placeholder="Find"]'), `input${any}[placeholder="Find"]`);
  assert.equal(relaxSel('button[type="button"]'), 'button[type="button"]');
  assert.equal(relaxSel('input[type="checkbox"]'), 'input[type="checkbox"]');
  assert.equal(relaxSel(undefined), undefined);
});

test('a column re-measured after a click is layout, not what the click does', () => {
  assert.equal(layoutOnlyOp({ kind: 'attr', set: { style: 'width: 360px; min-width: 360px; max-width: 360px;' } }), true);
  assert.equal(layoutOnlyOp({ kind: 'attr', set: { 'aria-valuetext': '360 pixels' } }), true);
  assert.equal(layoutOnlyOp({ kind: 'attr', set: { class: 'collapsed' } }), false);
  assert.equal(layoutOnlyOp({ kind: 'attr', set: { style: 'display: none;' } }), false);
  assert.equal(layoutOnlyOp({ kind: 'add', html: '<div></div>' }), false);
});

test('a click\'s styles leave out the rules the page has, so they keep their place', () => {
  class Sheet { replaceSync(t) { this.cssRules = t.split('\n').filter(Boolean).map(cssText => ({ cssText })); } }
  const page = { cssRules: [{ cssText: '.r1f29ykk { min-width: 96px; }' }, { cssText: '.fwbmr0d { min-width: 32px; }' }], ownerNode: { hasAttribute: () => false } };
  const doc = { styleSheets: [page], defaultView: { CSSStyleSheet: Sheet } };
  assert.equal(cssNotOnPage(doc, '.r1f29ykk { min-width: 96px; }\n.fui-Divider { height: 1px; }'), '.fui-Divider { height: 1px; }');
});
