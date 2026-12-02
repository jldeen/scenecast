import test from 'node:test';
import assert from 'node:assert/strict';
import { presenterSwap, initialsOf, initialsAvatar } from './app/presenter-swap.js';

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
  assert.equal(JSON.parse(out).html, '<p>Hi Anne "AJ" Krupke</p>');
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
