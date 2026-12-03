import test from 'node:test';
import assert from 'node:assert/strict';
import { presenterLeftovers, testPresenter } from './presenter-check.mjs';

const presenter = { recorded: { name: 'Jessica Deen', email: 'jessica.deen@contoso.com', photos: ['assets/ab12.jpg'] }, keep: ['Jessica Park'] };
const files = [
  { file: 'data/snaps/chat.html', text: '<button aria-label="Account manager for Jessica Deen"><img src="/assets/ab12.jpg" alt="Jessica Deen"><span>JD</span></button>\r\n<p>Jessica Park asked Jessica.</p>' },
  { file: 'data/streams/answer.json', json: true, text: JSON.stringify([{ html: '<p>Mail jessica.deen@contoso.com, Deen, Jessica.</p><img src="/assets/slide.png" alt="Jessica Deen at the summit">' }]) },
];

test('the replica\'s swap leaves nothing; kept names stay; a shared first name is ambiguous; pictures are warnings', () => {
  const r = presenterLeftovers({ files, presenter });
  assert.equal(r.now, 'Avery Quinn');
  assert.deepEqual(r.fails, []);
  assert.deepEqual(r.ambiguous.map(a => [a.file, a.form]), [['data/snaps/chat.html', 'Jessica']]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].context, /slide\.png/);
});
test('a broken swap fails, naming the file and the form', () => {
  const r = presenterLeftovers({ files, presenter, swap: t => t.replace('Jessica Deen', 'Avery Quinn') });
  const forms = new Set(r.fails.map(f => f.form));
  for (const f of ['Jessica Deen', 'JD', 'ab12.jpg', 'jessica.deen@contoso.com', 'Deen, Jessica']) assert.ok(forms.has(f), f);
  assert.ok(!r.fails.some(f => /Jessica Park/.test(f.form)));
  assert.ok(r.fails.every(f => f.file && f.context));
});
test('the test presenter shares no word with the recorded one or a kept name', () => {
  assert.equal(testPresenter({ recorded: { name: 'Avery Deen' } }).name, 'Robin Vale');
  assert.equal(testPresenter({ recorded: { name: 'Jessica Deen' }, now: { name: 'Anne Krupke' } }).name, 'Anne Krupke');
});
