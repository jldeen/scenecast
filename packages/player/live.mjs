// Live apps (demo.json liveApps): an app the replica shows by running its real frontend against a local backend the
// demo brings (a replay of a recording, say), instead of captured screens. The player starts each backend, shows it
// in the app's frame, and steps it with ⌥N/⌥P through the frame's step agent (app/live-agent.js).
//   "liveApps": { "<app id>": { "command": ["backend.mjs", "{port}", "..."], "port": 4731,
//                               "path": "/?ws_port={port}", "steps": "<app>-steps.json" } }
// command[0] ending .mjs/.js runs with this node. In every argument {port} is the port and {dir} the demo folder,
// ~/ is the home folder, and a relative path that exists in the demo folder is made absolute. The backend gets
// SCENECAST_LIVE_AGENT (the agent's file, for it to load first in its page) and REPLICA_EXIT_WITH_PARENT=1.
// A live app's data in the demo folder (its recording, its steps) is secret-scanned before its backend starts: a
// recording of a real app carries what that app sent (tokens in a config frame), and it's added after the build's scan.
// Any finding and the app isn't started; the log names the file, line and rule, never the value.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, isAbsolute, dirname, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { at, has } from '@stuntdouble/core/lib/at.mjs';
import { homedir } from 'node:os';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';

export const AGENT = join(dirname(fileURLToPath(import.meta.url)), 'app', 'live-agent.js');

export function liveCommand(cfg, dir, node = process.execPath) {
  const fill = a => String(a).replaceAll('{port}', String(cfg.port)).replaceAll('{dir}', dir).replace(/^~(?=\/|$)/, homedir());
  const abs = a => !a || a.startsWith('-') || isAbsolute(a) || !existsSync(join(dir, a)) ? a : join(dir, a);
  const argv = (cfg.command || []).map(fill).map(abs);
  if (!argv.length) throw new Error('liveApps: command is empty');
  return /\.(m?js)$/.test(argv[0]) ? [node, ...argv] : argv;
}

export function liveUrl(cfg) { return `http://127.0.0.1:${cfg.port}${String(cfg.path || '/').replaceAll('{port}', String(cfg.port))}`; }

export function readSteps(cfg, dir) {
  if (!cfg.steps) return [];
  const f = isAbsolute(cfg.steps) ? cfg.steps : join(dir, cfg.steps);
  if (!existsSync(f)) return [];
  const v = JSON.parse(readFileSync(f, 'utf8'));
  return Array.isArray(v) ? v : v.steps || [];
}

// The demo folder's files and folders a live app uses: its command's arguments inside the demo folder (a file's whole
// folder, as a recording sits beside its parts) and its steps file. The app's own frontend (outside it) isn't data.
export function liveDataPaths(cfg, dir) {
  const inside = p => { const r = relative(dir, p); return !r.startsWith('..') && !isAbsolute(r); };
  const out = new Set();
  let argv = [];
  try { argv = liveCommand(cfg, dir, 'node'); } catch (e) {}
  // After the node it runs a script with (a program started directly is the backend's own file, in the demo or not).
  for (let a of argv[0] === 'node' ? argv.slice(1) : argv) {
    if (/^-[^=]*=/.test(a)) { a = a.slice(a.indexOf('=') + 1); if (!isAbsolute(a)) a = join(dir, a); }
    if (typeof a !== 'string' || !isAbsolute(a) || !existsSync(a) || !inside(a)) continue;
    const st = statSync(a); out.add(st.isDirectory() ? a : dirname(a) === dir ? a : dirname(a));
  }
  if (cfg.steps) { const f = isAbsolute(cfg.steps) ? cfg.steps : join(dir, cfg.steps); if (existsSync(f) && inside(f)) out.add(f); }
  return [...out];
}
const scanner = has('checks') ? (await import(pathToFileURL(at('checks', 'secrets.mjs')).href)).scan : null;
// A file is scanned alone (not its whole folder: the steps file sits in the demo folder, and the shell asks on every ⌥P),
// and a file's result is kept while the file is unchanged.
const scanned = new Map();
export function liveSecrets(cfg, dir, scan = scanner) {
  if (!scan) return [];
  const found = [];
  for (const p of liveDataPaths(cfg, dir)) {
    const st = statSync(p);
    const key = `${p}\0${st.size}\0${st.mtimeMs}`;
    // Kept for a file only (a folder's time doesn't change when a file in it is edited).
    const keep = scan === scanner && st.isFile();
    const hits = (keep && scanned.get(key)) || scan([p]);
    if (keep) { if (scanned.size > 64) scanned.clear(); scanned.set(key, hits); }
    for (const f of hits)
      found.push({ file: relative(dir, st.isDirectory() ? join(p, f.file) : p).split(sep).join('/'), line: f.line, rule: f.rule });
  }
  return found;
}

const listening = port => new Promise(res => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });

export function startLive(demo, log = console) {
  const apps = Object.entries(demo.cfg.liveApps || {});
  const kids = [];
  const ready = new Map(), down = new Set();
  for (const [id, cfg] of apps) {
    let argv;
    try { argv = liveCommand(cfg, demo.dir); } catch (e) { log.error(`live app ${id}: ${e.message}`); continue; }
    const leaks = liveSecrets(cfg, demo.dir);
    if (leaks.length) {
      log.error(`live app ${id}: not started: the secret scan found ${leaks.length} in its data. Take them out, then start the replica again:\n` + leaks.slice(0, 20).map(f => `  ${f.file}:${f.line} ${f.rule}`).join('\n'));
      ready.set(id, Promise.resolve(false));
      continue;
    }
    // Ready only when the backend it started answers: a port something else already holds isn't this app's, so the
    // backend isn't started, and one that stops isn't ready any more (its captures play).
    ready.set(id, (async () => {
      if (await listening(cfg.port)) { log.error(`live app ${id}: not started: something else is using its port ${cfg.port}`); return false; }
      const kid = spawn(argv[0], argv.slice(1), { cwd: demo.dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SCENECAST_LIVE_AGENT: AGENT, REPLICA_EXIT_WITH_PARENT: '1' } });
      kid.stdout.on('data', d => process.stdout.write(`[${id}] ${d}`));
      kid.stderr.on('data', d => process.stderr.write(`[${id}] ${d}`));
      kid.on('error', e => { down.add(id); log.error(`live app ${id}: its backend didn't start (${e.message})`); });
      kid.on('exit', code => { down.add(id); if (!stopping) log.error(`live app ${id}: its backend stopped (${code})`); });
      kids.push(kid);
      for (let i = 0; i < 200 && !down.has(id); i++) { if (await listening(cfg.port)) return true; await new Promise(r => setTimeout(r, 50)); }
      return false;
    })());
  }
  let stopping = false;
  const stop = () => { stopping = true; for (const k of kids) { try { k.kill(); } catch (e) {} } };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { stop(); process.exit(0); });
  return {
    count: apps.length,
    stop,
    // What the shell needs: each live app's address and steps (read again each time, so an edit shows on reload).
    // Steps only for an app that started, and only while its steps file still passes the secret scan.
    async info() {
      const out = {};
      for (const [id, cfg] of apps) {
        let r = !!(await ready.get(id)) && !down.has(id), steps = [];
        // One app's steps file that can't be read is that app's alone: it plays its captures, the others stay live.
        try { if (r && !liveSecrets({ steps: cfg.steps }, demo.dir).length) steps = readSteps(cfg, demo.dir); }
        catch (e) { r = false; log.error(`live app ${id}: its steps file can't be read (${cfg.steps})`); }
        out[id] = { url: liveUrl(cfg), ready: r, steps };
      }
      return out;
    },
  };
}
