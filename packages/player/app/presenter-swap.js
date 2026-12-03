// Who's presenting: the recorded presenter's name, initials, email and photo, swapped for whoever presents now, in
// every page, streamed answer frame and hover or click part as the replica loads it. No rebuild: the shell runs every
// capture it fetches through swap(). One replica serves many presenters (?presenter=Name in the link).
//   presenter.json (a demo's, served at /__replica/presenter):
//     { "recorded": { "name": "Jessica Deen", "email": "jessica@contoso.com", "photos": ["assets/ab12.jpg"] },
//       "now": { "name": "Anne Krupke", "photo": "assets/presenter.jpg" }, "keep": ["Jessica Park"] }
// The forms of a name it swaps: "First Last", "Last, First", "First", "Last", the initials (only as a whole text or
// attribute value: an avatar's), and the email (its local part made from the new name, the domain kept). A photo the
// recording showed becomes the new photo, or a circle with the new initials. Names inside pictures and videos can't
// be swapped: the checks list those.
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ws = s => escRe(s).replace(/\s+/g, '\\s+');
export const parts = name => { const w = String(name || '').trim().split(/\s+/).filter(Boolean); return { full: w.join(' '), first: w[0] || '', last: w.length > 1 ? w[w.length - 1] : '' }; };
export const initialsOf = name => { const p = parts(name); return ((p.first[0] || '') + (p.last[0] || '')).toUpperCase(); };
// The new name comes from a link (?presenter=): it goes into captured HTML as text, never as markup.
const escHtml = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// A photo from a link or presenter.json: an image data URL, the demo's own assets, or https. Nothing that could close
// an attribute, a url() or a JSON string. Anything else becomes the initials circle.
export const safePhoto = u => typeof u === 'string' && !u.includes('..')
  && /^(?:data:image\/[\w.+-]+[;,]|https:\/\/|\/?assets\/)[^"'<>\\\s()]*$/i.test(u) ? u : null;
const emailFor = (name, domain) => { const p = parts(name); return [p.first, p.last].filter(Boolean).join('.').toLowerCase().normalize('NFD').replace(/[^\w.]/g, '') + '@' + domain; };
// The circle a missing photo becomes: the initials on a color from the name, so the same name looks the same.
export function initialsAvatar(name) {
  let h = 0; for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) % 360;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='hsl(${h},45%,42%)'/><text x='32' y='41' font-family='Segoe UI,Helvetica,Arial,sans-serif' font-size='26' font-weight='600' fill='white' text-anchor='middle'>${escHtml(initialsOf(name))}</text></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg).replace(/'/g, '%27');
}
// Story characters (presenter.json `keep`): names that are never swapped, even when they share a first or last name
// or initials with the presenter ("Jessica Park", the story's boss, when "Jessica Deen" presents). Each is matched
// before any form of the presenter's and left as it is. A bare first or last name (or the initials) a kept name
// shares is ambiguous: it isn't swapped, and the checks list where it's left.
export function ambiguousForms(recorded, keep) {
  if (!recorded || !recorded.name) return [];
  const a = parts(recorded.name), words = new Set(), inits = new Set();
  for (const k of keep || []) { const w = String(k).trim().split(/\s+/).filter(Boolean); w.forEach(x => words.add(x.replace(/,$/, ''))); if (w.length > 1) inits.add(initialsOf(k)); else if (w[0]) inits.add(w[0]); }
  const out = [];
  if (a.first && words.has(a.first)) out.push({ from: a.first, kind: 'word', why: 'first name' });
  if (a.last && words.has(a.last)) out.push({ from: a.last, kind: 'word', why: 'last name' });
  const ai = initialsOf(recorded.name);
  if (ai.length > 1 && inits.has(ai)) out.push({ from: ai, kind: 'initials', why: 'initials' });
  return out;
}
// The forms of the recorded presenter and what each becomes, longest first ("Jessica Deen" before "Jessica"), matched
// in one pass so a new name that holds the old one ("Deen" → "Deen-Smith") is never swapped twice.
export function presenterForms(recorded, now, keep = []) {
  if (!recorded || !recorded.name || !now || !now.name || parts(now.name).full === parts(recorded.name).full) return [];
  const a = parts(recorded.name), b = parts(now.name), forms = [];
  const skip = new Set(ambiguousForms(recorded, keep).map(f => f.from));
  const add = (from, to, kind = 'word') => { if (from && !skip.has(from) && !forms.some(f => f.from === from)) forms.push({ from, to, kind }); };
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
// A form as a regular expression source, with one capture group. A word form stands alone (no letter or digit
// against it); initials only as a whole text or attribute value, as an avatar shows them (in JSON too: =\"JD\"); an
// email anywhere, any case.
export function formSource(f) {
  return f.kind === 'email' ? `(${escRe(f.from)})`
    : f.kind === 'initials' ? `(?<=>\\s*|=\\\\?["'])(${escRe(f.from)})(?=\\s*<|\\\\?["'])`
      : `(?<![\\p{L}\\p{N}_@.])(${ws(f.from)})(?![\\p{L}\\p{N}_]|@)`;
}
const keepForms = keep => [...new Set((keep || []).map(k => parts(k).full).filter(Boolean))].sort((x, y) => y.length - x.length).map(k => ({ from: k, to: k, kind: 'keep' }));
// One function for every capture the replica loads: text in, text out.
export function presenterSwap(cfg) {
  const recorded = cfg && cfg.recorded, now = cfg && cfg.now;
  const keep = [...(cfg && cfg.keep || []), ...(recorded && recorded.keep || [])];
  const own = presenterForms(recorded, now, keep);
  const photos = (recorded && recorded.photos || []).filter(Boolean);
  if (!own.length && !(photos.length && now && (now.photo || now.name))) return null;
  // Longest first, kept and presenter forms together: at the same place, "Jessica Park" (kept) is matched before
  // "Jessica", and "Jessica Deen" before a kept "Jessica". A kept name wins a tie (the sort is stable).
  const forms = own.length ? [...keepForms(keep), ...own].sort((x, y) => y.from.length - x.from.length) : [];
  const re = forms.length ? new RegExp(forms.map(f => f.kind === 'keep' ? `(?<![\\p{L}\\p{N}_@.])(${ws(f.from)})(?![\\p{L}\\p{N}_])` : formSource(f)).join('|'), 'giu') : null;
  const exact = forms.map(f => f.kind === 'email' ? null : new RegExp(`^${ws(f.from)}$`, 'u'));
  const photo = safePhoto(now.photo) || initialsAvatar(now.name);
  const photoRes = photos.map(p => new RegExp(`[^"'()\\s,]*${escRe(p.split('/').pop())}`, 'g'));
  // esc: how the new words go in (default: HTML text, and JSON-escaped with json); given, no photo is swapped.
  return (text, { json = false, esc = null } = {}) => {
    let t = text;
    if (re) t = t.replace(re, (...m) => {
      for (let i = 0; i < forms.length; i++) if (m[i + 1] !== undefined) {
        // Names keep their case: a match that isn't the exact form (other case) is something else ("pat" in "pattern"
        // can't match a word form anyway, but "DEEN" as a heading might): only emails ignore case.
        if (forms[i].kind === 'keep' || (exact[i] && !exact[i].test(m[i + 1]))) return m[0];
        // Frames carry HTML inside JSON strings: escaped for HTML, then for JSON.
        if (esc) return esc(forms[i].to);
        const to = escHtml(forms[i].to);
        return json ? JSON.stringify(to).slice(1, -1) : to;
      }
      return m[0];
    });
    if (!esc) for (const r of photoRes) t = t.replace(r, () => photo);
    return t;
  };
}
// The flow's targets hold the recorded words too (button[aria-label="Account manager for Jessica Deen"]): swapped as
// the pages are, so a step still finds its control. Only the words a target matches by (text, name, label, their
// starts, and the quoted values in its selector); state ids, snaps and paths stay. As whole values, so initials go too.
const TARGET_KEYS = ['click', 'hover', 'type', 'dblclick', 'enter', 'clear'], TARGET_WORDS = ['text', 'textStarts', 'name', 'label', 'labelStarts'];
export function swapTargets(flow, swap) {
  if (!flow || !swap) return flow;
  const whole = (v, esc) => swap('>' + v + '<', { esc }).slice(1, -1);
  const inSel = sel => sel.replace(/(=\s*)(["'])((?:\\.|(?!\2)[^\\])*)\2/g, (m, eq, q, v) => eq + q + whole(v, s => s.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), '\\' + q)) + q);
  const fix = step => {
    for (const k of TARGET_KEYS) {
      const c = step && step[k]; if (!c || typeof c !== 'object') continue;
      for (const f of TARGET_WORDS) if (typeof c[f] === 'string') c[f] = whole(c[f], s => s);
      if (typeof c.sel === 'string') c.sel = inSel(c.sel);
    }
  };
  for (const step of flow.path || []) fix(step);
  for (const s of Object.values(flow.states || {})) for (const on of s.on || []) fix(on);
  for (const a of flow.apps || []) for (const on of a.on || []) fix(on);
  return flow;
}
// The cookie that tells the server who presents now, one per server (its port): two replicas open on one machine
// don't overwrite each other's presenter. Two tabs of the same replica share it: a second presenter link in another
// tab swaps the first tab's next loads too (out of scope: one presenter per replica at a time).
export const presenterCookie = port => `d1-presenter-${port || ''}`;
// Who presents now: ?presenter=Name (and ?presenter-photo=url) in the link, else the demo's choice.
export function presenterNow(cfg, search) {
  const q = new URLSearchParams(search || '');
  const name = q.get('presenter');
  if (name) return { name, photo: q.get('presenter-photo') || null };
  return cfg && cfg.now || null;
}
