import test from 'node:test';
import assert from 'node:assert/strict';
import { compileEdits, applyEdits, editWords, renamesIn } from './edits.mjs';

test('a long control\'s recorded start is renamed too', () => {
  const out = editWords({ anchor: { textStarts: 'Contract Policy Analyst runs the', labelStarts: 'Open Contract Policy Analyst' } }, compileEdits([{ replace: ['Contract Policy Analyst', 'Contract Policy Expert'] }]));
  assert.deepEqual(out, { anchor: { textStarts: 'Contract Policy Expert runs the', labelStarts: 'Open Contract Policy Expert' } });
});
test('a removal\'s recorded text is renamed with the page', () => {
  const out = editWords({ ops: [{ kind: 'remove', restTag: 'div', restText: 'Prepare the runtime for macOScd x', path: [0] }] }, compileEdits([{ replace: ['Prepare the runtime for macOS', 'Start it locally'] }]));
  assert.equal(out.ops[0].restText, 'Start it locallycd x');
});
test('a rename is masked only on the captures it applies to', () => {
  const edits = [{ replace: ['Old', 'New'], in: ['s2'] }, { replace: ['Bot', 'Agent'] }, { replace: ['A', 'B'], in: ['stream:answer'] }, { remove: 'x' }];
  assert.deepEqual(renamesIn(edits, 's1').map(r => r.from), ['Bot', 'A']);
  assert.deepEqual(renamesIn(edits, 's2').map(r => r.from), ['Old', 'Bot', 'A']);
});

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

test('a side state\'s selector and label follow a rename; its ids and files stay', () => {
  const edits = compileEdits([{ replace: ['Contract Policy Analyst', 'Contract Policy Expert'] }]);
  const d = { id: 'click-contract-policy-analyst-0', shot: 'Contract Policy Analyst.png', name: 'Contract Policy Analyst', ctl: { sel: 'a[aria-label="Contract Policy Analyst"]' }, ctlAttrs: { 'aria-label': 'Contract Policy Analyst', title: 'Contract Policy Analyst' } };
  assert.deepEqual(editWords(d, edits), { id: 'click-contract-policy-analyst-0', shot: 'Contract Policy Analyst.png', name: 'Contract Policy Expert', ctl: { sel: 'a[aria-label="Contract Policy Expert"]' }, ctlAttrs: { 'aria-label': 'Contract Policy Expert', title: 'Contract Policy Expert' } });
});
