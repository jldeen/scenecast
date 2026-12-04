// Credentials in captured text, made neutral before anything is written: bearer and basic credentials, the values of
// fields named like a credential (authorization, api key, token, secret, password…), known token formats, JWTs,
// signed URL parameters, passwords in URLs and private key blocks. Each value becomes neutral text of the same shape
// (redact.mjs neutral()): natural on screen, never a marker, the same every time, and known again by isNeutral(), so
// a second pass changes nothing and the secret scan (checks/secrets.mjs) passes it.
// Text in, text out: a JSON document stays valid (only letters and digits change), at the escaping depths real recordings have.
// It never logs; `stats` (optional) collects how many values it changed and the text it made. recordMade() keeps the
// text made in a tree's .scrub-made.json, the build's record (stuntdouble-build scrub.rs MADE_FILE): the leak scans pass
// over a credential-shaped value only when a scrub recorded making it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { neutral, isNeutral } from './redact.mjs';

// The last part of a field's name: OPENAI_API_KEY, x-api-key, clientSecret, GITHUB_TOKEN, Authorization.
const FIELD = String.raw`[A-Za-z0-9_.-]{0,64}?(?:authorization|api[-_]?key|access[-_]?key|secret[-_]?key|private[-_]?key|client[-_]?secret|secret|password|passwd|token|credentials?)`;
// "field": "value" in JSON (up to eight levels of escaping, bounded so a long run of backslashes stays linear; an
// escaped slash stays part of the value: neutral() keeps the backslash and the slash), and the same in an HTML attribute (&quot;). A value with a space is a
// sentence, not a credential.
const Q = String.raw`(?:\\{0,8}"|&quot;)`;
const FIELDS = new RegExp(String.raw`(${Q}(${FIELD})${Q}\s{0,8}:\s{0,8}${Q})((?:Bearer|Basic|Token)\s{1,8})?((?:[^"\\\s&]|&(?!quot;)|\\{1,8}/){8,})`, 'gi');
// A placeholder someone wrote, not a value: ${API_KEY}, {{token}}, <your-key>, %TOKEN%, ********, or an address.
const PLACEHOLDER = /^(?:\$|\{|<|%|[*xX•]+$|https?:|\/)/;
// A credential has a digit among its letters, or is long and mixed case; a word ("Password", "same-origin") isn't one.
const looksSecret = (v, name) => !PLACEHOLDER.test(v) && v.toLowerCase() !== name.toLowerCase()
  && ((/[0-9]/.test(v) && /[A-Za-z]/.test(v)) || (v.length >= 20 && /[A-Z]/.test(v) && /[a-z]/.test(v)));
const SCHEME = [
  /(\bBearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
  /(\bBasic\s+)([A-Za-z0-9+/=]{16,})/g,
  /((?:[?&;]|\\u0026)(?:access_token|id_token|refresh_token|token|sig|signature|skypetoken|authorization|auth|client_secret|code|session_state|client_info|skoid|sktid|ske|sks|skv)=)([A-Za-z0-9%._~+/=-]{16,})/gi,
  /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@"'\\]{1,256}:)([^\s:/@"'\\]{6,256})(?=@)/gi,
  /((?:AccountKey|SharedAccessKey)=)([A-Za-z0-9+/=]{20,})/g,
];
// Whole values in a known format.
const FORMATS = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
];
const KEY_BLOCK = /(-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----)([\s\S]{0,20000}?)(-----END [A-Z ]{0,30}PRIVATE KEY-----)/g;

// "Basic" or "Bearer" followed by a long word is a sentence: a basic credential decodes to user:password, a bearer
// token has a digit or token punctuation in it.
const credential = (head, v) => /^basic/i.test(head) ? /^[\x20-\x7e]+:[\x20-\x7e]*$/.test(Buffer.from(v, 'base64').toString('latin1'))
  : /^bearer/i.test(head) ? /[0-9._~+/=-]/.test(v) : true;

export function scrubSecrets(text, stats) {
  if (typeof text !== 'string' || !text) return text;
  const swap = v => {
    if (!v || isNeutral(v)) return v;
    const n = neutral(v), out = isNeutral(n) ? n : '';
    if (stats) { stats.count = (stats.count || 0) + 1; (stats.made ||= new Set()).add(out); }
    return out;
  };
  let t = text.replace(KEY_BLOCK, (m, a, body, z) => a + body.replace(/(\\[nrt])|([A-Za-z0-9+/=]+)/g, (x, esc, run) => esc || swap(run)) + z);
  for (const re of FORMATS) t = t.replace(re, swap);
  for (const re of SCHEME) t = t.replace(re, (m, head, v) => head + (credential(head, v) ? swap(v) : v));
  t = t.replace(FIELDS, (m, head, name, scheme, v) => head + (scheme || '') + (scheme || looksSecret(v, name) ? swap(v) : v));
  return t;
}

export const MADE_FILE = '.scrub-made.json';
// Adds what a scrub made (stats.made) to dir's record: a sorted list of neutral values, none of them a secret.
export function recordMade(dir, stats) {
  const made = [...((stats && stats.made) || [])].filter(Boolean);
  if (!made.length) return;
  const f = join(dir, MADE_FILE);
  let had = []; try { had = JSON.parse(readFileSync(f, 'utf8')); } catch (e) {}
  const all = [...new Set([...(Array.isArray(had) ? had : []), ...made])].sort();
  if (all.length !== had.length) writeFileSync(f, JSON.stringify(all, null, 2) + '\n');
}
