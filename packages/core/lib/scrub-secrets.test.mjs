import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scrubSecrets } from './scrub-secrets.mjs';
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

test('the same input always gives the same text, and a second pass changes nothing', () => {
  const once = scrubSecrets(frame);
  assert.equal(scrubSecrets(frame), once);
  const stats = {};
  assert.equal(scrubSecrets(once, stats), once);
  assert.equal(stats.count || 0, 0);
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
  assert.equal(scrubSecrets(scrubSecrets(short)), scrubSecrets(short));
  const attr = `<div data-props="{&quot;apiKey&quot;:&quot;${P.mcpKey}&quot;}">`;
  const html = scrubSecrets(attr);
  assert.ok(!html.includes(P.mcpKey.slice(-10)));
  assert.match(html, /^<div data-props="\{&quot;apiKey&quot;:&quot;\S{32}&quot;\}">$/);
});
