import test from 'node:test';
import assert from 'node:assert/strict';
import { presenterSwap, presenterForms, ambiguousForms, initialsOf, initialsAvatar, swapTargets } from './app/presenter-swap.js';

const recorded = { name: 'Jessica Deen', email: 'jessica.deen@contoso.com', photos: ['ab12.jpg'] };
const swap = now => presenterSwap({ recorded, now });

test('every form of the name, the email and the initials', () => {
  const s = swap({ name: 'Anne Krupke' });
  const html = '<button aria-label="Account manager for Jessica Deen"><span>JD</span></button><p>Hi Jessica, Deen, Jessica sent it to jessica.deen@contoso.com. Mr. Deen agreed.</p>';
  const out = s(html);
  assert.equal(out, '<button aria-label="Account manager for Anne Krupke"><span>AK</span></button><p>Hi Anne, Krupke, Anne sent it to anne.krupke@contoso.com. Mr. Krupke agreed.</p>');
});
test('only whole words, and initials only as a whole value', () => {
  const out = swap({ name: 'Anne Krupke' })('<p>Jessicas JDK at JD Power</p><i title="JD"></i>');
  assert.equal(out, '<p>Jessicas JDK at JD Power</p><i title="AK"></i>');
});
test("a new name that holds the old one isn't swapped twice", () => {
  assert.equal(presenterSwap({ recorded: { name: 'Pat Deen' }, now: { name: 'Pat Deen-Smith' } })('<b>Pat Deen</b> and Deen'), '<b>Pat Deen-Smith</b> and Deen-Smith');
});
test('JSON text stays valid', () => {
  const out = swap({ name: 'Anne "AJ" Krupke' })(JSON.stringify({ html: '<p>Hi Jessica Deen</p>' }), { json: true });
  assert.equal(JSON.parse(out).html, '<p>Hi Anne &#34;AJ&#34; Krupke</p>');
});
test('a name or photo from a link stays text: quotes, markup and $ sequences are literal', () => {
  const name = `Ann" onmouseover="x" <script>alert(1)</script> $& O'Neil`;
  const out = swap({ name, photo: 'javascript:alert(1)' })('<p title="Jessica Deen">Jessica Deen</p><img src="/assets/ab12.jpg">');
  assert.ok(!/<script|" onmouseover|javascript:/.test(out) && !out.includes('Jessica'), out);
  assert.ok(out.includes('$&#38;') && out.includes('O&#39;Neil') && out.includes(`src="${initialsAvatar(name)}"`), out);
  const frame = swap({ name, photo: 'data:image/png;base64,AAAA$&' })(JSON.stringify({ html: '<p>Jessica Deen</p><img src="/assets/ab12.jpg">' }), { json: true });
  const html = JSON.parse(frame).html;
  assert.ok(!html.includes('<script') && html.includes('src="data:image/png;base64,AAAA$&"'), html);
  assert.equal(swap({ name: 'Anne', photo: 'assets/x".jpg' })('<img src="/assets/ab12.jpg">'), `<img src="${initialsAvatar('Anne')}">`);
});
test('the photo becomes the new one, or a circle with the initials', () => {
  assert.equal(swap({ name: 'Anne Krupke', photo: 'assets/anne.jpg' })('<img src="/assets/ab12.jpg">'), '<img src="assets/anne.jpg">');
  const out = swap({ name: 'Anne Krupke' })('<img src="/assets/ab12.jpg">');
  assert.ok(out.includes(initialsAvatar('Anne Krupke')) && decodeURIComponent(out).includes('>AK<'));
});
test('no one new, or the same person: nothing to swap', () => {
  assert.equal(swap(null), null);
  assert.equal(presenterSwap({ recorded: { name: 'Jessica Deen' }, now: { name: ' Jessica  Deen ' } }), null);
  assert.equal(initialsOf('cher'), 'C');
});

// A story boss who shares the presenter's first name: "Jessica Park" is kept, "Jessica Deen" swapped, and the bare
// "Jessica" left alone (it could be either): the checks list it as ambiguous.
const story = { recorded, now: { name: 'Anne Krupke' }, keep: ['Jessica Park', 'Park, Jessica'] };
test('kept names are never swapped; a first name they share is left alone', () => {
  const out = presenterSwap(story)('<p>Jessica Deen asked Jessica Park. Park, Jessica said yes. Deen, Jessica thanked Jessica.</p>');
  assert.equal(out, '<p>Anne Krupke asked Jessica Park. Park, Jessica said yes. Krupke, Anne thanked Jessica.</p>');
  assert.deepEqual(ambiguousForms(recorded, story.keep).map(f => f.from), ['Jessica']);
  assert.ok(!presenterForms(recorded, story.now, story.keep).some(f => f.from === 'Jessica'));
});
test('a kept bare first name: the presenter\'s full name is still swapped, the bare name kept', () => {
  assert.equal(presenterSwap({ recorded, now: { name: 'Anne Krupke' }, keep: ['Jessica'] })('<p>Jessica Deen met Jessica.</p>'), '<p>Anne Krupke met Jessica.</p>');
});
test('a kept name with the same last name, or the same initials', () => {
  const s = presenterSwap({ recorded, now: { name: 'Anne Krupke' }, keep: ['Jordan Deen'] });
  assert.equal(s('<p>Jordan Deen met Jessica Deen. Deen left.</p><span>JD</span>'), '<p>Jordan Deen met Anne Krupke. Deen left.</p><span>JD</span>');
  assert.deepEqual(ambiguousForms(recorded, ['Jordan Deen']).map(f => f.from), ['Deen', 'JD']);
});
test('streamed answer frames: names, initials, email and avatar inside JSON', () => {
  const frame = JSON.stringify({ t: 120, html: '<p>Jessica Deen (jessica.deen@contoso.com) told Jessica Park.</p><span title="JD">JD</span><img src="/assets/ab12.jpg" alt="Jessica Deen">' });
  const out = presenterSwap(story)(frame, { json: true });
  const html = JSON.parse(out).html;
  assert.ok(html.startsWith('<p>Anne Krupke (anne.krupke@contoso.com) told Jessica Park.</p><span title="AK">AK</span>'), html);
  assert.ok(html.includes(`src="${initialsAvatar('Anne Krupke')}"`) && html.includes('alt="Anne Krupke"'), html);
});
test("the flow's targets follow the swap; ids, snaps and paths stay", () => {
  const flow = {
    states: { 'jessica-deen-menu': { snap: 'Jessica Deen', on: [{ click: { sel: 'button[aria-label="Account manager for Jessica Deen"]', text: 'JD' }, to: 'jessica-deen-menu' }] } },
    path: [{ hover: { label: "Jessica Deen's files", textStarts: 'Hi Jessica,' } }, { enter: { sel: 'a[title="Open \\"Jessica\\" list"]' } }],
    apps: [{ id: 'a', on: [{ click: { name: 'Jessica Deen' } }] }],
  };
  swapTargets(flow, presenterSwap({ recorded, now: { name: 'Ann "AJ" Krupke' } }));
  const st = flow.states['jessica-deen-menu'];
  assert.equal(st.snap, 'Jessica Deen');
  assert.deepEqual(st.on[0], { click: { sel: 'button[aria-label="Account manager for Ann \\"AJ\\" Krupke"]', text: 'AK' }, to: 'jessica-deen-menu' });
  assert.deepEqual(flow.path, [{ hover: { label: 'Ann "AJ" Krupke\'s files', textStarts: 'Hi Ann,' } }, { enter: { sel: 'a[title="Open \\"Ann\\" list"]' } }]);
  assert.equal(flow.apps[0].on[0].click.name, 'Ann "AJ" Krupke');
});
