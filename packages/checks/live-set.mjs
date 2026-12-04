// The apps a replica shows live: the ones its server started (ready), on a page that loads them live (not ?live=0, not a
// file export). The player's own rule (shell.js liveInfo): an app named in demo.json liveApps that plays its captures is
// a captured app, and the checks of captured screens check it.
export async function liveSet(url) {
  const u = new URL(url);
  if (u.protocol === 'file:' || u.searchParams.get('live') === '0') return new Set();
  const info = await fetch(new URL('__replica/live', u), { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  return new Set(Object.entries(info).filter(([, v]) => v && v.ready).map(([k]) => k));
}
