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
