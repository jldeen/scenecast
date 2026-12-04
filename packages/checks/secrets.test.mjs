import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scan } from './secrets.mjs';
import { deltaFrame } from '@stuntdouble/capture/frame-delta.mjs';

test('a token across two of a checkpoint take\'s stream frames is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'secrets-test-')), s = join(dir, 'streams', 's001');
  try {
    mkdirSync(s, { recursive: true });
    const page = 'x'.repeat(400), key = 'gh' + 'p_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const a = { stream: 's001', n: 0, html: `<body>${page}<p>Your key: gh</p></body>`, urls: [] };
    const b = { stream: 's001', n: 1, html: `<body>${page}<p>Your key: ${key}</p></body>`, urls: [] };
    writeFileSync(join(s, '0000.json'), JSON.stringify(deltaFrame(null, a)));
    const d = deltaFrame(a, b);
    assert.ok(d.keep && !d.mid.includes(key));
    writeFileSync(join(s, '0001.json'), JSON.stringify(d));
    assert.deepEqual(scan([dir]).map(f => [f.file, f.rule]), [['streams/s001/0001.json', 'GitHub token']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
