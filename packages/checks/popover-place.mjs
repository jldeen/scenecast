// Where a replica's tooltips, cards and menus are against where the real page had them (window.d1.popovers()):
// the ones more than `tol` px off in place or size. A box the size of the recorded one but elsewhere is misplaced;
// one a different size is unstyled (its CSS didn't come with it) or holds other content.
export function offBoxes(list, tol = 4) {
  return (list || []).map(p => {
    const d = { dx: p.got.x - p.want.x, dy: p.got.y - p.want.y, dw: p.got.w - p.want.w, dh: p.got.h - p.want.h };
    const moved = Math.abs(d.dx) > tol || Math.abs(d.dy) > tol, sized = Math.abs(d.dw) > tol || Math.abs(d.dh) > tol;
    return moved || sized ? { ...p, ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.round(v)])), why: sized ? 'size' : 'place' } : null;
  }).filter(Boolean);
}
export const describeOff = o => `${o.kind} ${o.id} "${o.text.slice(0, 40)}": ${o.why === 'size' ? `${o.got.w}×${o.got.h}, real ${o.want.w}×${o.want.h}` : ''}${o.why === 'size' && (Math.abs(o.dx) > 4 || Math.abs(o.dy) > 4) ? '; ' : ''}${Math.abs(o.dx) > 4 || Math.abs(o.dy) > 4 ? `at ${o.got.x},${o.got.y}, real ${o.want.x},${o.want.y}` : ''}`;
