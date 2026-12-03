import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The serializer runs in the page; its check is read from its own line.
const line = readFileSync(new URL('./serialize.js', import.meta.url), 'utf8').match(/^\s*const droppedDecl = .*$/m)[0];
const droppedDecl = new Function(line + '\nreturn droppedDecl;')();

test('a stylesheet whose CSSOM lost a var() shorthand is read from its file', () => {
  assert.equal(droppedDecl('._gridFooter_1 { display: flex; padding-top: ; padding-bottom: ; padding-left: ; padding-right: 0px; }'), true);
  assert.equal(droppedDecl('.a { padding: 8px; }\n.b { --empty: ; color: red; }'), false);
  assert.equal(droppedDecl('.a { background: url("x;y.png"); }'), false);
});
