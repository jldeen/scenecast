import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Its own port, outside the app's receivers (47621–47630), and its own folder.
const RX = 47696;
const tmp = mkdtempSync(join(tmpdir(), 'receiver-'));
const rx = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'receiver.mjs'), join(tmp, 'raw'), String(RX)], { stdio: 'ignore', env: { ...process.env, SCENECAST_TEST_FENCE: tmp } });
after(() => { rx.kill(); rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ping = () => fetch(`http://127.0.0.1:${RX}/ping`).then(r => r.json()).catch(() => null);
const jobs = on => fetch(`http://127.0.0.1:${RX}/job`, { method: 'POST', body: JSON.stringify({ on }) });
// A recorder asking for its next command once (the long poll let go).
const poll = async (agent, browser) => {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 300);
  await fetch(`http://127.0.0.1:${RX}/cmd?agent=${agent}&browser=${browser}&tabs=1`, { signal: c.signal }).catch(() => {});
  clearTimeout(t);
  return (await ping()).agent.id;
};
// A poll left open until it's answered, and a command queued (its id).
const open = (agent, browser) => fetch(`http://127.0.0.1:${RX}/cmd?agent=${agent}&browser=${browser}&tabs=1`).then(r => r.json());
const cmd = op => fetch(`http://127.0.0.1:${RX}/cmd`, { method: 'POST', body: JSON.stringify({ op }) }).then(r => r.json());
const result = id => fetch(`http://127.0.0.1:${RX}/result?id=${id}`).then(r => r.json());
const STANDBY = { op: 'idle', standby: true };

test('in a separate-browser job, the separate browser takes the receiver at once, from her own browser\'s recorder and from its own older start; outside one, it waits', async () => {
  for (let i = 0; i < 50 && !(await ping()); i++) await sleep(100);
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  assert.equal(await poll('capture-a', 'capture'), 'ext-1');
  await jobs(true);
  assert.equal(await poll('capture-a', 'capture'), 'capture-a');
  assert.equal(await poll('ext-1', 'chrome'), 'capture-a');
  assert.equal(await poll('capture-b', 'capture'), 'capture-b');
  assert.equal(await poll('capture-a', 'capture'), 'capture-b');
  await jobs(false);
  assert.equal(await poll('capture-c', 'capture'), 'capture-c');
});

test('at a job\'s end, what was out to the separate browser or waiting for it fails, never reaching her browser, which gets the receiver back', async () => {
  await jobs(true);
  assert.equal(await poll('capture-d', 'capture'), 'capture-d');
  const out = await cmd('snap');
  assert.equal((await open('capture-d', 'capture')).op, 'snap');
  const waiting = await cmd('goto');
  await jobs(false);
  const c = new AbortController(), t = setTimeout(() => c.abort(), 300);
  const got = await fetch(`http://127.0.0.1:${RX}/cmd?agent=ext-1&browser=chrome&tabs=1`, { signal: c.signal }).then(r => r.json()).catch(() => null);
  clearTimeout(t);
  assert.equal(got, null);
  assert.equal((await ping()).agent.id, 'ext-1');
  assert.equal((await result(out.id)).ok, false);
  assert.equal((await result(waiting.id)).ok, false);
  assert.equal(await poll('capture-e', 'capture'), 'ext-1');
});

test('as a job starts, her browser\'s open poll is answered, and nothing sent before the separate browser connects reaches her browser', async () => {
  const ext = open('ext-1', 'chrome');
  await sleep(150);
  await jobs(true);
  assert.deepEqual(await ext, STANDBY);
  const early = await cmd('goto');
  assert.deepEqual(await open('ext-1', 'chrome'), STANDBY);
  assert.equal((await open('capture-f', 'capture')).id, early.id);
  await jobs(false);
});

test('the separate browser takes over from her browser only once her browser has nothing in hand', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const busy = await cmd('front');
  assert.equal((await open('ext-1', 'chrome')).id, busy.id);
  await jobs(true);
  assert.equal(await poll('capture-g', 'capture'), 'ext-1');
  await fetch(`http://127.0.0.1:${RX}/cmd/result`, { method: 'POST', body: JSON.stringify({ id: busy.id, ok: true }) });
  assert.equal(await poll('capture-g', 'capture'), 'capture-g');
  await jobs(false);
});

test('a command her browser lost (it asks again without answering) fails, and doesn\'t keep the separate browser out', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const lost = await cmd('look');
  assert.equal((await open('ext-1', 'chrome')).id, lost.id);
  await jobs(true);
  assert.equal(await poll('capture-h', 'capture'), 'ext-1');
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  assert.equal((await result(lost.id)).ok, false);
  assert.equal(await poll('capture-h', 'capture'), 'capture-h');
  await jobs(false);
});

test('told a job has ended when none is running, the receiver changes nothing', async () => {
  assert.equal(await poll('ext-1', 'chrome'), 'ext-1');
  const queued = await cmd('front');
  await jobs(false);
  assert.equal((await open('ext-1', 'chrome')).id, queued.id);
});
