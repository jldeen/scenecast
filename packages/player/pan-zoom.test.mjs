import test from 'node:test';
import assert from 'node:assert/strict';
import { parseView, viewTransform, zoomAt, wheelFactor, ruleT, fill, fitScale, counterScale, createPanZoom, refit } from './app/pan-zoom.js';

test('reads and writes translate(x, y) scale(k), in a style or an SVG transform', () => {
  assert.deepEqual(parseView('translate(-84px, -50px) scale(0.75)'), { x: -84, y: -50, k: 0.75 });
  assert.deepEqual(parseView('translate(12.5,-3) scale(2)'), { x: 12.5, y: -3, k: 2 });
  assert.deepEqual(parseView('translate3d(1px, 2px, 0px) scale(1.5)'), { x: 1, y: 2, k: 1.5 });
  assert.equal(parseView('scale(2)'), null);
  assert.equal(viewTransform({ x: 1, y: 2, k: 0.5 }), 'translate(1px, 2px) scale(0.5)');
  assert.equal(viewTransform({ x: 1, y: 2, k: 0.5 }, true), 'translate(1, 2) scale(0.5)');
});

test('zooms around the pointer, within min and max × the fitted scale', () => {
  const e = { min: 0.5, max: 3 }, fit = 0.6;
  const v = zoomAt({ x: 43.5, y: 10, k: 0.6 }, 1.5, 500, 250, e, fit);
  assert.ok(Math.abs(v.k - 0.9) < 1e-9);
  // The map point under the pointer stays under it.
  assert.ok(Math.abs((500 - 43.5) / 0.6 - (500 - v.x) / v.k) < 1e-9);
  assert.ok(Math.abs(zoomAt(v, 100, 0, 0, e, fit).k - 1.8) < 1e-9);
  assert.ok(Math.abs(zoomAt(v, 0.01, 0, 0, e, fit).k - 0.3) < 1e-9);
  assert.ok(Math.abs(fitScale({ fit: 0.96 }, { w: 1107, h: 500 }, { w: 1700, h: 800 }) - 0.6) < 1e-9);
  assert.equal(fitScale({}, { w: 1107, h: 500 }, { w: 1700, h: 800 }), 1);
});

test('the wheel: pixels per step, lines and pages as pixels, capped per event', () => {
  assert.ok(Math.abs(wheelFactor({ deltaY: -10, deltaMode: 0 }, 500) - Math.exp(0.018)) < 1e-12);
  assert.ok(Math.abs(wheelFactor({ deltaY: -100, deltaMode: 0 }, 500) - Math.exp(0.12)) < 1e-12);
  assert.ok(Math.abs(wheelFactor({ deltaY: 3, deltaMode: 1 }, 500) - Math.exp(-0.0864)) < 1e-12);
  assert.ok(Math.abs(wheelFactor({ deltaY: 1, deltaMode: 2 }, 500) - Math.exp(-0.12)) < 1e-12);
});

test("a rule's t: a threshold, a smoothstep window, a step in it, and a hold", () => {
  assert.equal(ruleT({ at: 0.8 }, 0.79), 0);
  assert.equal(ruleT({ at: 0.8 }, 0.8), 1);
  assert.ok(Math.abs(ruleT({ at: [1.1, 1.45] }, 1.275) - 0.5) < 1e-9);
  assert.equal(ruleT({ at: [1.1, 1.45] }, 2), 1);
  assert.equal(ruleT({ at: [1.5, 1.85], step: 0.5 }, 1.67), 0);
  assert.equal(ruleT({ at: [1.5, 1.85], step: 0.5 }, 1.68), 1);
  assert.equal(ruleT({ at: [1.5, 1.85] }, 1, true), 1);
  assert.equal(ruleT({}, 0.1), 1);
});

test('templates: ranges, picks, the scale and the counter-scale', () => {
  assert.equal(fill('scale({0.9..1})', { t: 0.5 }), 'scale(0.95)');
  assert.equal(fill('{1..0}', { t: 1 }), '0');
  assert.equal(fill('translate(-50%, {-14|-21}px)', { t: 0.4 }), 'translate(-50%, -14px)');
  assert.equal(fill('{none|}', { t: 1 }), '');
  assert.equal(fill('scale({counter}) {k} {rel}', { counter: 1.4907, k: 0.75, rel: 1.25 }), 'scale(1.4907) 0.75 1.25');
  // Caldova's tiles: √zoom within 0.9–1.2, over the scale (1.49071 in the capture at 0.75 = 1.25×).
  const c = { counter: { pow: 0.5, min: 0.9, max: 1.2 } };
  assert.ok(Math.abs(counterScale(c, 1.25, 0.75) - 1.49071) < 1e-5);
  assert.ok(Math.abs(counterScale(c, 3, 1.8) - 1.2 / 1.8) < 1e-12);
});

// A map in a pane, enough of a page for the player's side: its own view per screen, a reset control and empty space.
function mapPage() {
  const PANE = '[aria-label="Map"]', SEL = '[aria-label="Map"] > div';
  const el = { style: { transform: 'translate(0px, 0px) scale(1)' }, namespaceURI: 'http://www.w3.org/1999/xhtml', offsetWidth: 1000, offsetHeight: 500, isConnected: true, matches: () => false };
  const pane = { clientWidth: 1000, clientHeight: 500, style: {}, querySelectorAll: () => [], matches: s => s === PANE, querySelector: s => s === SEL ? el : null, closest: s => s === PANE ? pane : null, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const doc = { querySelector: s => s === PANE ? pane : null, addEventListener() {}, removeEventListener() {} };
  const node = (props, inPane = true) => ({ parentElement: null, matches: () => false, closest: s => (inPane && s === PANE ? pane : null), ...props });
  return { PANE, SEL, el, doc, empty: node({}), allAgents: node({ innerText: 'All agents', matches: s => s === 'button', closest: s => s === PANE ? pane : s.includes('button') ? {} : null }) };
}
test('a screen comes with its own view; All agents and empty space put a zoom back', () => {
  const m = mapPage();
  const flow = { panZoom: [{ app: 'w', pane: m.PANE, sel: m.SEL, min: 0.5, max: 3, rules: [], views: { s5: { dy: -40 } }, reset: { sel: 'button', text: 'All agents' }, empty: {} }] };
  const pz = createPanZoom({ flow, frameKeyOf: () => null });
  const app = { id: 'w', state: 's5', morphGen: 1 };
  pz.land(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, -40px) scale(1)');
  assert.equal(pz.empty({ target: m.empty }, app, m.doc), null);               // nothing to put back yet
  assert.equal(pz.button({ target: m.allAgents }, app, m.doc), false);
  pz.wheel({ target: m.empty, deltaY: -100, deltaMode: 0, clientX: 500, clientY: 250, preventDefault() {}, stopPropagation() {} }, app, m.doc);
  assert.notEqual(m.el.style.transform, 'translate(0px, -40px) scale(1)');
  assert.equal(pz.isButton(m.allAgents, app, m.doc), true);
  assert.equal(pz.button({ target: m.allAgents }, app, m.doc), true);
  assert.equal(m.el.style.transform, 'translate(0px, -40px) scale(1)');
  pz.wheel({ target: m.empty, deltaY: -100, deltaMode: 0, clientX: 500, clientY: 250, preventDefault() {}, stopPropagation() {} }, app, m.doc);
  assert.equal(pz.empty({ target: m.empty }, app, m.doc), true);
  assert.equal(m.el.style.transform, 'translate(0px, -40px) scale(1)');
  // With a control to stand for (Zoom out's step), empty space hands it back to the player.
  flow.panZoom[0].empty = { as: { sel: 'button[aria-label="Zoom out"]' } };
  const pz2 = createPanZoom({ flow, frameKeyOf: () => null });
  assert.deepEqual(pz2.empty({ target: m.empty }, { ...app, morphGen: 2 }, m.doc).as, { sel: 'button[aria-label="Zoom out"]' });
});

test('refit: a view made for a wider pane shows the same part of the map in a narrower one', () => {
  // Waypoint's map zoomed into Caldova IQ, captured in a 1118×500 pane, shown in a 706×500 one (a 1512×982 display at 2x).
  const v = { x: -84, y: -90, k: 0.75 }, from = { w: 1118, h: 500 }, to = { w: 706, h: 500 };
  const r = refit(v, from, to);
  assert.ok(Math.abs(r.k - 0.75 * 706 / 1118) < 1e-9);
  // The map's point at the middle stays at the middle.
  const mid = (p, view) => [(p.w / 2 - view.x) / view.k, (p.h / 2 - view.y) / view.k];
  mid(to, r).forEach((c, i) => assert.ok(Math.abs(c - mid(from, v)[i]) < 1e-9));
  // The same size: untouched.
  assert.equal(refit(v, from, { ...from }), v);
});

test('a window switched in place refits the map, also after a morph puts the captured view back', () => {
  const m = mapPage(), pane = m.doc.querySelector(m.PANE);
  const flow = { panZoom: [{ app: 'w', pane: m.PANE, sel: m.SEL, rules: [] }] };
  // Captured in a 1000×500 pane (the recorded window).
  const pz = createPanZoom({ flow, frameKeyOf: () => null, recorded: () => ({ w: 1000, h: 500 }) });
  const app = { id: 'w', state: 's1', morphGen: 1 };
  pz.land(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 0px) scale(1)');
  // Her laptop plugged into a 1080p display at 2x: the pane is 800 wide.
  pane.clientWidth = 800;
  pz.resize(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 50px) scale(0.8)');
  // A step's morph swaps the captured screen back in (its transform, a new generation): it lands fitted from the capture.
  m.el.style.transform = 'translate(0px, 0px) scale(1)'; app.morphGen = 2;
  pz.land(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 50px) scale(0.8)');
  // And back to the laptop.
  pane.clientWidth = 1000;
  pz.resize(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 0px) scale(1)');
});

test('a step that lands before the captured window size is known leaves the map alone, then fits it once it is', () => {
  const m = mapPage(), pane = m.doc.querySelector(m.PANE);
  const flow = { panZoom: [{ app: 'w', pane: m.PANE, sel: m.SEL, rules: [] }] };
  // Captured in a 1000×500 pane; shown in an 800 wide one (1080p at 2x). The size arrives after the step lands.
  let known = null;
  const pz = createPanZoom({ flow, frameKeyOf: () => null, recorded: () => known });
  const app = { id: 'w', state: 's1', morphGen: 1 };
  pane.clientWidth = 800;
  pz.land(app, m.doc);
  // Not read yet: the captured view isn't taken as made for this pane, and nothing marks it so.
  assert.equal(m.el.style.transform, 'translate(0px, 0px) scale(1)');
  assert.equal(m.el.__d1pz, undefined);
  known = { w: 1000, h: 500 };
  pz.resize(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 50px) scale(0.8)');
});

test("a screen with its own view, reached before its recorded window is known, lands as a direct open does", () => {
  const m = mapPage(), pane = m.doc.querySelector(m.PANE);
  const flow = { panZoom: [{ app: 'w', pane: m.PANE, sel: m.SEL, rules: [], views: { s5: { dy: -40 } } }] };
  const open = rec => { m.el.style.transform = 'translate(0px, 0px) scale(1)'; delete m.el.__d1pz; return createPanZoom({ flow, frameKeyOf: () => null, recorded: () => rec() }); };
  pane.clientWidth = 800;
  // Opened directly: the capture's window known from the start.
  const direct = open(() => ({ w: 1000, h: 500 }));
  direct.land({ id: 'w', state: 's5', morphGen: 1 }, m.doc);
  const want = m.el.style.transform;
  assert.equal(want, 'translate(0px, 10px) scale(0.8)');
  // By Alt+N: the window is loading when it lands, known by the layout pass after; landing again changes nothing.
  let rec = null;
  const pz = open(() => rec), app = { id: 'w', state: 's5', morphGen: 1 };
  pz.land(app, m.doc);
  assert.equal(m.el.style.transform, 'translate(0px, 0px) scale(1)');
  rec = { w: 1000, h: 500 };
  pz.resize(app, m.doc);
  pz.land(app, m.doc);
  assert.equal(m.el.style.transform, want);
});
