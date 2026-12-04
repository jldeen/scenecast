import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { liveCommand, liveUrl, readSteps } from './live.mjs';

test('a live app command fills in its port, home and the demo folder', () => {
  const dir = mkdtempSync(join(process.cwd(), '.live-test-'));
  try {
    mkdirSync(join(dir, 'replay')); writeFileSync(join(dir, 'replay', 'replay.mjs'), ''); writeFileSync(join(dir, 'rec.jsonl'), '');
    const cfg = { command: ['replay/replay.mjs', '{port}', 'rec.jsonl', '~/frontend', 'missing.json', '--x={dir}'], port: 4731, path: '/?ws_port={port}' };
    assert.deepEqual(liveCommand(cfg, dir, 'node'), ['node', join(dir, 'replay/replay.mjs'), '4731', join(dir, 'rec.jsonl'), join(homedir(), 'frontend'), 'missing.json', `--x=${dir}`]);
    assert.deepEqual(liveCommand({ command: ['backend', '{port}'], port: 1 }, dir, 'node'), ['backend', '1']);
    assert.equal(liveUrl(cfg), 'http://127.0.0.1:4731/?ws_port=4731');
    writeFileSync(join(dir, 'steps.json'), JSON.stringify({ steps: [{ click: 'New' }] }));
    assert.deepEqual(readSteps({ steps: 'steps.json' }, dir), [{ click: 'New' }]);
    assert.deepEqual(readSteps({ steps: 'none.json' }, dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a live app whose data holds a token isn't started, and the log names where without the value", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { startLive, liveSecrets } = await import('./live.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sd-live-'));
  mkdirSync(join(dir, 'rec'));
  const planted = 'Bearer ' + 'Zq7'.repeat(12);
  writeFileSync(join(dir, 'rec', 'backend.mjs'), 'process.exit(0)\n');
  writeFileSync(join(dir, 'rec', 'rec.jsonl'), JSON.stringify({ mcp: { headers: { Authorization: planted } } }) + '\n');
  writeFileSync(join(dir, 'steps.json'), '[{"wait":1}]');
  const cfg = { command: ['rec/backend.mjs', '{port}', 'rec/rec.jsonl'], port: 47699, steps: 'steps.json' };
  const found = liveSecrets(cfg, dir);
  assert.equal(found.length, 1);
  assert.deepEqual({ file: found[0].file, rule: found[0].rule }, { file: 'rec/rec.jsonl', rule: 'bearer token' });
  const lines = [];
  const live = startLive({ dir, cfg: { liveApps: { app: cfg } } }, { error: m => lines.push(m) });
  assert.match(lines.join('\n'), /not started: the secret scan found 1/);
  assert.match(lines.join('\n'), /rec\/rec\.jsonl:1 bearer token/);
  assert.ok(!lines.join('\n').includes('Zq7Zq7'), 'no part of the token in the log');
  assert.deepEqual((await live.info()).app, { url: 'http://127.0.0.1:47699/', ready: false, steps: [] }, 'no steps for an app the scan stopped');
  live.stop();
  for (const arg of ['--recording={dir}/rec/rec.jsonl', '{dir}'])
    assert.ok(liveSecrets({ command: ['{port}', arg], port: 47699 }, dir).some(f => f.file === 'rec/rec.jsonl'), arg);
});

test("the steps file is checked alone, not its whole folder, so the shell's ⌥P stays quick", async t => {
  const { liveSecrets } = await import('./live.mjs');
  const dir = mkdtempSync(join(process.cwd(), '.live-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'steps.json'), JSON.stringify({ steps: [{ click: 'New' }] }));
  // A demo folder's other files (captures, recordings): large, and none of the steps file's business.
  writeFileSync(join(dir, 'big.json'), 'x'.repeat(40 * 1024 * 1024));
  const t0 = Date.now();
  for (let i = 0; i < 3; i++) assert.deepEqual(liveSecrets({ steps: 'steps.json' }, dir), []);
  assert.ok(Date.now() - t0 < 300, `three checks took ${Date.now() - t0} ms`);
});

test("a live app whose port something else holds isn't started or trusted", async () => {
  const { mkdtempSync, writeFileSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createServer } = await import('node:http');
  const { startLive } = await import('./live.mjs');
  const other = createServer((q, r) => r.end('not the app'));
  await new Promise(res => other.listen(0, '127.0.0.1', res));
  const port = other.address().port, dir = mkdtempSync(join(tmpdir(), 'sd-live-port-'));
  writeFileSync(join(dir, 'backend.mjs'), `require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'ran'))}, '1')`.replace('require', 'process.getBuiltinModule'));
  const lines = [];
  const live = startLive({ dir, cfg: { liveApps: { app: { command: ['backend.mjs', '{port}'], port } } } }, { error: m => lines.push(m) });
  try {
    assert.equal((await live.info()).app.ready, false);
    assert.match(lines.join('\n'), /something else is using its port/);
    assert.ok(!existsSync(join(dir, 'ran')), 'the backend never ran');
  } finally { live.stop(); other.close(); }
});

test("one app's broken steps file leaves the other live apps as they are", async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createServer } = await import('node:net');
  const { startLive } = await import('./live.mjs');
  const free = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const dir = mkdtempSync(join(tmpdir(), 'sd-live-steps-'));
  writeFileSync(join(dir, 'backend.mjs'), "process.getBuiltinModule('node:http').createServer((q, r) => r.end()).listen(+process.argv[2], '127.0.0.1')");
  writeFileSync(join(dir, 'good.json'), '[{"wait":1}]');
  writeFileSync(join(dir, 'bad.json'), '[{"wait":');
  const lines = [];
  const live = startLive({ dir, cfg: { liveApps: { a: { command: ['backend.mjs', '{port}'], port: await free(), steps: 'good.json' }, b: { command: ['backend.mjs', '{port}'], port: await free(), steps: 'bad.json' } } } }, { error: m => lines.push(m) });
  try {
    const info = await live.info();
    assert.deepEqual([info.a.ready, info.a.steps], [true, [{ wait: 1 }]]);
    assert.deepEqual([info.b.ready, info.b.steps], [false, []]);
    assert.match(lines.join('\n'), /live app b: its steps file can't be read \(bad\.json\)/);
  } finally { live.stop(); }
});

test('a backend started directly has its own folder scanned too', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { liveSecrets } = await import('./live.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sd-live-bin-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'backend'), '#!/bin/sh\n');
  writeFileSync(join(dir, 'bin', 'rec.jsonl'), JSON.stringify({ h: 'Bearer ' + 'Zq7'.repeat(12) }) + '\n');
  assert.ok(liveSecrets({ command: ['bin/backend', '{port}'], port: 47698 }, dir).some(f => f.file === 'bin/rec.jsonl'));
});
