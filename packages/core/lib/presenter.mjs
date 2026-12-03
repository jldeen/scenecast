// Who presented the recording: their name, email and photo as the captures show them, so a replica can swap them for
// whoever presents now (@stuntdouble/player/app/presenter-swap.js). Kept in the demo's presenter.json:
//   { "recorded": { "name", "email", "aliases": [], "photos": ["<asset file>"], "found": [why] }, "now": { "name", "photo" } | null,
//     "keep": ["Jessica Park"] }   (story characters: never swapped; demo.json presenter.keep adds to it)
// The build fills `recorded` from what it finds unless it was set by hand (`"set": true`, or demo.json `presenter`).
// It looks for the signed-in account's own markers (not anyone else's): demo.json capture.account and `presenter`,
// an account menu's label ("Account manager for …", "Signed in as …", "Your profile … for …"), and a greeting
// ("Hi Jessica,"). A photo is an <img> (or a background) whose label names the presenter as the account.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PRESENTER_JSON = 'presenter.json';
const NAME = "\\p{Lu}[\\p{L}'\\-]+(?:\\s+\\p{Lu}[\\p{L}'\\-]+){0,3}";
// The account's own markers: an account menu, a profile button. "Profile picture of X" alone is anyone's (a chip).
const OWN = [
  new RegExp(`Account manager for (${NAME})`, 'gu'),
  new RegExp(`Signed in as (${NAME})`, 'gu'),
  new RegExp(`Your profile[^"<]{0,60}? for (${NAME})`, 'gu'),
  new RegExp(`(?:Open|View) (?:your )?(?:account|profile)(?: menu)? (?:for )?(${NAME})(?=["<,])`, 'gu'),
  new RegExp(`aria-label="(${NAME})'s? (?:account|profile)`, 'gu'),
];
const GREET = new RegExp(`>\\s*(?:Hi|Hello|Hey|Welcome back|Good (?:morning|afternoon|evening)),?\\s+(\\p{Lu}[\\p{L}'\\-]+)\\s*[,!.]`, 'gu');
const nameFromEmail = email => { const local = String(email || '').split('@')[0]; const w = local.split(/[._-]+/).filter(x => /^[a-z]{2,}$/i.test(x)); return w.length ? w.map(x => x[0].toUpperCase() + x.slice(1).toLowerCase()).join(' ') : ''; };
const count = (map, k, why) => { if (!k) return; const e = map.get(k) || { n: 0, why }; e.n++; map.set(k, e); };

// Where /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g matches, as [start, end] pairs, in one pass: the regex itself retries from
// every letter of a long run with no @, and a 150,000-letter run took minutes. A match ends at a domain, starts as far
// back from its @ as the run goes but not into the last match, and the domain is the regex's own.
const LOCAL = /[\w.+-]/, DOMAIN = /[\w-]+(?:\.[\w-]+)+/y;
export function emailSpans(s) {
  const out = [];
  let from = 0;
  for (let at = s.indexOf('@'); at >= 0; at = s.indexOf('@', at + 1)) {
    let start = at;
    while (start > from && LOCAL.test(s[start - 1])) start--;
    if (start === at) continue;
    DOMAIN.lastIndex = at + 1;
    if (!DOMAIN.test(s)) continue;
    out.push([start, DOMAIN.lastIndex]);
    from = DOMAIN.lastIndex;
  }
  return out;
}

// From captured markup (strings) and the demo's settings: the recorded presenter, or null when nothing names them.
export function detectPresenter(pages, cfg = {}) {
  const set = cfg.presenter || {};
  const account = set.email || ((cfg.capture || {}).account) || '';
  const full = new Map(), first = new Map(), found = [];
  for (const html of pages) {
    for (const re of OWN) for (const m of html.matchAll(re)) count(full, m[1].trim(), 'account menu');
    for (const m of html.matchAll(GREET)) count(first, m[1], 'greeting');
  }
  let name = set.name || '';
  if (name) found.push('demo.json presenter');
  if (!name && full.size) { name = [...full].sort((a, b) => b[1].n - a[1].n)[0][0]; found.push(`account menu (${full.get(name).n}×)`); }
  if (!name && account.includes('@')) { const n = nameFromEmail(account); if (n && pages.some(h => h.includes(n.split(' ')[0]))) { name = n; found.push('the demo account'); } }
  if (!name && first.size) { name = [...first].sort((a, b) => b[1].n - a[1].n)[0][0]; found.push(`greeting (${first.get(name).n}×)`); }
  if (!name) return null;
  const firstName = name.split(/\s+/)[0];
  // Hints for presenter.json `keep`: a greeting to someone else, and a name that shares the presenter's first or last.
  const others = [...first.keys()].filter(n => n !== firstName);
  if (others.length) found.push(`a greeting names someone else: ${others.join(', ')}`);
  const lastName = name.split(/\s+/).length > 1 ? name.split(/\s+/).pop() : '';
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const W = "\\p{Lu}[\\p{L}'\\-]+";
  const like = new RegExp(`(?<![\\p{L}])(?:${esc(firstName)}\\s+(${W})${lastName ? `|(${W})\\s+${esc(lastName)}` : ''})(?![\\p{L}])`, 'gu');
  const mentions = new Set();
  for (const html of pages) for (const m of html.matchAll(like)) {
    const n = m[1] ? `${firstName} ${m[1]}` : `${m[2]} ${lastName}`;
    if (n !== name && !(full.has(n)) && mentions.size < 5) mentions.add(n);
  }
  if (mentions.size) found.push(`a name like the presenter's: ${[...mentions].join(', ')} (a story character? add it to keep)`);
  // Emails: the demo account, and any address whose local part is the presenter's name.
  const emails = new Set(account ? [account] : []);
  const local = name.toLowerCase().split(/\s+/);
  for (const html of pages) for (const [a, b] of emailSpans(html)) { const m = html.slice(a, b), l = m.split('@')[0].toLowerCase(); if (local.every(w => l.includes(w)) && local[0].length > 1) emails.add(m); }
  // Photos: an image labeled as the presenter (their name, or an account marker), by its file name.
  const photos = new Set();
  const label = new RegExp(`(?:alt|aria-label|title)="[^"]*(?:${[name, ...full.keys()].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[^"]*"`, 'u');
  for (const html of pages) for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    if (!label.test(m[0])) continue;
    const src = /\ssrc="([^"]+)"/.exec(m[0]);
    if (src && !src[1].startsWith('data:')) photos.add(src[1].split('/').pop().split('?')[0]);
  }
  const [email, ...more] = [...emails];
  return { name, ...(email ? { email } : {}), ...(more.length ? { emails: more } : {}), aliases: [...full.keys()].filter(n => n !== name), photos: [...photos], found };
}

export function readPresenter(dir) {
  const f = join(dir, PRESENTER_JSON);
  try { return JSON.parse(readFileSync(f, 'utf8')) || {}; } catch (e) { return {}; }
}
export function writePresenter(dir, p) { writeFileSync(join(dir, PRESENTER_JSON), JSON.stringify(p, null, 2) + '\n'); }

// After a build: every captured page and answer frame, read for the presenter. Keeps who presents now, and a
// `recorded` set by hand.
export function updateRecordedPresenter(demo) {
  const cur = readPresenter(demo.dir);
  // Set by hand: only the name is required.
  if (cur.recorded && cur.recorded.set) return { ...cur.recorded, aliases: cur.recorded.aliases || [], photos: cur.recorded.photos || [], found: cur.recorded.found || [] };
  const pages = [];
  const read = d => { if (!existsSync(d)) return; for (const f of readdirSync(d, { recursive: true })) if (/\.(html|json)$/.test(f)) pages.push(readFileSync(join(d, f), 'utf8')); };
  read(join(demo.data, 'snaps')); read(join(demo.data, 'streams'));
  const recorded = detectPresenter(pages, demo.cfg);
  if (!recorded && !cur.recorded) return null;
  const keep = [...new Set([...(cur.keep || []), ...(((demo.cfg || {}).presenter || {}).keep || [])])];
  writePresenter(demo.dir, { ...cur, recorded: recorded || cur.recorded, now: cur.now || null, ...(keep.length ? { keep } : {}) });
  return recorded;
}
