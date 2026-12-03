// Serves a GitHub Copilot app extension canvas as a plain local web page, so a capture browser can record it.
// In the Copilot app, extension canvases are native desktop webviews: the app's browser window only shows "Extension
// canvases require the desktop app", so a recording of the window has an empty canvas pane. This loads the
// extension's own code with a stand-in for the app's SDK (no Copilot session is joined, no action is run), opens the
// canvas the way the app does (its open(ctx) with the session and instance ids), and prints the page's URL. The
// canvas restores what it persisted for that session and instance, so the page shows the run as it ended.
//   node extension-canvas-host.mjs <extension.mjs> --canvas <id> --session <session id> --instance <instance id>
//        [--input '<json>'] [--action <read-only action>] [--out <file for {url}>]
// Run it from the repository the session worked in: canvases find their agents and settings from the working folder.
import { register } from 'node:module';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const EXT = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : null;
if (!EXT || !opt('session') || !opt('instance')) {
  console.error('usage: node extension-canvas-host.mjs <extension.mjs> --canvas <id> --session <id> --instance <id> [--input <json>] [--out <file>]');
  process.exit(2);
}

// The SDK the app gives extensions, reduced to what opening a canvas needs. joinSession records the canvases and
// returns a session that has an id and does nothing else.
const SDK = `
export class CanvasError extends Error {}
export const createCanvas = def => def;
export const joinSession = async options => { globalThis.__canvasHost.options = options; return globalThis.__canvasHost.session; };
`;
globalThis.__canvasHost = { options: null, session: { sessionId: opt('session'), on() {}, off() {}, log() {}, send: async () => {}, sendAndWait: async () => {} } };
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === '@github/copilot-sdk/extension' || spec === '@github/copilot-sdk') return { url: 'data:text/javascript,' + ${JSON.stringify(encodeURIComponent(SDK))}, shortCircuit: true };
  return next(spec, ctx);
}`));

process.env.SESSION_ID ||= opt('session');
await import(pathToFileURL(EXT).href);
const canvases = (globalThis.__canvasHost.options && globalThis.__canvasHost.options.canvases) || [];
const canvas = opt('canvas') ? canvases.find(c => c.id === opt('canvas')) : canvases[0];
if (!canvas || typeof canvas.open !== 'function') { console.error(`no canvas ${opt('canvas') || ''} in ${EXT} (has: ${canvases.map(c => c.id).join(', ') || 'none'})`); process.exit(1); }
const opened = await canvas.open({ sessionId: opt('session'), instanceId: opt('instance'), input: JSON.parse(opt('input') || '{}') });
// --action <name>: run one of the canvas's own actions after it opens, the way the app's agent would (only ones the
// caller knows are read-only, such as a readiness check; repeatable).
for (let i = 0; i < args.length; i++) if (args[i] === '--action') {
  const name = args[i + 1], action = (canvas.actions || []).find(a => a.name === name);
  if (!action) { console.error(`no action ${name} on ${canvas.id}`); process.exit(1); }
  await action.handler({ sessionId: opt('session'), instanceId: opt('instance') }, {});
}
const out = { canvas: canvas.id, title: opened.title, status: opened.status, url: opened.url };
console.log(JSON.stringify(out));
if (opt('out')) writeFileSync(opt('out'), JSON.stringify(out, null, 1));
// Keep serving until stopped.
setInterval(() => {}, 1 << 30);
