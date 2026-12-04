import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scrubSecrets, scrubValue, recordMade, wholeAt, MADE_FILE } from './scrub-secrets.mjs';
import { scan } from '@stuntdouble/checks/secrets.mjs';

// Planted secrets, put together here so this file holds none.
const r = (n, set = 'Ab3Xk9Qz7Lm2Pw5R') => Array.from({ length: n }, (_, i) => set[(i * 7 + n) % set.length]).join('');
const P = {
  bearer: r(40) + '.' + r(12),
  mcpKey: r(32),
  password: 'Pw' + r(14),
  github: 'gh' + 'p_' + r(36),
  stripe: 's' + 'k_live_' + r(24),
  jwt: 'ey' + 'J' + r(20) + '.ey' + 'J' + r(30) + '.' + r(24),
  urlPassword: r(12),
  sig: r(40),
  basic: Buffer.from('jessica:' + r(18)).toString('base64'),
  keyBody: r(64),
};
// A backend message the way a recorder sees it: JSON with JSON inside a string.
const inner = JSON.stringify({
  mcpServers: { tools: { url: 'https://tools.example.com/mcp', headers: { Authorization: 'Bearer ' + P.bearer, 'x-api-key': P.mcpKey } } },
  env: { DB_PASSWORD: P.password, GITHUB_TOKEN: P.github, STRIPE: P.stripe },
  note: 'PIP_INDEX_URL=https://jessica:' + P.urlPassword + `@pypi.example.com/simple and Basic ${P.basic}`,
  link: `https://files.example.com/a.png?sv=1&sig=${P.sig}`,
  preview: P.jwt,
  pem: '-----BEGIN ' + 'PRIVATE KEY-----\n' + P.keyBody + '\n-----END PRIVATE KEY-----',
});
const frame = JSON.stringify({ c: 1, d: 'down', s: inner });

test('every planted credential is gone, the JSON still parses, and nothing reads "redacted"', () => {
  const stats = {};
  const out = scrubSecrets(frame, stats);
  for (const [name, v] of Object.entries(P)) assert.ok(!out.includes(v.slice(-10)), `${name} left a part of itself`);
  const msg = JSON.parse(JSON.parse(out).s);
  assert.match(msg.mcpServers.tools.headers.Authorization, /^Bearer \S{40,}$/);
  assert.equal(msg.mcpServers.tools.headers['x-api-key'].length, P.mcpKey.length);
  assert.match(msg.note, /^PIP_INDEX_URL=https:\/\/jessica:\S{12}@pypi\.example\.com\/simple/);
  assert.doesNotMatch(out, /redacted/i);
  assert.ok(stats.count >= Object.keys(P).length);
});

test('the secret scan finds the planted credentials before and nothing after', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scrub-secrets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'before.jsonl'), frame);
  assert.ok(scan([dir]).length > 0);
  writeFileSync(join(dir, 'before.jsonl'), scrubSecrets(frame));
  assert.deepEqual(scan([dir]), []);
});

test('the same input always gives the same text, and a second pass that knows what the first made changes nothing', () => {
  const first = {};
  const once = scrubSecrets(frame, first);
  assert.equal(scrubSecrets(frame), once);
  const again = { known: first.made };
  assert.equal(scrubSecrets(once, again), once);
  assert.equal(again.count || 0, 0);
});

test('a quoted value is changed whole, past an escaped character in it, and each JSON depth of it is recorded', () => {
  const pw = 'Ab3Xk9Qz' + '\\\\' + 'q7Lm2Pw5';
  const st = {}; const out = scrubSecrets(`<pre>{"password":"${pw}"}</pre>`, st);
  const made = /"password":"([^"]+)"/.exec(out)[1];
  assert.ok(!out.includes('Ab3Xk9Qz') && !out.includes('q7Lm2Pw5') && made.includes('\\\\'));
  assert.ok(st.made.has(made) && st.made.has(JSON.parse(`"${made}"`)));
});

test('the same new value scrubbed twice with shared stats is changed the same way both times', () => {
  const st = {}; const a = scrubSecrets(`x ${P.jwt} y`, st), b = scrubSecrets(`x ${P.jwt} y`, st);
  assert.equal(a, b);
  assert.equal(a.split('.').length, `x ${P.jwt} y`.split('.').length);
});

test('a value made is left only as a whole value: a signature that starts with one is changed', () => {
  const st = {}; const made = /sig=([^&"]+)/.exec(scrubSecrets(`?sv=1&sig=${P.sig}`, st))[1];
  const longer = `?sv=1&sig=${made}!${r(12)}`;
  assert.notEqual(scrubSecrets(longer, { known: st.made }), longer);
  assert.equal(scrubSecrets(`?sv=1&sig=${made}`, { known: st.made }), `?sv=1&sig=${made}`);
});

test('a credential under an environment-variable name is found by the secret scan and changed by the scrub', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scrub-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sb = 's' + 'bp_' + r(40, '0123456789abcdef'), pw = r(43);
  const text = JSON.stringify({ env: { SUPABASE_ACCESS_TOKEN: sb, PLAYWRIGHT_MCP_EXTENSION_TOKEN: pw, revision_token: r(16, '0123456789abcdef') } }) + `\nMY_SERVICE_KEY=${r(24)}\n`;
  writeFileSync(join(dir, 'a.json'), text);
  const found = scan([dir]);
  assert.equal(found.filter(f => /environment/.test(f.rule)).length, 3, 'each credential under an env name');
  assert.ok(!found.some(f => f.preview.includes('revision')), 'a lowercase id field is not one');
  const out = scrubSecrets(text), env = JSON.parse(out.split('\n')[0]).env;
  assert.ok(env.SUPABASE_ACCESS_TOKEN !== sb && env.PLAYWRIGHT_MCP_EXTENSION_TOKEN !== pw && !out.includes(pw));
  writeFileSync(join(dir, 'a.json'), out);
  assert.deepEqual(scan([dir]).filter(f => /environment/.test(f.rule)), []);
});

test('a value that only looks neutral is changed: it is left only when a scrub made it', () => {
  const st = {};
  const made = JSON.parse(scrubSecrets(JSON.stringify({ password: P.password }), st)).password;
  const looks = JSON.stringify({ password: made });
  assert.notEqual(scrubSecrets(looks), looks, 'no record: changed');
  assert.equal(scrubSecrets(looks, { known: new Set([made]) }), looks, 'in the record: left');
});

test('ordinary text and placeholders stay as they are', () => {
  const plain = [
    'Basic Internationalization support', 'The Bearer Authentication guide', 'Enter your password to continue',
    JSON.stringify({ password: 'Enter your password', apiKey: '${OPENAI_API_KEY}', token: '<your-token>', secret: '********', max_tokens: 4096, tokens: 'abcdefghijkl' }),
    JSON.stringify({ password: 'Password', 'labels.password': 'Passwort', authorization: 'Authorization', credentials: 'same-origin', token_url: 'https://login.example.com/oauth2/token' }),
    'https://example.com/docs?page=2&sort=name', 'postgres://localhost:5432/app',
  ].join('\n');
  assert.equal(scrubSecrets(plain), plain);
});

test('a value written with escaped slashes, or as JSON in an HTML attribute, is scrubbed whole', () => {
  const head = r(10), tail = r(12, 'Zk4Wq8Ny2Ub6Hc3T');
  const escaped = `{"api_key":"${head}\\/${tail}"}`;
  const out = scrubSecrets(escaped);
  assert.ok(!out.includes(head) && !out.includes(tail));
  assert.match(JSON.parse(out).api_key, /^\S{10}\/\S{12}$/);
  const short = `{"api_key":"${head}\\/ab"}`;
  assert.match(JSON.parse(scrubSecrets(short)).api_key, /^\S{10}\/\S{2}$/);
  const st = {}; const once = scrubSecrets(short, st);
  assert.equal(scrubSecrets(once, { known: st.made }), once);
  const attr = `<div data-props="{&quot;apiKey&quot;:&quot;${P.mcpKey}&quot;}">`;
  const html = scrubSecrets(attr);
  assert.ok(!html.includes(P.mcpKey.slice(-10)));
  assert.match(html, /^<div data-props="\{&quot;apiKey&quot;:&quot;\S{32}&quot;\}">$/);
});

test("a recorder's ids and markers come through untouched", () => {
  const marks = [
    '<div data-sdn="123" data-sd-anchor="12 0 38 0 200 38" data-sd-fit="1107 500 world 2">',
    '<img src="d1res://4"><iframe src="d1frame://f0"></iframe><style data-d1-hcss="h12">.a{}</style>',
    JSON.stringify({ id: 'cmx6inl3i1798', key: 'main', n: 17, urls: ['https://cdn.example.com/app.3f9a1c.css'] }),
  ].join('\n');
  assert.equal(scrubSecrets(marks), marks);
});

test('what a scrub made is kept in the tree\'s record, merged and sorted', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scrub-made-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = {}, b = {};
  scrubSecrets('Authorization: Bearer ' + P.bearer, a); recordMade(dir, a);
  scrubSecrets(JSON.stringify({ apiKey: P.mcpKey }), b); recordMade(dir, b); recordMade(dir, b);
  const kept = JSON.parse(readFileSync(join(dir, MADE_FILE), 'utf8'));
  assert.deepEqual(kept, [...a.made, ...b.made].sort());
  assert.ok(!JSON.stringify(kept).includes(P.bearer.slice(0, 10)));
});

test('a private key goes whole with its BEGIN and END lines; markup around it stays', () => {
  const pem = '<pre>-----BEGIN ' + 'PRIVATE KEY-----<br>' + P.keyBody + '<br>-----END PRIVATE KEY-----</pre>';
  const out = scrubSecrets(pem);
  assert.doesNotMatch(out, /PRIVATE KEY/);
  assert.ok(!out.includes(P.keyBody.slice(-10)));
  assert.match(out, /^<pre>-----\S+ \S+ \S+-----<br>\S+<br>-----\S+ \S+ \S+-----<\/pre>$/);
});

test('no byte of a value written as %HH is left, and no value is emptied', () => {
  const enc = '%7Bp%40ss%21%7D' + r(10);
  const out = scrubSecrets('https://jessica:' + enc + '@db.example.com/');
  const bytes = s => (s.match(/%[0-9A-Fa-f]{2}/g) || []).join('');
  assert.equal(bytes(out).length, bytes(enc).length);
  assert.notEqual(bytes(out), bytes(enc));
  assert.ok(!out.includes(enc) && !out.includes(r(10)));
  assert.match(out, /^https:\/\/jessica:\S{25}@db\.example\.com\/$/);
});

test('a password is a credential unless it is a plain word, and only whole values are recorded', () => {
  assert.notEqual(scrubSecrets('{"password":"hunter-two-again"}'), '{"password":"hunter-two-again"}');
  assert.equal(scrubSecrets('{"password":"Passwort"}'), '{"password":"Passwort"}');
  const st = {};
  const out = scrubSecrets(JSON.stringify({ password: 'Summer' + '2024!Rain', auth: 'Bearer ' + r(26) + '==' }), st);
  const pw = JSON.parse(out).password;
  assert.ok(st.made.has(pw), 'the whole password');
  assert.ok(![...st.made].some(v => v !== pw && pw.startsWith(v)), 'never a part of it');
  assert.ok([...st.made].some(v => v.endsWith('==')) && ![...st.made].some(v => !v.endsWith('=') && v.length >= 26));
});

test('a whole value ends where the build reads it ending, the same in quotes, after an escaped slash and in a URL', () => {
  assert.equal(wholeAt(`{"password":"Qx'Wplm8472"}`, 13), "Qx'Wplm8472");
  assert.equal(wholeAt(`{"api_key":"xY\\/4Rt8Bn1V"}`, 12), 'xY\\/4Rt8Bn1V');
  assert.equal(wholeAt(`{\\"password\\":\\"Ab3\\"x`, 16), 'Ab3');
  assert.equal(wholeAt('?token=Ab3Xk9Qz7Lm&sv=1', 7), 'Ab3Xk9Qz7Lm');
  assert.equal(wholeAt("title='Bearer Ab3Xk9!Qz'", 14), 'Ab3Xk9!Qz');
  assert.equal(wholeAt('?sig=Ab3Xk9Qz7Lm#icon', 5), 'Ab3Xk9Qz7Lm');
  assert.equal(wholeAt('{"password":"Ab3\\\\qXk9"}', 13), 'Ab3\\\\qXk9');
  assert.equal(wholeAt('password=Ab3\\\\qXk9', 9), 'Ab3');
  // A different credential that starts with a value made reads as itself, not as the value made.
  const st = {}; const out = scrubSecrets(JSON.stringify({ password: P.password }), st); const made = JSON.parse(out).password;
  assert.ok(!st.made.has(wholeAt(`password=${made}Zz99`, 9)));
});

test('a key wrapped in short lines, a punctuation-only URL password and a token after an escaped line break are scrubbed too', () => {
  const lines = P.keyBody.match(/.{1,4}/g);
  const pem = '<pre>-----BEGIN ' + 'PRIVATE KEY-----<br>' + lines.join('<br>') + '<br>-----END PRIVATE KEY-----</pre>';
  const out = scrubSecrets(pem);
  assert.equal(out.split('<br>').length, pem.split('<br>').length);
  assert.ok(lines.filter(l => out.split('<br>').includes(l)).length <= 1, 'the key lines are changed');
  const pw = '!#$*()+!#';
  assert.ok(!scrubSecrets('ftp://jessica:' + pw + '@files.example.com/').includes(pw));
  const json = JSON.stringify({ text: 'curl -H "Authorization:\nBearer ' + P.bearer + '"\n' + P.github });
  const s = scrubSecrets(json);
  assert.ok(!s.includes(P.bearer.slice(0, 10)) && !s.includes(P.github.slice(-10)));
  assert.equal(JSON.parse(s).text.split('\n').length, 3);
});

test('a hover operation keeps its structure, and a value under a credential-named attribute is scrubbed', () => {
  const op = { ops: [{ sel: '#a', set: { 'data-secret': P.mcpKey, title: 'Open settings' }, was: { 'data-secret': null } }] };
  const out = scrubValue(op);
  assert.ok(!JSON.stringify(out).includes(P.mcpKey.slice(-10)));
  assert.equal(out.ops[0].set['data-secret'].length, P.mcpKey.length);
  assert.equal(out.ops[0].set.title, 'Open settings');
  assert.deepEqual(out.ops[0].was, { 'data-secret': null });
});
