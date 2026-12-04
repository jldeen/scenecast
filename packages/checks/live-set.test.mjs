import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { liveSet } from './live-set.mjs';

test('the live apps are the ones the server started, unless the page plays captures', async () => {
  const srv = createServer((q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ copilot: { ready: true }, teams: { ready: false } })); });
  await new Promise(res => srv.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  try {
    assert.deepEqual([...await liveSet(url)], ['copilot'], 'an app whose backend never started plays its captures');
    assert.deepEqual([...await liveSet(url + '?live=0')], [], '?live=0 plays every app from its captures');
  } finally { srv.close(); }
});
