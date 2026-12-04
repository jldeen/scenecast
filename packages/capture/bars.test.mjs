import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barsOf, withBars } from './bars.mjs';

test("a page's scrollbars are the ones its picture showed", () => {
  assert.equal(barsOf({ scrollbar: 15, shotBars: 'hidden' }), 0, 'a clean picture on a Mac hid classic bars');
  assert.equal(barsOf({ scrollbar: 15, shotBars: 'shown' }), 15, 'Windows keeps its classic bars');
  assert.equal(barsOf({ scrollbar: 0, shotBars: 'shown' }), 0, 'overlay bars are gone at rest');
  assert.equal(barsOf({ scrollbar: 15 }), 15, 'a picture not cleaned shows the live bars');
  assert.equal(barsOf({ colorScheme: 'light' }), 0, "older captures: macOS's look");
});

test('a built page says its gutter on <html> and styles it first in <head>', () => {
  const page = '<!DOCTYPE html><html lang="en"><head><style>::-webkit-scrollbar{width:8px}</style></head><body></body></html>';
  const none = withBars(page, 0);
  assert.match(none, /<html data-sd-bars="0" lang="en"><head><style data-sd-bars="">[^<]*scrollbar-width:none!important/);
  assert.ok(none.indexOf('data-sd-bars=""') < none.indexOf('width:8px'), "the page's own scrollbar styles come after");
  assert.equal(withBars(none, 15), none, 'built once');
  assert.match(withBars(page, 15, 'dark'), /<html data-sd-bars="15"[\s\S]*data-sd-bars-draw[\s\S]*width:15px[\s\S]*#2b2b2b/);
});
