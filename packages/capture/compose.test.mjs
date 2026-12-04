import test from 'node:test';
import assert from 'node:assert/strict';
import { unscrollCells, cssFor, commonStyles, currentTake, felaNames, isolateFela, isolateFelaValue, isolateFelaCss } from './compose.mjs';

test('a cell\'s captured scroll is dropped; a list\'s stays', () => {
  const html = '<div role="grid" data-d1-scroll="40,0"><div class="c" role="gridcell" data-d1-scroll="0,16"><a>opt_1</a></div>'
    + '<td data-d1-scroll="0,8">x</td><div data-d1-scroll="0,2" role="cell"><b data-d1-scroll="1,1"></b></div><div role="row" data-d1-scroll="0,3"></div></div>';
  assert.equal(unscrollCells(html), '<div role="grid" data-d1-scroll="40,0"><div class="c" role="gridcell"><a>opt_1</a></div>'
     + '<td>x</td><div role="cell"><b data-d1-scroll="1,1"></b></div><div role="row" data-d1-scroll="0,3"></div></div>');
});

test('a selector\'s escaped quotes don\'t hide the rules after it', () => {
  // Tailwind writes content-[""] as .content-\[\"\"\]: outside a string, so not a quote.
  const source = '<style>@layer utilities {.before\\:content-\\[\\"\\"\\]::before { content: ""; }\n.x-gap-4 { gap: 1rem; }}</style>';
  assert.equal(cssFor('<div class="x-gap-4"></div>', source, ''), '@layer utilities {.x-gap-4 { gap: 1rem; }}');
});

test('escaped class names match their rules; comments open and close nothing', () => {
  const source = '<style>/* } { */ .hover\\:bg-muted:hover { background: gray; }\n.px-2\\.5 { padding-inline: 10px; } /* \' */ .other { color: red; }</style>';
  assert.equal(cssFor('<i class="hover:bg-muted px-2.5"></i>', source, ''), '.hover\\:bg-muted:hover { background: gray; }\n.px-2\\.5 { padding-inline: 10px; }');
});

test('a rule the page has in the same layer isn\'t added again; an isolated copy is', () => {
  const source = '<style>@layer utilities { .px-2 { padding: 8px; } .d1c0-gap-4 { gap: 1rem; } }</style>';
  const target = '<style>@layer utilities { .px-2 { padding: 8px; } .gap-4 { gap: 1rem; } .md\\:px-4 { padding: 16px; } }</style>';
  assert.equal(cssFor('<i class="px-2 d1c0-gap-4"></i>', source, target), '@layer utilities {.d1c0-gap-4 { gap: 1rem; }}');
});

test('a comment inside a selector stays in it; a statement before a rule ends at its semicolon', () => {
  assert.equal(cssFor('<i class="d"></i>', '<style>.c /* x */ .d { color: green; }</style>', ''), '.c /* x */ .d { color: green; }');
  assert.equal(cssFor('<i class="a"></i>', '<style>@import url(x.css); /* c */ .a{color:red} @layer a, b; .a{color:blue}</style>', ''), '.a{color:red}\n.a{color:blue}');
});

test('an app\'s hover CSS is added unless every screen of the app has it', () => {
  const a = '<style>@layer utilities { .px-2 { padding: 8px; } .bg-x { background: red; } }</style>';
  const b = '<style>@layer utilities { .px-2 { padding: 8px; } }</style>';
  const source = '<style>@layer utilities { .px-2 { padding: 8px; } .bg-x { background: red; } }</style>';
  assert.equal(cssFor('<i class="px-2 bg-x"></i>', source, commonStyles([a, b])), '@layer utilities {.bg-x { background: red; }}');
});

test("a part's Fela classes and their rules get its prefix: another page load gave the same names other rules", () => {
  const src = '<style data-fela-type="RULE">.dg{position:relative}.he .ui-icon__filled{display:block}.ck{margin:0}@media (min-width: 1.5rem){.x{padding:0}}</style><style>.ck{color:red}</style>';
  const names = felaNames(src);
  assert.deepEqual([...names.fela].sort(), ['ck', 'dg', 'he', 'x']);
  assert.equal(isolateFelaValue('ui-toolbar__item dg ck', names, 'p-'), 'ui-toolbar__item p-dg ck p-ck');
  assert.equal(isolateFela('<b class="he x"></b>', names, 'p-'), '<b class="p-he p-x"></b>');
  const css = isolateFelaCss(src, names, 'p-');
  assert.ok(css.includes('.p-dg{position:relative}') && css.includes('.p-he .ui-icon__filled{') && css.includes('(min-width: 1.5rem){.p-x{') && css.includes('<style>.ck{color:red}'));
  // The scoped rules go with the part even where the screen has a rule of the same (unprefixed) name.
  assert.equal(cssFor(isolateFela('<b class="dg"></b>', names, 'p-'), css, '<style data-fela-type="RULE">.dg{display:inline-block}</style>'), '.p-dg{position:relative}');
});

test('records a take left behind are read only when this take did not write the folder', () => {
  const files = [{ name: '0000.json', mtimeMs: 200 }, { name: '0001.json', mtimeMs: 50 }, { name: '0002.json', mtimeMs: 50 }];
  assert.deepEqual(currentTake(files, 100), ['0000.json']);
  assert.deepEqual(currentTake(files.slice(1), 100), ['0001.json', '0002.json']);
  assert.deepEqual(currentTake(files, null), ['0000.json', '0001.json', '0002.json']);
});
