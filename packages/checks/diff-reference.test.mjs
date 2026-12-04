import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { notable, compareReference, replicaScreens, scriptScenes, videoScenes } from './diff-reference.mjs';

const screens = [
  { id: 'pr-39', app: 'copilot', text: 'Pull requests\n#38 Add Traditional Chinese\nFiles changed Conversation Checks' },
  { id: 'invoice', app: 'waypoint', text: 'Invoices\nINV-2026-08034 BluePeak Biologics $111,000\nStatus Owner Due' },
  { id: 'models', app: 'foundry', text: 'Model picker\ngpt-4.1 Phi-4\nDeploy' },
  { id: 'settings', app: 'foundry', text: 'Settings\nTheme Notifications Language' },
];

test('notable text: numbers, codes and short capitalised lines, not sentences', () => {
  const n = notable('Pull requests\n#39 Add Traditional Chinese\nwe moved the ship date by six days and Kestrel agreed\nPriority');
  assert.ok(n.includes('#39'));
  assert.ok(n.includes('Pull requests'));
  assert.ok(n.includes('Priority'));
  assert.ok(n.includes('Kestrel'));
  assert.ok(!n.some(t => /ship date/.test(t)));
});

test('each reference scene matches the screen it shares the most rare words with', () => {
  const refs = [
    { id: 'frame 1', text: 'Invoices\nINV-2026-08034 BluePeak Biologics $111,000\nStatus Owner Due' },
    { id: 'frame 2', text: 'Pull requests\n#39 Add Traditional Chinese\nFiles changed Conversation Checks' },
  ];
  const r = compareReference(refs, screens);
  assert.equal(r.scenes[0].screen, 'invoice');
  assert.equal(r.scenes[1].screen, 'pr-39');
});

test('missing text on a matched screen: a different PR number, a missing model and a missing table header', () => {
  const refs = [
    { id: 'frame 1', text: 'Pull requests\n#39 Add Traditional Chinese\nFiles changed Conversation Checks' },
    { id: 'frame 2', text: 'Model picker\ngpt-4.1 Phi-4 DeepSeek-R1\nDeploy' },
    { id: 'frame 3', text: 'Invoices\nINV-2026-08034 BluePeak Biologics $111,000\nStatus Owner Due Priority' },
  ];
  const r = compareReference(refs, screens);
  assert.deepEqual(r.scenes[0].missing, ['#39']);
  assert.deepEqual(r.scenes[1].missing, ['DeepSeek-R1']);
  assert.deepEqual(r.scenes[2].missing, ['Priority']);
});

test('a reference scene with no good match, and replica screens the reference never shows', () => {
  const refs = [
    { id: 'frame 1', text: 'Invoices\nINV-2026-08034 BluePeak Biologics $111,000' },
    { id: 'frame 2', text: 'Canvas\nArchitecture diagram Whiteboard Sticky notes' },
  ];
  const r = compareReference(refs, [...screens, { id: 'step 1', kind: 'step', text: 'Automations' }]);
  assert.deepEqual(r.unmatched, ['frame 2']);
  assert.deepEqual(r.unshown, ['pr-39', 'models', 'settings', 'step 1']);
});

test("a demo's screens: the path's built captures in order, then its live app's steps", () => {
  const dir = join(import.meta.dirname, '.test-diff-reference');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'data', 'snaps'), { recursive: true });
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'diff-ref-test', raw: 'raw', liveApps: { copilot: { steps: 'copilot-steps.json' } } }));
  writeFileSync(join(dir, 'flow.json'), JSON.stringify({
    states: { b: { app: 'a', snap: 'b', title: 'Second' }, a: { app: 'a', snap: 'a', title: 'First' }, hover: { app: 'a', snap: 'hover' } },
    path: [{ app: 'a', checkpoint: 'a' }, { click: { sel: 'a' }, checkpoint: 'b' }],
  }));
  writeFileSync(join(dir, 'data', 'snaps', 'a.html'), '<h1>Invoices</h1><table><tr><th>Status</th></tr></table>');
  writeFileSync(join(dir, 'data', 'snaps', 'b.html'), '<h1>Agent details</h1>');
  writeFileSync(join(dir, 'data', 'snaps', 'b.f0.html'), '<button>Run agent</button>');
  writeFileSync(join(dir, 'copilot-steps.json'), JSON.stringify({ steps: [{ click: { role: 'button', name: 'Pull requests' } }, { click: 'feat(web): add Chinese' }] }));
  try {
    const s = replicaScreens(dir);
    assert.deepEqual(s.map(x => x.id), ['a', 'b', 'copilot step 1', 'copilot step 2']);
    assert.match(s[0].text, /Status/);
    assert.match(s[1].text, /Run agent/);
    assert.equal(s[2].text, 'Pull requests');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a script's cues and lines give names and numbers, not their first word", () => {
  const dir = join(import.meta.dirname, '.test-diff-reference-cues');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'script.md'), '# Demo\n\n## 1 · Pull requests\n\n> Here is PR #39.\n\n**Do:** Click Files changed.\n');
  try {
    const r = compareReference(scriptScenes(join(dir, 'script.md')), [{ id: 'pr', text: 'Pull requests\nPR #38 Add Chinese\nFiles changed' }]);
    assert.equal(r.scenes[0].screen, 'pr');
    assert.deepEqual(r.scenes[0].missing, ['#39']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a take recorded since the last build is the one compared", () => {
  const dir = join(import.meta.dirname, '.test-diff-reference-take');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'data', 'snaps'), { recursive: true });
  mkdirSync(join(dir, 'raw', 'snaps'), { recursive: true });
  writeFileSync(join(dir, 'demo.json'), JSON.stringify({ name: 'diff-ref-take', raw: 'raw' }));
  writeFileSync(join(dir, 'flow.json'), JSON.stringify({ states: { old: { app: 'a', snap: 'old' } }, path: [{ checkpoint: 'old' }] }));
  writeFileSync(join(dir, 'data', 'snaps', 'old.html'), '<h1>Old take</h1>');
  writeFileSync(join(dir, 'raw', 'snaps', 'new.json'), JSON.stringify({ docs: [{ key: 'main', html: '<h1>New take</h1>' }] }));
  writeFileSync(join(dir, 'raw', 'recording.json'), JSON.stringify({ states: { new: { app: 'a', snap: 'new' } }, path: [{ checkpoint: 'new' }] }));
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, 'raw', 'recording.json'), later, later);
  try {
    assert.deepEqual(replicaScreens(dir).map(s => [s.id, s.text]), [['new', 'New take\nNew take']]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a script's beats are reference scenes: their title, what's on screen, what to do and what's said", () => {
  const dir = join(import.meta.dirname, '.test-diff-reference-script');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'script.md'), '# Demo\n\n## 1 · Pull requests\n\n> Here is PR #39.\n\n**Do:** Click Pull requests.\n\n## 2 · Invoices\n\n> The invoice from BluePeak.\n');
  try {
    const s = scriptScenes(join(dir, 'script.md'));
    assert.equal(s.length, 2);
    assert.match(s[0].text, /#39/);
    assert.match(s[0].text, /Click Pull requests/);
    assert.match(s[1].id, /Invoices/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const has = cmd => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0 || spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0;
const noVideo = process.platform !== 'darwin' ? 'video compare needs macOS' : !has('ffmpeg') ? 'ffmpeg isn\'t on PATH' : !has('swift') ? 'swift isn\'t on PATH' : false;
test('a reference video: a frame at each scene change, read with macOS Vision', { skip: noVideo, timeout: 180000 }, () => {
  const dir = join(import.meta.dirname, '.test-diff-reference-video');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try {
    // Two scenes of big words, light then dark, drawn by ffmpeg itself, two seconds each.
    const scene = (word, i, bg, fg) => { const f = join(dir, `s${i}.mp4`); assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${bg}:s=640x360:d=2,drawtext=text='${word}':fontsize=72:fontcolor=${fg}:x=40:y=140`, '-pix_fmt', 'yuv420p', '-y', f]).status, 0); return f; };
    const a = scene('Invoices 42', 0, 'white', 'black'), b = scene('Priority 39', 1, 'black', 'white');
    writeFileSync(join(dir, 'list.txt'), `file '${a}'\nfile '${b}'\n`);
    const video = join(dir, 'ref.mp4');
    assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-c', 'copy', '-y', video]).status, 0);
    const scenes = videoScenes(video, join(dir, 'frames'));
    assert.equal(scenes.length, 2, JSON.stringify(scenes));
    assert.match(scenes[0].text, /Invoices/);
    assert.match(scenes[1].text, /Priority/);
    assert.ok(readFileSync(scenes[1].frame).length > 0);
    assert.ok(scenes[1].at >= 1.5 && scenes[1].at <= 2.5, String(scenes[1].at));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
