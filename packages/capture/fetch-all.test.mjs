import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchEveryTarget } from './fetch-all.mjs';

// A DevTools connection that answers every call, except Fetch.enable on the sessions in `failOn` (and with "wasn't
// found", as Chrome says for a target kind with no Fetch, on those in `noFetch`; and "not found" for every call on
// those in `gone`: closed, before its detach arrives).
function fakeDevTools(failOn, noFetch = new Set(), gone = new Set()) {
  const sent = [];
  let socket = null;
  globalThis.fetch = async () => ({ json: async () => ({ webSocketDebuggerUrl: 'ws://fake' }) });
  globalThis.WebSocket = class {
    constructor() { socket = this; setTimeout(() => this.onopen && this.onopen()); }
    send(text) {
      const m = JSON.parse(text);
      sent.push(m);
      const error = gone.has(m.sessionId) ? { message: 'Session with given id not found.' } : m.method !== 'Fetch.enable' ? undefined : failOn.has(m.sessionId) ? { message: 'Fetch.enable failed' }
        : noFetch.has(m.sessionId) ? { message: "'Fetch.enable' wasn't found" } : undefined;
      setTimeout(() => this.onmessage({ data: JSON.stringify({ id: m.id, ...(error ? { error } : { result: {} }) }) }));
    }
    close() {}
  };
  const emit = (method, params) => socket.onmessage({ data: JSON.stringify({ method, params }) });
  return { sent, emit };
}

const settle = () => new Promise(r => setTimeout(r, 20));

test('a target whose interception fails stays paused, and set() says so', async () => {
  const realFetch = globalThis.fetch, realWS = globalThis.WebSocket;
  try {
    const { sent, emit } = fakeDevTools(new Set(['bad']));
    const tf = await fetchEveryTarget(1);
    await tf.set([{ urlPattern: '*', requestStage: 'Request' }]);
    const attach = sessionId => emit('Target.attachedToTarget', { sessionId, targetInfo: { targetId: sessionId, type: 'page', url: 'about:blank' }, waitingForDebugger: true });
    attach('good'); attach('bad');
    await settle();
    const resumed = sent.filter(m => m.method === 'Runtime.runIfWaitingForDebugger').map(m => m.sessionId);
    assert.deepEqual(resumed, ['good']);
    await assert.rejects(tf.set([{ urlPattern: '*', requestStage: 'Request' }]), /Fetch\.enable failed/);
    // Gone before its Fetch started: nothing left to guard.
    emit('Target.detachedFromTarget', { sessionId: 'bad' });
    await tf.set([{ urlPattern: '*', requestStage: 'Request' }]);
    await tf.close();
  } finally {
    globalThis.fetch = realFetch; globalThis.WebSocket = realWS;
  }
});

test("a target kind with no Fetch (a page's own worker) goes on as before, and set() doesn't fail for it", async () => {
  const realFetch = globalThis.fetch, realWS = globalThis.WebSocket;
  try {
    const { sent, emit } = fakeDevTools(new Set(), new Set(['worker']));
    const tf = await fetchEveryTarget(1);
    await tf.set([{ urlPattern: '*', requestStage: 'Request' }]);
    emit('Target.attachedToTarget', { sessionId: 'worker', targetInfo: { targetId: 'worker', type: 'worker', url: 'blob:x' }, waitingForDebugger: true });
    await settle();
    assert.deepEqual(sent.filter(m => m.method === 'Runtime.runIfWaitingForDebugger').map(m => m.sessionId), ['worker']);
    await tf.set([{ urlPattern: '*', requestStage: 'Request' }]);
    await tf.close();
  } finally {
    globalThis.fetch = realFetch; globalThis.WebSocket = realWS;
  }
});

test('workers() lists the service and shared workers attached now, each with its own exec', async () => {
  const realFetch = globalThis.fetch, realWS = globalThis.WebSocket;
  try {
    const { sent, emit } = fakeDevTools(new Set());
    const tf = await fetchEveryTarget(1);
    const attach = (sessionId, type, url) => emit('Target.attachedToTarget', { sessionId, targetInfo: { targetId: sessionId, type, url }, waitingForDebugger: false });
    attach('sw', 'service_worker', 'https://a.example/sw.js'); attach('sh', 'shared_worker', 'https://b.example/s.js'); attach('pg', 'page', 'https://a.example/'); attach('gone', 'service_worker', 'https://a.example/old.js');
    emit('Target.detachedFromTarget', { sessionId: 'gone' });
    await settle();
    const ws = tf.workers();
    assert.deepEqual(ws.map(w => [w.type, w.url]), [['service_worker', 'https://a.example/sw.js'], ['shared_worker', 'https://b.example/s.js']]);
    await ws[0].exec('1');
    assert.deepEqual(sent.filter(m => m.method === 'Runtime.evaluate').map(m => [m.sessionId, m.params.expression]), [['sw', '1']]);
    await tf.close();
  } finally {
    globalThis.fetch = realFetch; globalThis.WebSocket = realWS;
  }
});

test('a target that closes while set() turns interception on (its detach not here yet) is gone, not a failure', async () => {
  const realFetch = globalThis.fetch, realWS = globalThis.WebSocket;
  try {
    const gone = new Set();
    const { emit } = fakeDevTools(new Set(), new Set(), gone);
    const tf = await fetchEveryTarget(1);
    emit('Target.attachedToTarget', { sessionId: 'popup', targetInfo: { targetId: 'popup', type: 'page', url: 'about:blank' }, waitingForDebugger: true });
    await settle();
    gone.add('popup');
    await tf.set([{ urlPattern: '*', requestStage: 'Request' }]);
    await tf.close();
  } finally {
    globalThis.fetch = realFetch; globalThis.WebSocket = realWS;
  }
});
