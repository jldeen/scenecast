// Preflight's machine items: what the demo needs from this computer outside the browser. Each says what's wrong and
// the one fix; none changes anything.
//   os      macOS or Windows (preflight.os when the demo says); on a Mac, whether ⌥N is a dead key (said, never a failure)
//   azure   preflight.azure { user, subscription }: the Azure CLI signed in as that user, on that subscription
//   ports   the demo's port, the receiver's, and each live app's (port, and ports): free, or held by this demo
//   live    each liveApps entry: its command's files, its declared env keys (environment or .env), a stale lockFile
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

const OS = { darwin: 'macOS', win32: 'Windows' };
const WANT = { macos: 'darwin', windows: 'win32' };
const run = (cmd, args, opts = {}) => new Promise(res => execFile(cmd, args, { timeout: 20000, maxBuffer: 1 << 24, windowsHide: true, ...opts }, (e, so, se) => res({ e, out: String(so || ''), err: String(se || '') })));

export function judgeOs(want, platform, layout) {
  const w = WANT[String(want || '').toLowerCase()];
  const have = OS[platform] || platform;
  if (w && w !== platform) return { status: 'fail', detail: `this demo is made on ${OS[w]}, and this is ${have}: record it on ${w === 'darwin' ? 'a Mac' : 'a Windows PC'}` };
  const name = layout ? String(layout).replace(/^com\.apple\.keylayout\./, '') : '';
  const dead = platform === 'darwin' && /^com\.apple\.keylayout\.(US|ABC)/.test(layout || '');
  return { status: 'ok', detail: `${have}${name ? `, keyboard ${name}` : ''}${dead ? ': ⌥N is a dead key here (it types ˜ in a text box); the player takes ⌥N first, so nothing to change' : ''}` };
}
export async function osItem(want) {
  const layout = process.platform === 'darwin' ? (await run('defaults', ['read', 'com.apple.HIToolbox', 'AppleCurrentKeyboardLayoutInputSourceID'], { timeout: 5000 })).out.trim() : '';
  return judgeOs(want, process.platform, layout);
}

// r: what `az account show` gave: { missing } (no az), { error } (its words), or { account } (its JSON).
export function judgeAzure(want, r) {
  if (r.missing) return { status: 'fail', detail: "the Azure CLI (az) isn't installed: install it, then run az login" };
  if (r.error) return { status: 'fail', detail: /az login/.test(r.error) ? "the Azure CLI isn't signed in: run az login" : `az account show didn't work (${r.error.split('\n')[0].slice(0, 200)}): run az login` };
  const a = r.account, user = (a.user && a.user.name) || '?';
  const same = (x, y) => String(x).toLowerCase() === String(y).toLowerCase();
  if (want.user && !same(user, want.user)) return { status: 'fail', detail: `the Azure CLI is signed in as ${user}; this demo needs ${want.user}: run az login, and sign in as ${want.user}` };
  if (want.subscription && !same(a.name, want.subscription) && !same(a.id, want.subscription)) return { status: 'fail', detail: `the Azure CLI is on subscription "${a.name}" (${a.id}); this demo needs "${want.subscription}": run az account set --subscription "${want.subscription}"` };
  return { status: 'ok', detail: `${user}, subscription "${a.name}"` };
}
export async function azureItem(want) {
  // az is az.cmd on Windows: it runs through the shell (the arguments are fixed). On a Mac, an app opened from the Dock
  // has launchd's PATH, without Homebrew's folders where az is.
  const opts = process.platform === 'win32' ? { shell: true } : { env: { ...process.env, PATH: `${process.env.PATH || ''}:/opt/homebrew/bin:/usr/local/bin` } };
  const r = await run('az', ['account', 'show', '-o', 'json'], opts);
  if (r.e && (r.e.code === 'ENOENT' || /is not recognized/.test(r.err))) return judgeAzure(want, { missing: true });
  if (r.e) return judgeAzure(want, { error: r.err.trim() || String(r.e.message) });
  return judgeAzure(want, { account: JSON.parse(r.out) });
}

// Every port the demo needs, and what for.
export function demoPorts(cfg, { receiver = true } = {}) {
  const out = [{ port: cfg.port, what: 'the replica' }];
  if (receiver) out.push({ port: cfg.receiverPort, what: 'the receiver' });
  for (const [id, a] of Object.entries(cfg.liveApps || {})) for (const p of [a.port, ...(a.ports || [])]) out.push({ port: p, what: `live app ${id}` });
  return out.filter(x => x.port);
}
// `lsof -nP -iTCP -sTCP:LISTEN -Fpn` (macOS): { port: pid }.
export function parseLsof(out) {
  const by = {}; let pid = null;
  for (const l of out.split('\n')) {
    if (l[0] === 'p') pid = +l.slice(1);
    else if (l[0] === 'n') { const m = /:(\d+)$/.exec(l); if (m && !by[m[1]]) by[m[1]] = pid; }
  }
  return by;
}
// Lines of "<port> <pid> <command line>" (the PowerShell below on Windows; lsof and ps on a Mac): { port: { pid, command } }.
export function parseHolders(out) {
  const by = {};
  for (const l of out.split(/\r?\n/)) { const m = /^\s*(\d+)\s+(\d+)\s*(.*)$/.exec(l); if (m && !by[m[1]]) by[m[1]] = { pid: +m[2], command: m[3].trim() }; }
  return by;
}
async function holders(ports) {
  if (process.platform === 'win32') {
    const ps = `Get-NetTCPConnection -State Listen -LocalPort ${ports.join(',')} -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; "$($_.LocalPort) $($_.OwningProcess) $($p.CommandLine)" }`;
    return parseHolders((await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps])).out);
  }
  const pids = parseLsof((await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])).out);
  const want = ports.filter(p => pids[p]);
  if (!want.length) return {};
  const ps = (await run('ps', ['-ww', '-o', 'pid=,args=', '-p', [...new Set(want.map(p => pids[p]))].join(',')])).out;
  const cmd = Object.fromEntries(ps.split('\n').map(l => /^\s*(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
  return parseHolders(want.map(p => `${p} ${pids[p]} ${cmd[pids[p]] || ''}`).join('\n'));
}
// needs: demoPorts; busy: the ports something listens on; held: { port: { pid, command } }. A holder whose command
// names the demo's folder is this demo's own (its receiver, replica or live app's backend).
export function judgePorts(needs, busy, held, dir) {
  // The folder's path followed by a separator, quote, space or the end: d1 isn't d10.
  const at = String(dir).toLowerCase().replace(/[\\/]+$/, '');
  const ours = h => h && h.command.toLowerCase().split(at).slice(1).some(rest => /^([\\/"'\s]|$)/.test(rest));
  const bad = needs.filter(n => busy.includes(n.port) && !ours(held[n.port]));
  if (!bad.length) return { status: 'ok', detail: needs.map(n => `${n.port} (${n.what})`).join(', ') + ': free or this demo\u2019s' };
  return { status: 'fail', detail: bad.map(n => { const h = held[n.port]; return `${n.port} (${n.what}) is in use ${h ? `by pid ${h.pid} (${h.command.slice(0, 160)})` : '(couldn\u2019t tell by what)'}`; }).join('; ') + ': quit it, or give the demo another port in demo.json' };
}
export async function portsItem(demo, { receiver, listening }) {
  const needs = demoPorts(demo.cfg, { receiver });
  const busy = [];
  for (const n of needs) if (await listening(n.port)) busy.push(n.port);
  return judgePorts(needs, busy, busy.length ? await holders(busy) : {}, demo.dir);
}

// A live app's command, its arguments filled in as the player fills them ({port}, {dir}, ~/), and which are files: its
// script (a .js or .mjs, or a path), and any argument that's a path for sure (absolute, or ./ or ../).
function liveFiles(a, dir) {
  const fill = s => String(s).replaceAll('{port}', String(a.port)).replaceAll('{dir}', dir).replace(/^~(?=[\\/]|$)/, homedir());
  return (a.command || []).map(fill).filter((s, i) => isAbsolute(s) || /^\.\.?[\\/]/.test(s) || (i === 0 && /\.m?js$/.test(s)))
    .map(s => isAbsolute(s) ? s : join(dir, s));
}
const readEnv = f => { try { return Object.fromEntries(readFileSync(f, 'utf8').split(/\r?\n/).map(l => /^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(.*)$/.exec(l)).filter(m => m && m[2].trim() !== '').map(m => [m[1], m[2]])); } catch (e) { return {}; } };
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function judgeLiveApp(id, a, dir, env = process.env, alive = pidAlive) {
  const files = liveFiles(a, dir);
  const gone = files.filter(f => !existsSync(f));
  if (gone.length) return { status: 'fail', detail: `its command's file ${gone[0]} isn't there: put it back, or fix liveApps.${id}.command in demo.json` };
  const envFiles = [...new Set([join(dir, '.env'), ...(files[0] ? [join(dirname(files[0]), '.env')] : [])])];
  const known = Object.assign({}, ...envFiles.map(readEnv));
  const unset = (a.env || []).filter(k => !env[k] && !known[k]);
  if (unset.length) return { status: 'fail', detail: `${unset.join(', ')} not set: add ${unset.length > 1 ? 'them' : 'it'} to ${envFiles[envFiles.length - 1]}, or set ${unset.length > 1 ? 'them' : 'it'} before starting Scenecast` };
  if (a.lockFile) {
    const f = isAbsolute(a.lockFile) ? a.lockFile : join(dir, a.lockFile);
    if (existsSync(f)) {
      const pid = parseInt(readFileSync(f, 'utf8'), 10);
      if (!pid || !alive(pid)) return { status: 'fail', detail: `${f} is left from a run that ended${pid ? ` (pid ${pid} isn't running)` : ''}: delete it` };
    }
  }
  return { status: 'ok', detail: `${files.length ? `${files.length} file${files.length > 1 ? 's' : ''} there` : 'command set'}${(a.env || []).length ? `, ${a.env.join(', ')} set` : ''}` };
}
