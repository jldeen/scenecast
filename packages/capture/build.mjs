// Builds the recorder for the browser, from one source (driver.js, recorder.js, flows/*, the in-page code):
//   agent.js     for playwright-chrome's browser_run_code_unsafe or a local Playwright page (no require or fs there)
//   extension/   the MV3 recorder extension for Edge and Chrome (chrome.debugger; load it unpacked)
//   node recorder/build.mjs [outDir] [--port 47621]               → <outDir>/agent.js
//   node recorder/build.mjs --extension [outDir] [--port 47621]   → <outDir> (an unpacked extension)
// playwright-chrome only reads files inside the session workspace: pass that folder as outDir and run
// <outDir>/agent.js. The receiver must listen on the same port (the extension's popup can change it later).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fencePort, fencePath } from '@stuntdouble/core/lib/test-fence.mjs';
import { CONTROL_NAME_SRC } from './page-naming.mjs';
import { staleOn } from '@stuntdouble/core/lib/stale.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = f => readFileSync(join(here, f), 'utf8');
const strip = s => s.replace(/^\/\/.*\n/gm, '');
const VERSION = JSON.parse(read('package.json')).version;

// The recorder itself: what both builds run, given page0, RX and (in the extension) EXPOSE_SHADOW.
export function core() {
  return `const SER = ${JSON.stringify(read('serialize.js'))};
const HOVER_PAGE = ${JSON.stringify(strip(read('hover-page.js')))};
const REC_PAGE = ${JSON.stringify(strip(read('recorder-page.js')))};
const STALE_PAGE = ${JSON.stringify('(' + staleOn.toString() + ')(document)')};
const OUTLINE_PAGE = ${JSON.stringify(strip(read('outline-page.js')).replace('/*CONTROL_NAME*/', CONTROL_NAME_SRC))};
${read('driver.js')}
const SIDE_HOVERS = async (ARGS) => {
${read('flows/hover-audit.js')}
};
const SIDE_CLICKS = async (ARGS) => {
${read('flows/click-audit.js')}
};
const SIDE_DRAGS = async (ARGS) => {
${read('flows/drag-audit.js')}
};
const SIDE_LIST = async (ARGS) => {
${read('flows/virtual-list.js')}
};
const PREFLIGHT = async (ARGS) => {
${read('flows/preflight.js')}
};
OPS.preflight = c => PREFLIGHT(c);
${read('recorder.js')}
`;
}

// The agent: the recorder for a Playwright page, as one function (page0) => 'agent started'. browser: what it tells
// the receiver it runs in ('agent', or 'capture' in the capture browser); shadow: the code that hands closed shadow
// roots to the serializer (the capture browser has the DevTools protocol for it, as the extension does).
// extra: code run after the recorder is defined (the capture host adds its own commands to OPS there).
export function agentCode(port, { browser = 'agent', shadow = '', extra = '' } = {}) {
  return `async (page0) => {
const RX = ${JSON.stringify('http://127.0.0.1:' + port)};
const AGENT_ID = '${browser}-' + Math.random().toString(36).slice(2, 10);
const AGENT_QS = async () => '?agent=' + AGENT_ID + '&browser=${browser}&tabs=' + page0.context().pages().length;
${shadow}${core()}
${extra}startLoop();
return 'agent started';
}
`;
}

export function buildAgent(outDir, port) {
  fencePort(port, 'extension'); fencePath(outDir, 'recorder folder');
  const code = agentCode(port);
  new Function('return ' + code);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'agent.js'), code);
  return { file: join(outDir, 'agent.js'), kb: Math.round(code.length / 1024) };
}

export function buildExtension(outDir, port) {
  fencePort(port, 'extension'); fencePath(outDir, 'recorder extension folder');
  const ext = f => readFileSync(join(here, 'extension', f), 'utf8');
  // One classic service worker script: the debugger shim, the recorder, then the glue that starts it.
  const sw = `// Built by scenecast (packages/capture/build.mjs --extension); edit the sources, not this file.
const DEFAULT_PORT = ${+port};
// The version of the code running (the manifest's can be what the browser read when it first loaded the folder).
const RECORDER_VERSION = ${JSON.stringify(VERSION)};
let RX = 'http://127.0.0.1:' + DEFAULT_PORT;
${ext('cdp-page.js')}
const page0 = { context: () => CDPX.ctx, request: CDPX.ctx.request, url: () => '', frames: () => [] };
${ext('shadow.js')}
${core()}
${ext('main.js')}
`;
  new Function(sw);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const manifest = JSON.parse(ext('manifest.json'));
  // Chrome and Edge take one to four numbers: a release candidate's 0.5.0-rc.1 is 0.5.0.1 there, with its full
  // version as the name the extensions page shows (and the one the app compares).
  const [, num, pre] = VERSION.match(/^(\d+(?:\.\d+){0,2})(?:-\D*(\d+))?/) || [, VERSION];
  manifest.version = pre ? `${num}.${pre}` : num;
  if (manifest.version !== VERSION) manifest.version_name = VERSION;
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(outDir, 'sw.js'), sw);
  for (const f of ['popup.html', 'popup.js', 'icon.png']) copyFileSync(join(here, 'extension', f), join(outDir, f));
  return { dir: outDir, kb: Math.round(sw.length / 1024) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const port = +(args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.REPLICA_RX_PORT || 47621);
  const pos = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port');
  if (args.includes('--extension')) {
    const r = buildExtension(resolve(pos || join(here, 'dist', 'extension')), port);
    console.log(`${r.dir} (${r.kb} KB, receiver ${port})`);
    console.log('Load it once: edge://extensions or chrome://extensions → Developer mode on → Load unpacked → this folder.');
  } else {
    const r = buildAgent(resolve(pos || join(here, 'dist')), port);
    console.log(`${r.file} ${r.kb} KB (receiver ${port})`);
  }
}
