// The Record screen's rules (ui/record.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainQuotes, preflightDue, startsAfterCheck, asksLeft } from '../ui/record.js';

test('a step edited with smart quotes on names what it named before; pairs the engine reads stay as they are', () => {
  assert.equal(plainQuotes('- Click “Message Cowork"'), '- Click "Message Cowork"');
  assert.equal(plainQuotes('- Click "Message Cowork”'), '- Click "Message Cowork"');
  assert.equal(plainQuotes('> “Thank you, Arun.”'), '> “Thank you, Arun.”');
  // Pairs the engine reads: curly, a straight quote in a curly pair, curly quotes in a straight pair.
  for (const l of ['- Click “Plugins”', '- Type “Say "hi" to Seth” in "Message"', '- Type "Summarize the “Q3 report” email" in "Message"', '  Lands on: s · "Re: “Budget” review"']) assert.equal(plainQuotes(l), l);
});

test('the quiet pre-show check runs again two minutes after the last one ended, not after it started', () => {
  const t0 = 1_000_000;
  assert.equal(preflightDue(null, t0), true);
  // A check that took three minutes has just ended: it doesn't start itself again.
  assert.equal(preflightDue({ startedAt: t0, endedAt: t0 + 180000 }, t0 + 181000), false);
  assert.equal(preflightDue({ startedAt: t0, endedAt: t0 + 180000 }, t0 + 301000), true);
});

test('a passing check starts the recording only when asked to, and only for the plan it checked', () => {
  const pass = { stops: [], marks: [{ beat: 2 }] }, plan = '## Beat 1\n- Click "Plugins"';
  assert.equal(startsAfterCheck({ on: true, outcome: pass, checked: plan, plan }), true);
  assert.equal(startsAfterCheck({ on: false, outcome: pass, checked: plan, plan }), false);
  assert.equal(startsAfterCheck({ on: true, outcome: { stops: [{ beat: 1 }], marks: [] }, checked: plan, plan }), false);
  assert.equal(startsAfterCheck({ on: true, outcome: pass, checked: plan, plan: plan + '\n- Press Enter' }), false);
  assert.equal(startsAfterCheck({ on: true, outcome: null, checked: plan, plan }), false);
});

test('a change left out of the plan stays listed until that very step is back, not a hover on the same control', () => {
  const flag = { kind: 'needs-ok', text: 'Click "Enable Sync" in Tasks: it turns Sync on…', target: 'Enable Sync', step: 'Click "Enable Sync"' };
  assert.equal(asksLeft([flag], [{ text: 'Hover over "Enable Sync"' }]).length, 1);
  assert.equal(asksLeft([flag], [{ text: 'Click "Enable Sync"' }]).length, 0);
  // An older flag, with only the control's name.
  assert.equal(asksLeft([{ kind: 'needs-ok', target: 'Enable Sync' }], [{ text: 'Click "Enable Sync"' }]).length, 0);
});

test('a passing check waits for her choice on a line that doesn\u2019t match her tenant; a changed line isn\u2019t a changed plan', () => {
  const plan = '## Beat 1\n- Click "Plugins"\n> It costs about $35,000.', said = plan.replace('$35,000', '$0');
  const pass = { stops: [], marks: [], claims: [{ key: 'k', verdict: 'differs' }] };
  assert.equal(startsAfterCheck({ on: true, outcome: pass, checked: plan, plan }), false);
  assert.equal(startsAfterCheck({ on: true, outcome: { ...pass, claims: [{ key: 'k', verdict: 'differs', choice: 'line' }] }, checked: plan, plan: said }), true);
  assert.equal(startsAfterCheck({ on: true, outcome: { ...pass, claims: [{ key: 'k', verdict: 'unchecked' }] }, checked: plan, plan }), true);
});
