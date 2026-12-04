// Card check: every Adaptive Card (Teams, Outlook, Copilot) on every screen shows whole, at every window size and
// zoom asked for. A card's visible height in the replica (cut by any box around it, with the card scrolled into view)
// must be within --tol px of the same card in the screen's own capture shown on its own at the same size (its own
// CSS, nothing from another load), and its last control (Open document) must be reachable: scrolled into view, it's
// what's under the pointer. Dec 2026: at 110% the zoom capture's Fela classes met the screen's CSS and every Teams
// card was cut to its title; every check ran at 100% and passed.
//   node checks/card-check.mjs --demo <dir> [--url http://127.0.0.1:<port>/] [--size WxH@zoom ...] [--states id,id]
//     [--tol 4]
// --size: the CSS viewport the page sees (W×H) and the browser zoom (@1.1 = 110%: device pixels 2 × zoom), as many
// as you like (or comma-separated); the default is the demo's viewport at 100% and 1454×674 at 110% (a 1600-wide
// window at 110%). Writes .out/cards/report.json; exits 1 when a card is cut.
import { liveSet } from './live-set.mjs';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadDemo, bundleFlow, arg } from '@stuntdouble/core/lib/demo.mjs';
import { parseSizes, cardsOff, describeCard, CARD_SEL } from './card-lib.mjs';

const args = process.argv.slice(2);
const demo = loadDemo(args);
const URL0 = arg(args, '--url', demo.url);
const TOL = +arg(args, '--tol', 4);
const OUT = join(demo.out, 'cards');
const VP = demo.cfg.viewport;
const sizes = parseSizes(args.flatMap((a, i) => args[i - 1] === '--size' ? [a] : []), [`${VP.width}x${VP.height}@1`, '1454x674@1.1']);
const flow = await bundleFlow(URL0);
// A live app runs its real frontend; its recorded screens aren't shown, so they aren't checked here (live-set.mjs).
const LIVE = await liveSet(URL0);
const S = flow.states;
const STATES = (arg(args, '--states', '') || '').split(',').filter(Boolean);
const visit = (STATES.length ? STATES : Object.keys(S)).filter(id => S[id] && S[id].app && !S[id].fallback && !LIVE.has(S[id].app));
const base = new URL('.', URL0).href;

// In the page: each card's visible height with it scrolled into view (clipped by every box around it that clips and
// by the window), and whether its last control is what's under the pointer once scrolled to.
function measure([sel, inPlayer, app]) {
  const doc = inPlayer ? window.d1.doc(app) : document;
  if (!doc) return [];
  const win = doc.defaultView;
  const clipOf = el => {
    const r = el.getBoundingClientRect();
    let top = r.top, bottom = r.bottom;
    for (let e = el.parentElement; e && e !== doc.documentElement; e = e.parentElement) {
      const cs = win.getComputedStyle(e);
      if (cs.overflowY === 'visible' && cs.overflowX === 'visible' && cs.contain.indexOf('paint') < 0) continue;
      const b = e.getBoundingClientRect();
      top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom);
    }
    top = Math.max(top, 0); bottom = Math.min(bottom, win.innerHeight);
    return Math.max(0, bottom - top);
  };
  const hit = el => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const at = doc.elementFromPoint(x, y);
    return !!at && (at === el || el.contains(at));
  };
  return [...doc.querySelectorAll(sel)].filter(c => !c.parentElement.closest(sel)).map((c, i) => {
    const title = (c.innerText || '').trim().split('\n')[0].slice(0, 60);
    c.scrollIntoView({ block: 'start', inline: 'nearest' });
    const h = Math.round(c.getBoundingClientRect().height), visible = Math.round(clipOf(c));
    const ctrls = c.querySelectorAll('button, a[href], [role=button]');
    const last = ctrls[ctrls.length - 1] || null;
    let reach = null, lastText = '';
    if (last) { last.scrollIntoView({ block: 'nearest', inline: 'nearest' }); reach = hit(last); lastText = (last.innerText || last.getAttribute('aria-label') || '').trim().slice(0, 40); }
    return { i, title, h, visible, last: lastText, reach };
  });
}

const b = await chromium.launch({ channel: process.env.REPLICA_CHROME_CHANNEL || 'chrome', headless: true });
const report = { sizes: sizes.map(s => s.label), states: 0, cards: 0, off: [], errors: [] };
for (const size of sizes) {
  const ctx = await b.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: (VP.dpr || 2) * size.zoom });
  const page = await ctx.newPage(), ref = await ctx.newPage();
  await page.goto(URL0);
  await page.waitForFunction(() => window.d1 && window.d1.state && window.d1.state.active, null, { timeout: 60000 });
  for (const id of visit) {
    const app = S[id].app;
    try {
      await page.evaluate(([a, s]) => window.d1.go(a, s), [app, id]);
      await page.evaluate(() => window.d1.idle());
      // The capture the player shows for this state at this width (a zoom capture's band, else the screen's own).
      const snap = await page.evaluate(a => window.d1.shownSnap ? window.d1.shownSnap(a) : null, app) || S[id].snap;
      const got = await page.evaluate(measure, [CARD_SEL, true, app]);
      if (!got.length) continue;
      report.states++; report.cards += got.length;
      await ref.goto(new URL(`snaps/${snap}.html`, base).href, { waitUntil: 'load' });
      await ref.waitForTimeout(300);
      const want = await ref.evaluate(measure, [CARD_SEL, false, app]);
      for (const o of cardsOff(got, want, TOL)) report.off.push({ size: size.label, state: id, snap, ...o });
    } catch (e) { report.errors.push(`${size.label} ${id}: ${String(e.message || e).slice(0, 200)}`); }
  }
  await ctx.close();
}
await b.close();
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 1));
console.log(`${report.cards} card(s) on ${report.states} screen(s) at ${report.sizes.join(', ')}: ${report.off.length ? report.off.length + ' cut' : 'all whole'}`);
for (const o of report.off) console.log(describeCard(o));
for (const e of report.errors) console.log('error: ' + e);
process.exit(report.off.length || report.errors.length ? 1 : 0);
