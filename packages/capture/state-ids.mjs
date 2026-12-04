// The leftover scan reads built files without their state ids (made from what was clicked, never shown).
// Removing each id from the whole file, one after another, read every file once per id: seconds on a large demo.
// Every id is made of a few characters (letters, digits, '-'), so an id only ever sits inside one run of them, and
// removing it joins two parts of that same run. So the same removals, run by run, give the same text, and a run
// that repeats in a file (a class name, a word) is worked out once. A file with no id in it at all is left as it is:
// removing can only make a new id where one was removed.
export function withoutIds(all) {
  const ids = all.filter(Boolean);
  if (!ids.length) return t => t;
  const chars = [...new Set(ids.join('').split(''))].map(c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const run = new RegExp(`[${chars}]+`, 'g');
  const shortest = Math.min(...ids.map(id => id.length));
  const any = new RegExp([...new Set(ids)].map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));
  const strip = memo => r => {
    if (r.length < shortest) return r;
    let out = memo.get(r);
    if (out === undefined) memo.set(r, out = ids.reduce((s, id) => s.split(id).join(''), r));
    return out;
  };
  // A memo per file: its runs point into the file's text, so one kept for the whole build would keep every file.
  return t => any.test(t) ? t.replace(run, strip(new Map())) : t;
}
