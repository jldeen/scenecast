// Architecture B (experiment): the build's credential rule over a replica folder, before anything is served.
// The patterns and the neutral replacement are the build's own (capture/process.mjs scrub, lib/redact.mjs neutral):
// JWTs and two-part signed tokens, signed-URL parameters and bearer tokens become neutral text of the same shape. Then
// the build's leak check: any JWT, bearer token or script left fails it.
import { neutral, isNeutral } from '@stuntdouble/core/lib/redact.mjs';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]{8,})?/g;
const SECRET_PARAMS = /([?&;](?:access_token|id_token|token|sig|signature|code|skypetoken|authorization|auth|session_state|client_info|sv|se|sp|spr|srt|ss|st|skoid|sktid|skt|ske|sks|skv)=)[^&"'\s<>]*/gi;
const neutralOr = v => { const n = neutral(v); return isNeutral(n) ? n : ''; };
const neutralValue = v => { const head = /^[A-Za-z0-9%._~+/=-]*/.exec(v)[0]; return neutralOr(head) + (v.length > head.length ? neutral(v.slice(head.length)) : ''); };
export const scrub = s => s.replace(JWT, m => neutralOr(m)).replace(SECRET_PARAMS, (m, k) => k + (m.length > k.length ? neutralValue(m.slice(k.length)) : '')).replace(/(Bearer\s+)([A-Za-z0-9._~+/-]{20,})/g, (m, b, v) => b + neutralOr(v));

const TEXT = new Set(['.html', '.css', '.json', '.svg', '.js']);
// Every text file under dir scrubbed in place (the player's own files are left alone); → { files, changed, leaks }.
export function scrubTree(dir, { skip = ['player.js', 'rrweb.js', 'index.html', 'replay.js'] } = {}) {
  const out = { files: 0, changed: 0, leaks: [] };
  const walk = d => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!TEXT.has(extname(f).toLowerCase()) || skip.includes(f)) continue;
      const t = readFileSync(p, 'utf8'), s = scrub(t);
      out.files++;
      if (s !== t) { writeFileSync(p, s); out.changed++; }
      JWT.lastIndex = 0;
      const rel = relative(dir, p);
      if (JWT.test(s)) out.leaks.push(rel + ' jwt');
      JWT.lastIndex = 0;
      if (/Bearer\s+[A-Za-z0-9._-]{20,}/.test(s)) out.leaks.push(rel + ' bearer');
      if (/\.(html|svg)$/.test(f) && /<script/i.test(s)) out.leaks.push(rel + ' script');
    }
  };
  walk(dir);
  return out;
}
