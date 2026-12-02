// Who's presenting: the recorded presenter's name, initials, email and photo, swapped for whoever presents now, in
// every page, streamed answer frame and hover or click part as the replica loads it. No rebuild: the shell runs every
// capture it fetches through swap(). One replica serves many presenters (?presenter=Name in the link).
//   presenter.json (a demo's, served at /__replica/presenter):
//     { "recorded": { "name": "Jessica Deen", "email": "jessica@contoso.com", "photos": ["assets/ab12.jpg"] },
//       "now": { "name": "Anne Krupke", "photo": "assets/presenter.jpg" } }
// The forms of a name it swaps: "First Last", "Last, First", "First", "Last", the initials (only as a whole text or
// attribute value: an avatar's), and the email (its local part made from the new name, the domain kept). A photo the
// recording showed becomes the new photo, or a circle with the new initials. Names inside pictures and videos can't
// be swapped: the checks list those.
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ws = s => escRe(s).replace(/\s+/g, '\\s+');
export const parts = name => { const w = String(name || '').trim().split(/\s+/).filter(Boolean); return { full: w.join(' '), first: w[0] || '', last: w.length > 1 ? w[w.length - 1] : '' }; };
export const initialsOf = name => { const p = parts(name); return ((p.first[0] || '') + (p.last[0] || '')).toUpperCase(); };
const emailFor = (name, domain) => { const p = parts(name); return [p.first, p.last].filter(Boolean).join('.').toLowerCase().normalize('NFD').replace(/[^\w.]/g, '') + '@' + domain; };
// The circle a missing photo becomes: the initials on a color from the name, so the same name looks the same.
export function initialsAvatar(name) {
  let h = 0; for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) % 360;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='hsl(${h},45%,42%)'/><text x='32' y='41' font-family='Segoe UI,Helvetica,Arial,sans-serif' font-size='26' font-weight='600' fill='white' text-anchor='middle'>${initialsOf(name)}</text></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
// [pattern, replacement] pairs, longest form first so "Jessica Deen" goes before "Jessica".
export function presenterRules(recorded, now) {
  if (!recorded || !recorded.name || !now || !now.name || parts(now.name).full === parts(recorded.name).full) return [];
  const a = parts(recorded.name), b = parts(now.name), rules = [];
  const word = (from, to) => from && rules.push([new RegExp(`(?<![\\p{L}\\p{N}_])${ws(from)}(?![\\p{L}\\p{N}_])`, 'gu'), to]);
  if (recorded.email) { const dom = recorded.email.split('@')[1]; rules.push([new RegExp(escRe(recorded.email), 'gi'), now.email || emailFor(now.name, dom)]); }
  for (const extra of recorded.aliases || []) word(extra, b.full);
  word(a.full, b.full);
  if (a.last) word(`${a.last}, ${a.first}`, b.last ? `${b.last}, ${b.first}` : b.first);
  word(a.first, b.first);
  if (a.last) word(a.last, b.last || b.first);
  const ai = initialsOf(recorded.name), bi = initialsOf(now.name);
  if (ai.length > 1) rules.push([new RegExp(`(>\\s*|=["'])${escRe(ai)}(\\s*<|["'])`, 'g'), `$1${bi}$2`]);
  return rules;
}
// One function for every capture the replica loads: text in, text out.
export function presenterSwap(cfg) {
  const recorded = cfg && cfg.recorded, now = cfg && cfg.now;
  const rules = presenterRules(recorded, now);
  const photos = (recorded && recorded.photos || []).filter(Boolean);
  if (!rules.length && !(photos.length && now && (now.photo || now.name))) return null;
  const photo = now.photo || initialsAvatar(now.name);
  const photoRes = photos.map(p => new RegExp(`[^"'()\\s]*${escRe(p.split('/').pop())}`, 'g'));
  return (text, { json = false } = {}) => {
    let t = text;
    for (const [re, to] of rules) t = t.replace(re, (...m) => (json ? JSON.stringify(to.replace(/\$(\d)/g, (_, i) => m[+i] || '')).slice(1, -1) : to.replace(/\$(\d)/g, (_, i) => m[+i] || '')));
    for (const re of photoRes) t = t.replace(re, photo);
    return t;
  };
}
// Who presents now: ?presenter=Name (and ?presenter-photo=url) in the link, else the demo's choice.
export function presenterNow(cfg, search) {
  const q = new URLSearchParams(search || '');
  const name = q.get('presenter');
  if (name) return { name, photo: q.get('presenter-photo') || null };
  return cfg && cfg.now || null;
}
