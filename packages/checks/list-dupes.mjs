// Renamed names twice in one list: a rename (flow.edits replace) can give a real item another item's name (the live
// agent renamed to the name of an older, real one), so a list or table shows the same name on two rows. For each
// screen, every list's items by their own name (a row's first cell, an item's first line); a name a rename produced
// may be on one item of a list only.

// The names renames produce (each replace's new text).
export const renamedNames = edits => [...new Set((edits || []).filter(e => Array.isArray(e.replace) && typeof e.replace[1] === 'string' && e.replace[1].trim()).map(e => e.replace[1].trim()))];

// An item named so: its own name is the name (not "Contract Policy Expert - 1 Baseline", an evaluation named after it;
// not "contract-policy-expert-rft-train.jsonl", a file).
const key = t => t.replace(/\s+/g, ' ').trim().toLowerCase();

// lists: [{ list, items: [text] }] (listsOn below). → ['<list>: "<name>" on 2 items', …]
export function listDupes(lists, names) {
  const out = [];
  for (const n of names) {
    for (const l of lists) {
      const k = l.items.filter(t => key(t) === key(n)).length;
      if (k > 1) out.push(`${l.list}: "${n}" on ${k} items`);
    }
  }
  return out;
}

// In the page (page.evaluate): every list and table in a document and its same-origin frames, with each item's name.
export function listsOn(doc) {
  const ITEM = 'tr,[role=row],li,[role=option],[role=listitem],[role=treeitem],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]';
  const LIST = 'table,[role=grid],[role=treegrid],[role=table],ul,ol,[role=list],[role=listbox],[role=tree],[role=menu],[role=feed]';
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const shown = e => { const r = e.getBoundingClientRect(); if (!(r.width > 1 && r.height > 1)) return false; const cs = e.ownerDocument.defaultView.getComputedStyle(e); return cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const nameOf = it => {
    if (it.localName === 'tr' || it.getAttribute('role') === 'row') {
      const cell = [...it.querySelectorAll('td,th,[role=gridcell],[role=cell],[role=rowheader]')].find(c => norm(c.innerText));
      if (cell) return norm(cell.innerText);
    }
    return norm((it.innerText || '').split('\n').find(l => l.trim()) || '');
  };
  const docs = [doc];
  for (let i = 0; i < docs.length; i++) for (const f of docs[i].querySelectorAll('iframe')) { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) { /* another origin */ } }
  const out = [];
  for (const d of docs) for (const l of d.querySelectorAll(LIST)) {
    if (!shown(l)) continue;
    const items = [...l.querySelectorAll(ITEM)].filter(it => it.parentElement && it.parentElement.closest(LIST) === l && shown(it)).map(nameOf).filter(Boolean);
    if (items.length > 1) out.push({ list: (l.getAttribute('aria-label') || l.getAttribute('role') || l.localName).slice(0, 60), items });
  }
  return out;
}
