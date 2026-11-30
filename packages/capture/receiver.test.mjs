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

test('a job that ends with a command still out to the separate browser gives the receiver back to her own browser; one still waiting for it never reaches her browser', async () => {
  await jobs(true);
  assert.equal(await poll('capture-d', 'capture'), 'capture-d');
  const cmd = op => fetch(`http://127.0.0.1:${RX}/cmd`, { method: 'POST', body: JSON.stringify({ op }) }).then(r => r.json());
  await cmd('snap');
  await poll('capture-d', 'capture');
  const waiting = await cmd('goto');
  await jobs(false);
  const c = new AbortController(), t = setTimeout(() => c.abort(), 300);
  const got = await fetch(`http://127.0.0.1:${RX}/cmd?agent=ext-1&browser=chrome&tabs=1`, { signal: c.signal }).then(r => r.json()).catch(() => null);
  clearTimeout(t);
  assert.equal(got, null);
  assert.equal((await ping()).agent.id, 'ext-1');
  assert.equal((await fetch(`http://127.0.0.1:${RX}/result?id=${waiting.id}`).then(r => r.json())).ok, false);
  assert.equal(await poll('capture-e', 'capture'), 'ext-1');
});

test('her browser\'s poll still open when the separate browser takes over is answered at once, and gets none of its commands', async () => {
  const open = (agent, browser) => fetch(`http://127.0.0.1:${RX}/cmd?agent=${agent}&browser=${browser}&tabs=1`).then(r => r.json());
  const cmd = op => fetch(`http://127.0.0.1:${RX}/cmd`, { method: 'POST', body: JSON.stringify({ op }) }).then(r => r.json());
  const ext = open('ext-1', 'chrome');
  await sleep(150);
  await jobs(true);
  const cap = open('capture-f', 'capture');
  assert.deepEqual(await ext, { op: 'idle', standby: true });
  await sleep(150);
  await cmd('snap');
  const later = await cmd('goto');
  assert.equal((await cap).op, 'snap');
  await jobs(false);
  assert.equal((await fetch(`http://127.0.0.1:${RX}/result?id=${later.id}`).then(r => r.json())).ok, false);
});
