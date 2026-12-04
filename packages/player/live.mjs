// Live apps (demo.json liveApps): an app the replica shows by running its real frontend against a local backend the
// demo brings (a replay of a recording, say), instead of captured screens. The player starts each backend, shows it
// in the app's frame, and steps it with ⌥N/⌥P through the frame's step agent (app/live-agent.js).
//   "liveApps": { "<app id>": { "command": ["backend.mjs", "{port}", "..."], "port": 4731,
//                               "path": "/?ws_port={port}", "steps": "<app>-steps.json" } }
// command[0] ending .mjs/.js runs with this node. In every argument {port} is the port and {dir} the demo folder,
// ~/ is the home folder, and a relative path that exists in the demo folder is made absolute. The backend gets
// SCENECAST_LIVE_AGENT (the agent's file, for it to load first in its page) and REPLICA_EXIT_WITH_PARENT=1.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, isAbsolute, dirname } from 'node:path';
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

const listening = port => new Promise(res => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });

export function startLive(demo, log = console) {
  const apps = Object.entries(demo.cfg.liveApps || {});
  const kids = [];
  const ready = new Map();
  for (const [id, cfg] of apps) {
    let argv;
    try { argv = liveCommand(cfg, demo.dir); } catch (e) { log.error(`live app ${id}: ${e.message}`); continue; }
    const kid = spawn(argv[0], argv.slice(1), { cwd: demo.dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SCENECAST_LIVE_AGENT: AGENT, REPLICA_EXIT_WITH_PARENT: '1' } });
    kid.stdout.on('data', d => process.stdout.write(`[${id}] ${d}`));
    kid.stderr.on('data', d => process.stderr.write(`[${id}] ${d}`));
    kid.on('error', e => log.error(`live app ${id}: its backend didn't start (${e.message})`));
    kid.on('exit', code => { if (!stopping) log.error(`live app ${id}: its backend stopped (${code})`); });
    kids.push(kid);
    ready.set(id, (async () => { for (let i = 0; i < 200; i++) { if (await listening(cfg.port)) return true; await new Promise(r => setTimeout(r, 50)); } return false; })());
  }
  let stopping = false;
  const stop = () => { stopping = true; for (const k of kids) { try { k.kill(); } catch (e) {} } };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { stop(); process.exit(0); });
  return {
    count: apps.length,
    stop,
    // What the shell needs: each live app's address and steps (read again each time, so an edit shows on reload).
    async info() {
      const out = {};
      for (const [id, cfg] of apps) out[id] = { url: liveUrl(cfg), ready: await ready.get(id), steps: readSteps(cfg, demo.dir) };
      return out;
    },
  };
}
