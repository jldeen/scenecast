import { test } from 'node:test';
import { at } from './at.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { parseProcs, judgeBrowser, preflight, checkReset } from './preflight.mjs';

test('main browser processes on the Mac, with their flags; helpers left out', () => {
  const ps = [
    '  501 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --profile-directory=Profile 10',
    '  502 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer) --type=renderer',
    '  503 /Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9222 --user-data-dir=/tmp/edge',
  ].join('\n');
  assert.deepEqual(parseProcs(ps, 'darwin'), [
    { pid: 501, browser: 'chrome', userDataDir: null, profile: 'Profile 10', debugPort: null },
    { pid: 503, browser: 'edge', userDataDir: '/tmp/edge', profile: null, debugPort: 9222 },
  ]);
});

test('main browser processes on Windows, quoted paths and flags', () => {
  const ps = [
    '7100 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --profile-directory="Profile 1" --remote-debugging-port=9333',
    '7101 "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=gpu-process',
    '7200 "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="C:\\Users\\j\\AppData\\Local\\Google\\Chrome\\User Data"',
    '7300 "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--profile-directory=Profile 3" --user-data-dir=C:\\t\\ud "--other=1"',
  ].join('\r\n');
  assert.deepEqual(parseProcs(ps, 'win32'), [
    { pid: 7100, browser: 'edge', userDataDir: null, profile: 'Profile 1', debugPort: 9333 },
    { pid: 7200, browser: 'chrome', userDataDir: 'C:\\Users\\j\\AppData\\Local\\Google\\Chrome\\User Data', profile: null, debugPort: null },
    { pid: 7300, browser: 'chrome', userDataDir: 'C:\\t\\ud', profile: 'Profile 3', debugPort: null },
  ]);
});

test('a running browser is judged, never restarted: same user data folder, debugging port when needed', () => {
  const procs = [{ pid: 1, browser: 'edge', userDataDir: null, debugPort: null }];
  const want = { browser: 'edge', userDataDir: '/d', defaultDir: '/d' };
  assert.deepEqual(judgeBrowser(procs, want), { running: true, pid: 1, debugPort: null, needsPort: false });
  assert.equal(judgeBrowser(procs, { ...want, debugPort: 9222 }).needsPort, true);
  assert.equal(judgeBrowser(procs, { ...want, userDataDir: '/other' }).running, false);
  assert.equal(judgeBrowser(procs, { ...want, browser: 'chrome' }).running, false);
});

test('a receiver slow to answer is the one running: not started again', async () => {
  // Answers its ping in 1.2 s (a loaded machine): longer than the first ping waits.
  const srv = createServer((req, res) => setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, raw: '/slow', agent: { polling: false, secsAgo: null } })); }, 1200));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, stop = new Error('stop');
  let got = null;
  try {
    await preflight({ dir: '.', cfg: { receiverPort: port, recorder: 'extension', chrome: {}, apps: [] } }, { onItem: r => { if (r.id === 'receiver') { got = r; throw stop; } } }).catch(e => { if (e !== stop) throw e; });
  } finally { srv.close(); }
  assert.equal(got.status, 'ok', JSON.stringify(got));
  assert.match(got.detail, /\/slow/);
});

test('profiles: the open one with the recorder is picked, by its name; the demo\'s own choice wins; plain-words advice', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { browserProfiles, pickProfile } = await import('./profiles.mjs');
  const { recorderAdvice } = await import('./preflight.mjs');
  const root = mkdtempSync(join(tmpdir(), 'sc-profiles-'));
  const ext = join(root, 'Recorder Extension');
  mkdirSync(ext);
  for (const d of ['Default', 'Profile 10', 'Profile 3']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'Local State'), JSON.stringify({ profile: { last_used: 'Default', last_active_profiles: ['Profile 10'], info_cache: { Default: { name: 'Person 1' }, 'Profile 10': { name: 'Work', user_name: 'j@example.com' }, 'Profile 3': { name: 'Home' } } } }));
  writeFileSync(join(root, 'Profile 10', 'Secure Preferences'), JSON.stringify({ extensions: { settings: { abc: { path: ext, location: 4, disable_reasons: [] } } } }));
  writeFileSync(join(root, 'Profile 10', 'Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true } } }));
  writeFileSync(join(root, 'Profile 3', 'Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: false } } }));
  const procs = [{ pid: 9, browser: 'chrome', userDataDir: root, profile: null, debugPort: null }];
  const info = await browserProfiles({ browser: 'chrome', userDataDir: root, procs, extDirs: [ext], pictures: false });
  const by = d => info.profiles.find(p => p.dir === d);
  assert.equal(by('Profile 10').name, 'Work');
  assert.ok(info.running && by('Profile 10').open && by('Profile 10').extension.enabled);
  assert.equal(by('Default').extension.id, null);
  assert.equal(info.picked, 'Profile 10');
  assert.equal(pickProfile(info.profiles, 'Profile 3'), 'Profile 3');
  assert.equal(pickProfile([], null), 'Default');
  assert.match(recorderAdvice({ info, profile: 'Profile 3', browser: 'chrome', extDir: ext }), /in Chrome profile "Work", but this demo uses "Home"/);
  const off = { ...info, profiles: info.profiles.map(p => p.dir === 'Profile 10' ? { ...p, extension: { ...p.extension, devMode: false } } : p) };
  assert.match(recorderAdvice({ info: off, profile: 'Profile 10', browser: 'chrome', extDir: ext }), /Developer mode is off/);
  const none = { ...info, profiles: info.profiles.map(p => ({ ...p, extension: { id: null } })) };
  assert.match(recorderAdvice({ info: none, profile: 'Default', browser: 'chrome', extDir: ext, other: { browser: 'edge', profiles: [{ extension: { id: 'x' } }] } }), /in Edge, but this demo records in Chrome/);
  assert.match(recorderAdvice({ info: none, profile: 'Default', browser: 'chrome', extDir: ext }), /Click Install recorder/);
});

test('a "Default" profile from the old template means the one that\'s open; a picked one is kept', async () => {
  const { chosenProfile } = await import('@stuntdouble/player/launch.mjs');
  assert.equal(chosenProfile({ profile: 'Default' }), null);
  assert.equal(chosenProfile({ profile: 'Default', profilePicked: true }), 'Default');
  assert.equal(chosenProfile({ profile: 'Profile 10' }), 'Profile 10');
  assert.equal(chosenProfile({}), null);
});

test('check and fix: a tab elsewhere in its app goes back to the app\'s address (no start rule)', async () => {
  // Nov 20: the second take started in the last take's Copilot chat, and the admin center on All agents.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(at('capture', 'flows/preflight.js'), 'utf8');
  const atUrl = new Function(/function atUrl[\s\S]*?\n}\n/.exec(src)[0] + 'return atUrl;')();
  assert.equal(atUrl('https://copilot.cloud.microsoft/cowork/?x#/task/1', 'https://copilot.cloud.microsoft/home'), false);
  assert.equal(atUrl('https://copilot.cloud.microsoft/home?tab=1', 'https://copilot.cloud.microsoft/home'), true);
  assert.equal(atUrl('https://admin.cloud.microsoft/#/agents/all', 'https://admin.cloud.microsoft/?#/agents/tools/all/plugins'), false);
  assert.equal(atUrl('https://admin.cloud.microsoft/#/agents/tools/all/plugins', 'https://admin.cloud.microsoft/?#/agents/tools/all/plugins'), true);
  assert.equal(atUrl('https://teams.cloud.microsoft/v2/?a=1', 'https://teams.cloud.microsoft/'), true);
});

test('reset: the demo\'s check; when it fails, its reset runs and the check again; never without fix', async () => {
  const P = { reset: 'capture/reset-check.js', resetFix: 'capture/reset.js' };
  const runs = [];
  const fake = answers => async (file, s) => { runs.push(file); return answers.shift(); };
  assert.deepEqual(await checkReset(P, fake([{ ok: true, detail: 'switches off' }]), true), { status: 'ok', detail: 'switches off' });
  runs.length = 0;
  const fixed = await checkReset(P, fake([{ ok: false, detail: 'Autopilot is on' }, { done: 1 }, { ok: true }]), true);
  assert.equal(fixed.status, 'fixed');
  assert.deepEqual(runs, [P.reset, P.resetFix, P.reset]);
  runs.length = 0;
  const asked = await checkReset(P, fake([{ ok: false, detail: 'Autopilot is on' }]), false);
  assert.equal(asked.status, 'fail'); assert.match(asked.detail, /Autopilot is on: Fix runs capture\/reset\.js/);
  assert.deepEqual(runs, [P.reset]);
  const still = await checkReset(P, fake([{ ok: false }, { error: 'timeout' }, { ok: false, detail: 'pane open' }]), true);
  assert.equal(still.status, 'fail'); assert.match(still.detail, /capture\/reset\.js ran \(timeout\).*pane open.*by hand/);
  const none = await checkReset({ reset: 'r.js' }, fake([{ ok: false }]), true);
  assert.match(none.detail, /run the demo's reset/);
});

test('os: the demo\'s computer, else just said; a US layout\'s dead ⌥N is a note, not a failure', async () => {
  const { judgeOs } = await import('./preflight-setup.mjs');
  assert.deepEqual(judgeOs('windows', 'darwin', 'com.apple.keylayout.US'), { status: 'fail', detail: 'this demo is made on Windows, and this is macOS: record it on a Windows PC' });
  const us = judgeOs('macos', 'darwin', 'com.apple.keylayout.US');
  assert.equal(us.status, 'ok'); assert.match(us.detail, /^macOS, keyboard US: ⌥N is a dead key/);
  assert.deepEqual(judgeOs(undefined, 'darwin', 'com.apple.keylayout.German'), { status: 'ok', detail: 'macOS, keyboard German' });
  assert.deepEqual(judgeOs(undefined, 'win32', ''), { status: 'ok', detail: 'Windows' });
});

test('azure: the declared user and subscription, and the exact command when they don\'t match (never run)', async () => {
  const { judgeAzure } = await import('./preflight-setup.mjs');
  const account = { name: 'Contoso Dev', id: '1111', user: { name: 'jessica@contoso.com' } };
  assert.equal(judgeAzure({ user: 'Jessica@contoso.com', subscription: '1111' }, { account }).status, 'ok');
  assert.equal(judgeAzure({ subscription: 'contoso dev' }, { account }).status, 'ok');
  assert.equal(judgeAzure({ subscription: 'Contoso Demo' }, { account }).detail, 'the Azure CLI is on subscription "Contoso Dev" (1111); this demo needs "Contoso Demo": run az account set --subscription "Contoso Demo"');
  assert.match(judgeAzure({ user: 'demo@fabrikam.com' }, { account }).detail, /signed in as jessica@contoso\.com; this demo needs demo@fabrikam\.com: run az login/);
  assert.match(judgeAzure({ user: 'x' }, { missing: true }).detail, /isn't installed/);
  assert.equal(judgeAzure({ user: 'x' }, { error: "ERROR: Please run 'az login' to setup account." }).detail, "the Azure CLI isn't signed in: run az login");
});

test('ports: the demo\'s, its receiver\'s and each live app\'s; a holder is named unless it\'s this demo\'s', async () => {
  const { demoPorts, parseLsof, parseHolders, judgePorts } = await import('./preflight-setup.mjs');
  const cfg = { port: 4620, receiverPort: 47621, liveApps: { chat: { port: 4731, ports: [4732] } } };
  assert.deepEqual(demoPorts(cfg).map(n => n.port), [4620, 47621, 4731, 4732]);
  assert.deepEqual(demoPorts(cfg, { receiver: false }).map(n => n.port), [4620, 4731, 4732]);
  assert.deepEqual(parseLsof('p501\nf12\nn*:4731\nf13\nn[::1]:4731\np502\nf5\nn127.0.0.1:4732\n'), { 4731: 501, 4732: 502 });
  assert.deepEqual(parseHolders('4731 7100 "C:\\node.exe" C:\\demos\\d1\\backend.mjs 4731\r\n4732 7200 python  -m http.server\r\n'), { 4731: { pid: 7100, command: '"C:\\node.exe" C:\\demos\\d1\\backend.mjs 4731' }, 4732: { pid: 7200, command: 'python  -m http.server' } });
  const needs = demoPorts(cfg);
  assert.equal(judgePorts(needs, [], {}, '/d1').status, 'ok');
  assert.equal(judgePorts(needs, [4731], { 4731: { pid: 9, command: 'node /D1/backend.mjs' } }, '/d1').status, 'ok');
  assert.equal(judgePorts(needs, [4731], { 4731: { pid: 9, command: 'node stunt serve --demo /d10' } }, '/d1').status, 'fail');
  const held = judgePorts(needs, [4732, 4620], { 4732: { pid: 9, command: 'python -m http.server' } }, '/d1');
  assert.equal(held.status, 'fail');
  assert.equal(held.detail, '4620 (the replica) is in use (couldn\u2019t tell by what); 4732 (live app chat) is in use by pid 9 (python -m http.server): quit it, or give the demo another port in demo.json');
});

test('live apps: the command\'s files, the declared env keys (environment or .env), a stale lock file', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { judgeLiveApp } = await import('./preflight-setup.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'sc-live-'));
  mkdirSync(join(dir, 'replay'));
  writeFileSync(join(dir, 'backend.mjs'), '');
  const a = { command: ['backend.mjs', '{port}', '--speed=2', '{dir}/replay/rec.jsonl', 'http://x/y', '@azure/static-web-apps-cli', 'mcr.microsoft.com/azure-sql-edge'], port: 4731, env: ['FOUNDRY_PROJECT_ENDPOINT'], lockFile: 'replay/app.pid' };
  assert.match(judgeLiveApp('chat', a, dir, {}).detail, /file .*rec\.jsonl isn't there: put it back, or fix liveApps\.chat\.command/);
  writeFileSync(join(dir, 'replay', 'rec.jsonl'), '');
  assert.match(judgeLiveApp('chat', a, dir, {}).detail, /^FOUNDRY_PROJECT_ENDPOINT not set: add it to .*\.env/);
  assert.equal(judgeLiveApp('chat', a, dir, { FOUNDRY_PROJECT_ENDPOINT: 'https://e' }).status, 'ok');
  writeFileSync(join(dir, '.env'), '# keys\nFOUNDRY_PROJECT_ENDPOINT=https://e\nEMPTY=\n');
  assert.equal(judgeLiveApp('chat', a, dir, {}).status, 'ok');
  assert.match(judgeLiveApp('chat', { ...a, env: ['EMPTY'] }, dir, {}).detail, /^EMPTY not set/);
  writeFileSync(join(dir, 'replay', 'app.pid'), '4242\n');
  assert.match(judgeLiveApp('chat', a, dir, {}, () => false).detail, /app\.pid is left from a run that ended \(pid 4242 isn't running\): delete it$/);
  assert.equal(judgeLiveApp('chat', a, dir, {}, () => true).status, 'ok');
});
