// The card check's sums (card-check.mjs): sizes to run at, and the cards the replica shows cut against the capture.
export const CARD_SEL = '.ac-adaptiveCard';
// "1454x674@1.1" (CSS viewport and browser zoom; "@110%" too), or "1600x1000" (100%).
export function parseSizes(list, fallback) {
  const items = (list.length ? list : fallback).flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean);
  return items.map(s => {
    const m = /^(\d+)x(\d+)(?:@(\d+(?:\.\d+)?)(%)?)?$/i.exec(s);
    if (!m) throw new Error(`--size ${s}: write it as WxH@zoom, like 1454x674@1.1`);
    const zoom = m[3] ? (m[4] ? +m[3] / 100 : +m[3]) : 1;
    return { w: +m[1], h: +m[2], zoom, label: `${m[1]}x${m[2]}@${Math.round(zoom * 100)}%` };
  });
}
// got: the replica's cards on a screen; want: the same screen's capture on its own, at the same size. Each card is
// matched by its place and title. Cut: it shows more than tol px less of itself than the capture, or a different
// height; or its last control can't be reached when the capture's can.
export function cardsOff(got, want, tol = 4) {
  const out = [];
  if (got.length !== want.length) out.push({ why: 'count', got: got.length, want: want.length });
  for (let i = 0; i < Math.min(got.length, want.length); i++) {
    const g = got[i], w = want[i];
    if (g.title !== w.title) { out.push({ why: 'order', i, title: g.title, want: w.title }); continue; }
    if (w.visible - g.visible > tol || Math.abs(g.h - w.h) > tol) out.push({ why: 'cut', i, title: g.title, visible: g.visible, h: g.h, wantVisible: w.visible, wantH: w.h });
    else if (w.reach && g.reach === false) out.push({ why: 'reach', i, title: g.title, last: g.last });
  }
  return out;
}
export function describeCard(o) {
  const at = `${o.size} ${o.state}${o.snap && o.snap !== o.state ? ` (${o.snap})` : ''}`;
  if (o.why === 'count') return `${at}: ${o.got} card(s), the capture has ${o.want}`;
  if (o.why === 'order') return `${at}: card ${o.i + 1} is "${o.title}", the capture's is "${o.want}"`;
  if (o.why === 'reach') return `${at}: card "${o.title}": its last control "${o.last}" can't be reached`;
  return `${at}: card "${o.title}": ${o.visible} of ${o.h} px show, the capture shows ${o.wantVisible} of ${o.wantH}`;
}
