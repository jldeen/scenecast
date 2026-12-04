// Credentials in captured text, made neutral before anything is written: bearer and basic credentials, the values of
// fields named like a credential (authorization, api key, token, secret, password…), known token formats, JWTs,
// signed URL parameters, passwords in URLs and private key blocks. Each value becomes neutral text of the same shape
// (redact.mjs neutral()): natural on screen, never a marker, the same every time, and known again by isNeutral(), so
// a second pass changes nothing and the secret scan (checks/secrets.mjs) passes it.
// Text in, text out: a JSON document stays valid (only letters and digits change), at the escaping depths real recordings have.
// It never logs; `stats` (optional) collects how many values it changed and the text it made. recordMade() keeps the
// text made in a tree's .scrub-made.json, the build's record (stuntdouble-build scrub.rs MADE_FILE): the leak scans pass
// over a credential-shaped value only when its whole value (wholeAt()) is one a scrub recorded making, never a part of one.
// A value already neutral is left only when this scrub made it or `stats.known` (a tree's record) says a scrub did:
// looking neutral proves nothing.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { neutral } from './redact.mjs';

// The last part of a field's name: OPENAI_API_KEY, x-api-key, clientSecret, GITHUB_TOKEN, Authorization.
const FIELD = String.raw`[A-Za-z0-9_.-]{0,64}?(?:authorization|api[-_]?key|access[-_]?key|secret[-_]?key|private[-_]?key|client[-_]?secret|secret|password|passwd|token|credentials?)`;
// "field": "value" in JSON (up to eight levels of escaping, bounded so a long run of backslashes stays linear; an
// escaped character stays part of the value: neutral() keeps the backslash and the character, so a quoted value is
// changed whole up to its closing quote), and the same in an HTML attribute (&quot;). A value with a space is a
// sentence, not a credential.
const Q = String.raw`(?:\\{0,8}"|&quot;)`;
const FIELDS = new RegExp(String.raw`(${Q}(${FIELD})${Q}\s{0,8}:\s{0,8}${Q})((?:Bearer|Basic|Token)\s{1,8})?((?:[^"\\\s&]|&(?!quot;)|\\{1,8}[^"\\\s]){8,})`, 'gi');
// A placeholder someone wrote, not a value: ${API_KEY}, {{token}}, <your-key>, %TOKEN%, ********, or an address.
const PLACEHOLDER = /^(?:\$|\{|<|%|[*xX•]+$|https?:|\/)/;
// A password or secret is one unless it's a plain word (a label: "Password", "Passwort"). Any other credential has a
// digit among its letters, or is long and mixed case ("same-origin" isn't one).
const looksSecret = (v, name) => !PLACEHOLDER.test(v) && v.toLowerCase() !== name.toLowerCase()
  && (/(?:password|passwd|secret)$/i.test(name) ? !/^[A-Za-z][a-z]*$/.test(v)
    : (/[0-9]/.test(v) && /[A-Za-z]/.test(v)) || (v.length >= 20 && /[A-Z]/.test(v) && /[a-z]/.test(v)));
// A word starts here, also right after an escaped line break or tab in JSON text (\nBearer).
const W = String.raw`(?:\b|(?<=\\[nrt]))`;
const SCHEME = [
  new RegExp(String.raw`(${W}Bearer\s+)([A-Za-z0-9._~+/=-]{16,})`, 'gi'),
  new RegExp(String.raw`(${W}Basic\s+)([A-Za-z0-9+/=]{16,})`, 'g'),
  /((?:[?&;]|\\u0026)(?:access_token|id_token|refresh_token|token|sig|signature|skypetoken|authorization|auth|client_secret|code|session_state|client_info|skoid|sktid|ske|sks|skv)=)([A-Za-z0-9%._~+/=-]{16,})/gi,
  /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@"'\\]{1,256}:)([^\s:/@"'\\]{6,256})(?=@)/gi,
  /((?:AccountKey|SharedAccessKey)=)([A-Za-z0-9+/=]{20,})/g,
];
// Whole values in a known format.
const FORMATS = [
  String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?`,
  String.raw`(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})`,
  String.raw`xox[abprs]-[A-Za-z0-9-]{10,}`,
  String.raw`sk-(?:proj-)?[A-Za-z0-9_-]{32,}`,
  String.raw`(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}`,
  String.raw`whsec_[A-Za-z0-9]{16,}`,
  String.raw`sbp_[0-9a-f]{40}\b`,
  String.raw`AKIA[0-9A-Z]{16}\b`,
  String.raw`AIza[0-9A-Za-z_-]{35}\b`,
].map(f => new RegExp(W + f, 'g'));
// NAME=value for an environment variable named like a credential (an .env line, a shell command), its value when it
// has letters and digits: the same names the secret scan and the build's scan know.
const ENV = /(\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PAT|CREDENTIALS?)\s*=\s*)([A-Za-z0-9%._~+/=-]{12,})/g;
const KEY_BLOCK = /(-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----)([\s\S]{0,20000}?)(-----END [A-Z ]{0,30}PRIVATE KEY-----)/g;

// "Basic" or "Bearer" followed by a long word is a sentence: a basic credential decodes to user:password, a bearer
// token has a digit or token punctuation in it.
const credential = (head, v) => /^basic/i.test(head) ? /^[\x20-\x7e]+:[\x20-\x7e]*$/.test(Buffer.from(v, 'base64').toString('latin1'))
  : /^bearer/i.test(head) ? /[0-9._~+/=-]/.test(v) : true;

const HEX = '0123456789ABCDEF';
// The whole value that starts at `i`, as the build's scans read it (stuntdouble-build scrub.rs whole_at, the same
// rule): in quotes, up to the closing quote, escaped characters in it; otherwise also up to a quote, `&`, `#`, `@`, `,`,
// `;` or a closing bracket, and a backslash ends it unless it escapes a slash (`\/`). Never past a space, `<`, `>` or
// `&quot;`.
export function wholeAt(text, i) {
  const quoted = text[i - 1] === '"' || text.slice(Math.max(0, i - 6), i) === '&quot;';
  let j = i;
  while (j < text.length) {
    const c = text[j];
    if (c === '\\') {
      // Up to eight backslashes and the character they escape: in quotes any but a quote (that ends it) or a space;
      // otherwise only a slash.
      const m = /^\\{1,8}([^"\\\s])/.exec(text.slice(j, j + 10));
      if (!m || (!quoted && m[1] !== '/')) break;
      j += m[0].length; continue;
    }
    if (/\s/.test(c) || c === '"' || c === '<' || c === '>' || text.startsWith('&quot;', j)) break;
    if (!quoted && ",;)]}'&#@".includes(c)) break;
    j++;
  }
  return text.slice(i, j);
}
// A value at each level of decoding it as a JSON string (\\\\/ → \\/ → /, \\\\q → \\q): what the build reads in a JSON
// string at each depth. stuntdouble-build scrub.rs json_levels is the same.
const jsonLevels = v => { const out = [v]; while (v.includes('\\')) { let d; try { d = JSON.parse('"' + v + '"'); } catch (e) { break; } if (d === v) break; out.push(v = d); } return out; };

export function scrubSecrets(text, stats) {
  if (typeof text !== 'string' || !text) return text;
  const outs = new Set();
  // A value made (in this pass, by this scrub or in the tree's record) is left as it is, but only when it's the whole
  // value where it stands (wholeAt): a longer one that starts with it is changed.
  const swap = (v, src, at) => {
    if (!v) return v;
    const madeBefore = outs.has(v) || (stats && ((stats.made && stats.made.has(v)) || (stats.known && stats.known.has(v))));
    if (madeBefore && src !== undefined && wholeAt(src, at) === v) return v;
    // neutral() keeps %HH as it is: the bytes a value encodes that way are swapped first, so none of them is left.
    const h = createHash('sha256').update('scrub-secrets-pct\0' + v).digest(); let i = 0;
    let out = neutral(v.replace(/%[0-9A-Fa-f]{2}/g, () => '%' + HEX[h[i % 32] >> 4] + HEX[h[i++ % 32] & 15]));
    // Nothing in it neutral() changes (punctuation only): letters of the same length in its place.
    if (out === v) out = neutral([...v].map((c, k) => 'abcdefghijklmnopqrstuvwxyz'[h[k % 32] % 26]).join(''));
    if (stats) stats.count = (stats.count || 0) + 1;
    outs.add(out);
    return out;
  };
  // A key's base64, run by run: a short one (a 4-character line) is changed too, by letters and digits of its own.
  const pem = run => { const n = swap(run); return n && n !== run ? n : [...run].map((c, k) => /[0-9]/.test(c) ? String((c.charCodeAt(0) + k + 3) % 10) : /[A-Za-z]/.test(c) ? String.fromCharCode((c.toLowerCase().charCodeAt(0) - 97 + k + 7) % 26 + 97) : c).join(''); };
  // A private key goes whole, its BEGIN and END lines too, however its lines are wrapped; markup (<br>, entities) and
  // escapes in it stay.
  let t = text.replace(KEY_BLOCK, (m, a, body, z) => swap(a) + body.replace(/(<[^>]{0,200}>|&#?\w{1,10};|\\+[nrt]?)|([A-Za-z0-9+/=]+)/g, (x, keep, run) => keep || pem(run)) + swap(z));
  for (const re of FORMATS) t = t.replace(re, (m, at, src) => swap(m, src, at));
  for (const re of SCHEME) t = t.replace(re, (m, head, v, at, src) => head + (credential(head, v) ? swap(v, src, at + head.length) : v));
  t = t.replace(ENV, (m, head, v, at, src) => head + (/[0-9]/.test(v) && /[A-Za-z]/.test(v) ? swap(v, src, at + head.length) : v));
  t = t.replace(FIELDS, (m, head, name, scheme, v, at, src) => head + (scheme || '') + (scheme || looksSecret(v, name) ? swap(v, src, at + head.length + (scheme || '').length) : v));
  // Each value made is recorded as made (and at each level of decoding it as a JSON string, as the build reads one): the build's scans
  // pass over a credential only when its whole value (wholeAt) is one of these, so nothing a scrub didn't change is ever
  // vouched for, and a value that runs on past one made is reported.
  if (stats && outs.size) { const made = (stats.made ||= new Set()); for (const o of outs) for (const v of jsonLevels(o)) made.add(v); }
  return t;
}

// Each string in a value scrubbed (not its JSON text: an escape there isn't the text's), a string under a key with its
// key, so a field named like a credential (an attribute data-secret) is seen. `scrub` defaults to scrubSecrets.
export function scrubValue(v, scrub = scrubSecrets, key) {
  if (typeof v === 'string') return key === undefined ? scrub(v) : JSON.parse(scrub(JSON.stringify({ [key]: v })))[key];
  if (Array.isArray(v)) return v.map(x => scrubValue(x, scrub));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubValue(x, scrub, k)]));
  return v;
}

export const MADE_FILE = '.scrub-made.json';
// Adds what a scrub made (stats.made) to dir's record: a sorted list of neutral values, none of them a secret.
export function recordMade(dir, stats) {
  const made = [...((stats && stats.made) || [])].filter(Boolean);
  if (!made.length) return;
  const f = join(dir, MADE_FILE);
  let had = []; try { had = JSON.parse(readFileSync(f, 'utf8')); } catch (e) {}
  const all = [...new Set([...(Array.isArray(had) ? had : []), ...made])].sort();
  // Written beside it and moved into place: a write cut short never leaves a broken record (older captures need it).
  // Beside the folder, not in it: a build walking the folder never meets a file that's about to vanish.
  if (all.length !== had.length) { const tmp = `${resolve(dir)}.scrub-made.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n'); renameSync(tmp, f); }
}
