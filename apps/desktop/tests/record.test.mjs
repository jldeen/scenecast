// The Record screen's rules (ui/record.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainQuotes, preflightDue, startsAfterCheck } from '../ui/record.js';

test('a step edited with smart quotes on names what it named before; say lines and a quote in a quote keep theirs', () => {
  assert.equal(plainQuotes('- Click “Message Cowork"'), '- Click "Message Cowork"');
  assert.equal(plainQuotes('  Lands on: copilot-02 · “Message Cowork”'), '  Lands on: copilot-02 · "Message Cowork"');
  assert.equal(plainQuotes('> “Thank you, Arun.”'), '> “Thank you, Arun.”');
  assert.equal(plainQuotes('- Type “Say "hi" to Seth” in "Message"'), '- Type “Say "hi" to Seth” in "Message"');
  assert.equal(plainQuotes('## Beat 1\n- Click “Plugins”\n> It’s “late”.'), '## Beat 1\n- Click "Plugins"\n> It’s “late”.');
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
