import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectPresenter, updateRecordedPresenter } from './presenter.mjs';

test('a presenter set by hand with only a name: the lists it has no need for are empty', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-presenter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'presenter.json'), JSON.stringify({ recorded: { name: 'Jessica Deen', set: true } }));
  const who = updateRecordedPresenter({ dir, data: join(dir, 'data') });
  assert.equal(who.name, 'Jessica Deen');
  assert.deepEqual([who.photos, who.aliases], [[], []]);
});

test('the account menu names the presenter; someone else\'s picture does not', () => {
  const pages = [
    '<button aria-label="Account manager for Jessica Deen"><img alt="Jessica Deen" src="https://x/assets/me.jpg?v=2"></button><img alt="Profile picture of Pat Doe" src="/assets/pat.jpg">',
    '<h1>Hi Jessica, what are we working on?</h1><span>jessica.deen@contoso.com</span><span>pat.doe@contoso.com</span>',
  ];
  const p = detectPresenter(pages, { capture: { account: 'jdeen@contoso.com' } });
  assert.equal(p.name, 'Jessica Deen');
  assert.equal(p.email, 'jdeen@contoso.com');
  assert.deepEqual(p.emails, ['jessica.deen@contoso.com']);
  assert.deepEqual(p.photos, ['me.jpg']);
});
test('a long run of letters with no @ is read once, not once per letter', () => {
  const t = Date.now();
  const p = detectPresenter(['<h1>Hi Jessica,</h1><p>' + 'x'.repeat(200000) + ' jessica.deen@contoso.com+deen.jessica@contoso.com</p>'], { presenter: { name: 'Jessica Deen' } });
  assert.deepEqual([p.email, ...(p.emails || [])], ['jessica.deen@contoso.com', '+deen.jessica@contoso.com']);
  assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
});
test('a greeting alone gives the first name; demo.json wins', () => {
  assert.equal(detectPresenter(['<h1 class="hello">Hi Jessica, what are we working on?</h1>']).name, 'Jessica');
  assert.equal(detectPresenter(['<h1>Hi Jessica,</h1>'], { presenter: { name: 'Jessica Deen' } }).name, 'Jessica Deen');
  assert.equal(detectPresenter(['<p>Nothing here</p>']), null);
});
test('a greeting to someone else and a name like the presenter\'s are hints for keep', () => {
  const p = detectPresenter(['<button aria-label="Account manager for Jessica Deen"></button><h1>Hi Jessica,</h1><p>Hi Marco, Jessica Park needs the report.</p>']);
  assert.equal(p.name, 'Jessica Deen');
  assert.ok(p.found.some(f => f.includes('someone else: Marco')), p.found.join('; '));
  assert.ok(p.found.some(f => f.includes('Jessica Park')), p.found.join('; '));
});
