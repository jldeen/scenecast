import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { shape, redactor, redactElements, writeRedact } from './redact.mjs';

test('writing redact.json lists it in the demo\'s .gitignore, once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-redact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.gitignore'), '.out/\n');
  writeRedact(dir, { text: [{ from: 'Contoso 4471' }] });
  writeRedact(dir, { text: [] });
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8').split('\n').filter(l => l === 'redact.json').length, 1);
});
import { elementEnd } from '@stuntdouble/capture/compose.mjs';

test('shape: same shape, same every time, never the original, as the Rust half', () => {
  assert.equal(shape('Contoso 4471'), 'Vefewof 4863');
  const s = shape("Jessica's PO-450101");
  assert.equal(s.length, "Jessica's PO-450101".length);
  assert.match(s, /^[A-Z][a-z]{6}'[a-z] [A-Z]{2}-\d{6}$/);
  assert.equal(shape("Jessica's PO-450101"), s);
});

test('text: across tags, in attributes, any case, as a block, and cut mid-word in a stream', () => {
  const R = redactor({ text: [{ from: 'Contoso 4471' }, { from: 'Kestrel', as: 'block' }] }, { elementEnd });
  const to = shape('Contoso 4471');
  const out = R.html('<p title="CONTOSO 4471">Contoso <b>4471</b> and Kestrel</p><a href="/x?q=Contoso%204471">contoso 4471</a>');
  assert.ok(!/contoso|kestrel/i.test(out), out);
  assert.ok(out.includes(to.slice(0, 8)) && out.includes(to.toUpperCase()) && out.includes(to.toLowerCase()), out);
  assert.match(out, /<span data-sc-redacted="text" style="[^"]*">[A-Z][a-z]{6}<\/span>/);
  assert.equal(R.html('<p>Moved by Kest</p>', 'stream:a', { partial: true }), `<p>Moved by ${shape('Kestrel').slice(0, 4)}</p>`);
  assert.equal(R.plain('Ask Kestrel'), `Ask ${shape('Kestrel')}`);
});

test('elements: the nth match of its selector, content and attributes gone, the same size', () => {
  const html = '<div><button aria-label="Projects" class="sec">Projects</button><img alt="Jessica" class="av" src="/assets/a.png"><img alt="Jessica" class="av" src="/assets/b.png"></div>';
  const { html: out, missing } = redactElements(html, [{ selector: 'button[aria-label="Projects"]', w: 80, h: 24 }, { selector: 'img[alt="Jessica"]', nth: 1, w: 16, h: 16, d: 'inline' }, { selector: 'nav' }], { elementEnd });
  assert.equal(missing.length, 1);
  assert.ok(!out.includes('Projects') && !out.includes('b.png') && out.includes('a.png'), out);
  assert.match(out, /<button class="sec" data-sc-redacted="" aria-hidden="true" style="[^"]*width:80px!important[^"]*"><\/button>/);
  assert.match(out, /<span class="av" data-sc-redacted=""[^>]*height:16px!important[^>]*><\/span><\/div>$/);
});

test('the check: every form, by file and offset, never the text', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { findLeaks } = await import('./redact.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'redact-test-'));
  try {
    writeFileSync(join(dir, 'a.html'), '<p>fine</p><a href="?q=JESSICA%27S%20PO">x</a>');
    writeFileSync(join(dir, 'b.js'), 'x' + Buffer.from('..Jessica\'s PO..').toString('base64'));
    writeFileSync(join(dir, 'c.json'), JSON.stringify({ t: "jessica's po" }));
    const leaks = findLeaks([dir], ["Jessica's PO"]);
    assert.deepEqual(leaks.map(l => [l.file.split('/').pop(), l.form]).sort(), [['a.html', 'text'], ['b.js', 'base64'], ['c.json', 'text']]);
    assert.ok(leaks.every(l => !/jessica/i.test(JSON.stringify(l)) && l.mark.startsWith('J…')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('neutral: same shape, known again, the same as the Rust half; markers are found', async () => {
  const { neutral, isNeutral, MARKER } = await import('./redact.mjs');
  assert.equal(neutral('seth@example.com'), 'vdkv@hjtiyyz.zbw');
  const g = '72f988bf-86f1-41af-91ab-2d7cd011db47', n = neutral(g);
  assert.match(n, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(n !== g && isNeutral(n) && !isNeutral(g) && neutral(n) === n);
  assert.ok(isNeutral(n + '/~'), 'dots and slashes around it don\'t matter');
  const t = neutral('4l4JyRSjQx6bchkWNEKU0w%3D');
  assert.ok(t.endsWith('%3D') && t.length === 25 && isNeutral(t), t);
  assert.equal(('<a href="?tid=[REDACTED]">' + '%5bRedacted%5D &lt;redacted&gt; (removed)').match(MARKER).length, 3);
});

test('whole words only, never CSS code or class names; capitals beyond ASCII', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { findLeaks } = await import('./redact.mjs');
  const R = redactor({ text: [{ from: 'Max' }, { from: 'Jürgen Müller' }] }, { elementEnd });
  const to = shape('Max');
  const out = R.html('<style>.x{max-width:9px;content:"Max"}</style><p class="Max max-w" style="max-width:3px">Max Maximize max</p><p>JÜRGEN MÜLLER</p>');
  assert.ok(out.includes('max-width:9px') && out.includes('max-width:3px') && out.includes('class="Max max-w"') && out.includes('Maximize'), out);
  assert.ok(out.includes(`content:"${to}"`) && out.includes(`>${to} Maximize ${to.toLowerCase()}<`), out);
  assert.ok(!/müller/i.test(out), out);
  const dir = mkdtempSync(join(tmpdir(), 'redact-test-'));
  try {
    writeFileSync(join(dir, 'a.html'), out);
    writeFileSync(join(dir, 'b.css'), '.a{max-height:1px}');
    assert.deepEqual(findLeaks([dir], ['Max', 'Jürgen Müller']), []);
    writeFileSync(join(dir, 'c.txt'), 'x JÜRGEN MÜLLER <b>Max</b>');
    assert.equal(findLeaks([dir], ['Max', 'Jürgen Müller']).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
