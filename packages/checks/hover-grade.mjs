// One rule for a hover report, at one size or all of them: the hovers whose control is on the replica's screens (a
// hover captured on a live page that differs can't show) at least 90% shown, no errors, none away from where the
// real page showed it.
export function hoverGrade(rep) {
  const absent = Object.values(rep.pages || {}).flatMap(p => p.missing || []);
  const share = rep.total - absent.length ? rep.shown / (rep.total - absent.length) : 1;
  return { absent, share, ok: share >= 0.9 && !(rep.errors || []).length && !(rep.placed || []).length };
}
