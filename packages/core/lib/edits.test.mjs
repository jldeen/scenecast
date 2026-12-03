import test from 'node:test';
import assert from 'node:assert/strict';
import { compileEdits, applyEdits } from './edits.mjs';

test('dropRow takes the older real item\'s rows out before a rename gives another its name', () => {
  const html = '<h1>contract-policy-expert</h1><table><tr><td>Name</td></tr>'
    + '<tr><td><a href="/agents/contract-policy-expert/x">contract-policy-expert</a></td><td>v3</td></tr>'
    + '<tr><td>contract-policy-analyst</td></tr><tr><td>contract-policy-expert-rft-train.jsonl</td></tr></table>'
    + '<div role="listbox"><div class="o" role="option"><span><div>contract-policy-expert</div></span></div><div role="option">helper</div></div>'
    + '<ul><li>stock-control-probe <ul><li>nested</li></ul></li><li>keep</li></ul>';
  const edits = compileEdits([{ dropRow: 'contract-policy-expert' }, { dropRow: 'stock-control-probe' }, { replace: ['contract-policy-analyst', 'contract-policy-expert'] }]);
  const out = applyEdits(html, edits);
  assert.equal(out, '<h1>contract-policy-expert</h1><table><tr><td>Name</td></tr>'
    + '<tr><td>contract-policy-expert</td></tr><tr><td>contract-policy-expert-rft-train.jsonl</td></tr></table>'
    + '<div role="listbox"><div role="option">helper</div></div>'
    + '<ul><li>keep</li></ul>');
  assert.equal(edits[0].n, 2);
  assert.equal(applyEdits('contract-policy-expert', edits), 'contract-policy-expert');
});
