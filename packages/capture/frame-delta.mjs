// Stream frames as what changed (checkpoint recording): a streamed answer's frames are each the page's <body>, and
// most of each repeats the one before (measured on Dec 2026's recordings: 88 % on a 4-minute answer, 72 MB of
// frames). The receiver writes a frame that repeats at least half of the one before as { base, keep: [head, tail],
// mid }: the frame before's first head and last tail characters around mid; its urls and inline, when they're the
// one before's, aren't written again. The build expands them in order (expandFrames). A frame with no frame before
// it known (the first, or after the receiver started again) is written whole.

// The frame to write for cur, given the stream's last frame, whole (prev, or null). Only against the frame right
// before it (a raw folder outlives a take, and the next take's streams start again at s001, frame 0).
export function deltaFrame(prev, cur) {
  const { delta, ...out } = cur;
  if (!prev || prev.n !== cur.n - 1 || typeof prev.html !== 'string' || typeof cur.html !== 'string') return out;
  const a = prev.html, b = cur.html, n = Math.min(a.length, b.length);
  let head = 0; while (head < n && a.charCodeAt(head) === b.charCodeAt(head)) head++;
  let tail = 0; while (tail < n - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++;
  if ((head + tail) * 2 < b.length) return out;
  const d = { ...out, base: prev.n, keep: [head, tail], mid: b.slice(head, b.length - tail) };
  delete d.html;
  if (JSON.stringify(prev.urls || []) === JSON.stringify(cur.urls || [])) { delete d.urls; d.sameUrls = true; }
  if (JSON.stringify(prev.inline || {}) === JSON.stringify(cur.inline || {})) { delete d.inline; d.sameInline = true; }
  return d;
}

// Frames as read from a stream's folder, in order: each one whole again. A frame whose base isn't there is dropped
// (and said in `missing`), never made up.
export function expandFrames(frames) {
  const byN = new Map(), out = [], missing = [];
  for (const f of frames) {
    if (f.keep) {
      const b = byN.get(f.base);
      if (!b) { missing.push(f.n); continue; }
      const { keep: [head, tail], mid, base, sameUrls, sameInline, ...rest } = f;
      const g = { ...rest, html: b.html.slice(0, head) + mid + b.html.slice(b.html.length - tail), urls: sameUrls ? b.urls : f.urls, inline: sameInline ? b.inline : f.inline };
      byN.set(g.n, g); out.push(g);
    } else { byN.set(f.n, f); out.push(f); }
  }
  return { frames: out, missing };
}
