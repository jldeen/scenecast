import test from 'node:test';
import assert from 'node:assert/strict';
import { unscrollCells, currentTake } from './compose.mjs';

test('a cell\'s captured scroll is dropped; a list\'s stays', () => {
  const html = '<div role="grid" data-d1-scroll="40,0"><div class="c" role="gridcell" data-d1-scroll="0,16"><a>opt_1</a></div>'
    + '<td data-d1-scroll="0,8">x</td><div data-d1-scroll="0,2" role="cell"><b data-d1-scroll="1,1"></b></div><div role="row" data-d1-scroll="0,3"></div></div>';
  assert.equal(unscrollCells(html), '<div role="grid" data-d1-scroll="40,0"><div class="c" role="gridcell"><a>opt_1</a></div>'
     + '<td>x</td><div role="cell"><b data-d1-scroll="1,1"></b></div><div role="row" data-d1-scroll="0,3"></div></div>');
});

test('records a take left behind are read only when this take did not write the folder', () => {
  const files = [{ name: '0000.json', mtimeMs: 200 }, { name: '0001.json', mtimeMs: 50 }, { name: '0002.json', mtimeMs: 50 }];
  assert.deepEqual(currentTake(files, 100), ['0000.json']);
  assert.deepEqual(currentTake(files.slice(1), 100), ['0001.json', '0002.json']);
  assert.deepEqual(currentTake(files, null), ['0000.json', '0001.json', '0002.json']);
});
