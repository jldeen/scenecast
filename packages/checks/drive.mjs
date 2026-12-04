// Driving the replica as a person does, shared by the checks (fidelity.mjs, walk.mjs): find a control the player
// knows by its matcher, bring it on screen with the wheel and click it with the mouse; wait for the replica to settle.
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The presenter keys' modifier: ⌥ on the Mac, Ctrl+Alt on Windows.
export const MOD = process.platform === 'win32' ? 'Control+Alt+' : 'Alt+';
export const idle = page => page.evaluate(() => window.d1.idle());
export const stateOf = async (page, app) => (await page.evaluate(() => window.d1.state)).states[app];
// Where a matcher's element is, in window coordinates ({ x, y } its middle, w, h), or null.
export const locate = (page, m, app) => page.evaluate(([m, app]) => window.d1.locate(m, app), [m, app]);
// Wheel-scrolls until the matcher's element is on screen, then clicks its middle. False when it isn't there.
export async function clickOn(page, m, app) {
  let r = await locate(page, m, app);
  for (let i = 0; r && i < 10 && (r.y < 10 || r.y > page.viewportSize().height - 10); i++) { await page.mouse.move(page.viewportSize().width / 2, page.viewportSize().height / 2); await page.mouse.wheel(0, r.y - page.viewportSize().height / 2); await sleep(300); r = await locate(page, m, app); }
  if (!r || !r.w) return false;
  await page.mouse.move(r.x, r.y, { steps: 3 }); await sleep(80); await page.mouse.click(r.x, r.y); return true;
}
// Puts the cursor in a field, with a click unless it's there already.
export const focusIn = async (page, m, app) => { if (!(await page.evaluate(([m, a]) => window.d1.focused(m, a), [m, app]))) return clickOn(page, m, app); return true; };
