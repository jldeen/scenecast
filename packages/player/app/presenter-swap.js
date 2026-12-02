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
// The forms of the recorded presenter and what each becomes, longest first ("Jessica Deen" before "Jessica"), matched
// in one pass so a new name that holds the old one ("Deen" → "Deen-Smith") is never swapped twice.
export function presenterForms(recorded, now) {
  if (!recorded || !recorded.name || !now || !now.name || parts(now.name).full === parts(recorded.name).full) return [];
  const a = parts(recorded.name), b = parts(now.name), forms = [];
  const add = (from, to, kind = 'word') => { if (from && !forms.some(f => f.from === from)) forms.push({ from, to, kind }); };
  for (const e of [recorded.email, ...(recorded.emails || [])].filter(Boolean)) add(e, now.email || emailFor(now.name, e.split('@')[1]), 'email');
  for (const extra of recorded.aliases || []) add(extra, b.full);
  add(a.full, b.full);
  if (a.last) add(`${a.last}, ${a.first}`, b.last ? `${b.last}, ${b.first}` : b.first);
  add(a.first, b.first);
  if (a.last) add(a.last, b.last || b.first);
  const ai = initialsOf(recorded.name);
  if (ai.length > 1) add(ai, initialsOf(now.name), 'initials');
  return forms.sort((x, y) => y.from.length - x.from.length);
}
// One function for every capture the replica loads: text in, text out.
export function presenterSwap(cfg) {
  const recorded = cfg && cfg.recorded, now = cfg && cfg.now;
  const forms = presenterForms(recorded, now);
  const photos = (recorded && recorded.photos || []).filter(Boolean);
  if (!forms.length && !(photos.length && now && (now.photo || now.name))) return null;
  // A word form stands alone (no letter or digit against it); initials only as a whole text or attribute value, as
  // an avatar shows them; an email anywhere, any case.
  const src = forms.map(f => f.kind === 'email' ? `(${escRe(f.from)})` : f.kind === 'initials' ? `(?<=>\\s*|=["'])(${escRe(f.from)})(?=\\s*<|["'])` : `(?<![\\p{L}\\p{N}_@.])(${ws(f.from)})(?![\\p{L}\\p{N}_]|@)`);
  const re = forms.length ? new RegExp(src.join('|'), 'giu') : null;
  const exact = forms.map(f => f.kind === 'email' ? null : new RegExp(`^${ws(f.from)}$`, 'u'));
  const photo = now.photo || initialsAvatar(now.name);
  const photoRes = photos.map(p => new RegExp(`[^"'()\\s,]*${escRe(p.split('/').pop())}`, 'g'));
  return (text, { json = false } = {}) => {
    let t = text;
    if (re) t = t.replace(re, (...m) => {
      for (let i = 0; i < forms.length; i++) if (m[i + 1] !== undefined) {
        // Names keep their case: a match that isn't the exact form (other case) is something else ("pat" in "pattern"
        // can't match a word form anyway, but "DEEN" as a heading might): only emails ignore case.
        if (exact[i] && !exact[i].test(m[i + 1])) return m[0];
        return json ? JSON.stringify(forms[i].to).slice(1, -1) : forms[i].to;
      }
      return m[0];
    });
    for (const r of photoRes) t = t.replace(r, photo);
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
