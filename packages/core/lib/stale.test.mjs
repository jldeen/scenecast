import test from 'node:test';
import assert from 'node:assert/strict';
import { ERROR_RE, EMPTY_RE, staleOn } from './stale.mjs';

test('error banners and empty states are told by their words', () => {
  for (const t of ['Optimization run details couldn\u2019t be loaded Network Error', 'Something went wrong', 'Failed to load agents']) assert.ok(ERROR_RE.test(t), t);
  for (const t of ['No results found', 'No data', 'There are no agents yet', 'Nothing to show']) assert.ok(EMPTY_RE.test(t), t);
  for (const t of ['Succeeded', 'No-code agent builder', 'There are 5 runs', 'Notifications']) assert.ok(!ERROR_RE.test(t) && !EMPTY_RE.test(t), t);
});

test('staleOn reads a page: an error banner and a turning spinner, only when shown', () => {
  const box = { width: 100, height: 20, top: 10, bottom: 30 };
  const el = (sel, text, shown = true) => ({ sel, innerText: text, children: [], className: '', localName: 'div', getAttribute: k => (k === 'role' && sel.includes('progressbar') ? 'progressbar' : null), closest: () => null, getBoundingClientRect: () => shown ? box : { width: 0, height: 0, top: 0, bottom: 0 } });
  const page = els => ({ defaultView: { innerHeight: 900, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }) }, querySelectorAll: q => els.filter(e => q.split(',').some(p => e.sel === p || (p === 'div' && e.sel === 'div'))) });
  assert.deepEqual(staleOn(page([el('[role=alert]', "Optimization run details couldn't be loaded Network Error")])), { error: "Optimization run details couldn't be loaded Network Error" });
  assert.deepEqual(staleOn(page([el('[role=progressbar]', '')])), { spinner: 'progressbar' });
  assert.equal(staleOn(page([el('[role=progressbar]', '', false), el('div', 'Run details')])), null);
  // A run count still loading in a table row is the screen not done; a running job's icon there isn't.
  const inRow = (text) => ({ ...el('[role=progressbar]', ''), closest: q => /tr/.test(q) ? {} : null, parentElement: { innerText: text } });
  assert.deepEqual(staleOn(page([inRow('Loading...')])), { spinner: 'progressbar' });
  assert.equal(staleOn(page([inRow('Running')])), null);
  assert.deepEqual(staleOn(page([el('div', 'Loading...')])), { spinner: 'Loading...' });
});
