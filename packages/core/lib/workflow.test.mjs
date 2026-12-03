import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { save } from './workflow.mjs';

test('save never commits redact.json, and refuses while an older save has it tracked', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenecast-save-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', REPLICA_RAW: join(dir, '.raw') })) { const was = process.env[k]; process.env[k] = v; t.after(() => { if (was === undefined) delete process.env[k]; else process.env[k] = was; }); }
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', apps: [] }));
  writeFileSync(join(dir, '.gitignore'), '.out/');
  writeFileSync(join(dir, 'redact.json'), JSON.stringify({ text: [{ from: 'Contoso 4471' }] }));
  const log = console.log; console.log = () => {}; t.after(() => { console.log = log; });
  assert.equal(save(['--demo', dir, 'first']), 0);
  assert.deepEqual(git('ls-files').stdout.trim().split('\n').sort(), ['.gitignore', 'demo.json']);
  assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^\.out\/\n#.*\nredact\.json\n$/);
  git('add', '-f', 'redact.json'); git('commit', '-qm', 'an older save');
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'fixture', apps: [], title: 'x' }));
  assert.equal(save(['--demo', dir, 'second']), 1);
  assert.equal(git('log', '--format=%s').stdout.trim().split('\n')[0], 'an older save');
});
