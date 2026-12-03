import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCode } from './buildkey.mjs';

test("the build's code hash follows every module the build imports, not a list", () => {
  const files = buildCode().map(([f]) => f.replace(/\\/g, '/'));
  for (const m of ['capture/process.mjs', 'capture/compose.mjs', 'core/lib/edits.mjs', 'core/lib/text-rules.mjs', 'core/lib/redact.mjs', 'checks/fixer/patches.mjs', 'apps/build.mjs'])
    assert.ok(files.some(f => f.endsWith(m)), m);
});

test('a module added to the build is in the hash without being listed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'));
  try {
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'entry.mjs'), "import { a } from './sub/new.mjs';\nexport * from './other.mjs';\n");
    writeFileSync(join(dir, 'sub', 'new.mjs'), "export const a = 1;\n");
    writeFileSync(join(dir, 'other.mjs'), "export const b = 2;\n");
    assert.deepEqual(buildCode(join(dir, 'entry.mjs')).map(([f]) => f.split(/[\\/]/).pop()).sort(), ['entry.mjs', 'new.mjs', 'other.mjs']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
