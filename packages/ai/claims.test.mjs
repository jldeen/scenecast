// Claims in her script, checked against her tenant's screens (claims.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valuesIn, wordsToNumber, claimsOf, claimFrom, judge, judgeAll, claimKey } from './claims.mjs';

test('values in words and digits: money, percents, counts and dates', () => {
  assert.equal(wordsToNumber('thirty-five thousand'), 35000);
  assert.equal(wordsToNumber('one hundred twenty'), 120);
  const v = s => valuesIn(s).map(x => [x.kind, x.value]);
  assert.deepEqual(v('about thirty-five thousand dollars in penalties'), [['money', 35000]]);
  assert.deepEqual(v('Chargeback: $70,146 from Brightline.'), [['money', 70146]]);
  assert.deepEqual(v('for $70K+, and who pays'), [['money', 70000]]);
  assert.deepEqual(v('ninety-two percent of them, and 13% more'), [['percent', 92], ['percent', 13]]);
  assert.deepEqual(v('three customer orders ship late'), [['count', 3]]);
  assert.deepEqual(v('from Nov 12 to November 26'), [['date', 1112], ['date', 1126]]);
  // Names and years aren't amounts: PO-450101, NRC-MB-2000, 2026.
  assert.deepEqual(v('PO-450101 for NRC-MB-2000 in 2026'), []);
});

const SCRIPT = `# Demo 1

## Beat 1 · Open
> Thank you, Arun. Hi everyone.
**Do:** Go to Teams.

## Beat 2 · The cost
> Copilot says the delay costs about thirty-five thousand dollars in penalties.
**Check before recording:** the Cost of Delay model shows the penalty.

> Three customer orders ship late.

> And it's {{cost.chargeback}} in chargebacks.
`;

test('the claims in a script: lines with a number or a claim, with their beat and check', () => {
  const c = claimsOf(SCRIPT);
  assert.deepEqual(c.map(x => [x.beat, x.line]), [[2, 1], [2, 2], [2, 3]]);
  assert.equal(c[0].check, 'the Cost of Delay model shows the penalty.');
  assert.equal(c[0].approx, true);
  assert.deepEqual(c[2].placeholders, ['cost.chargeback']);
  // The same claim keeps its key however the script around it changes.
  assert.equal(claimKey(c[0]), claimKey(claimsOf(SCRIPT.replace('Arun', 'Sam'))[0]));
});

test('a claim holds, differs (with what the tenant shows) or can\u2019t be checked before recording', () => {
  const [cost, orders, filled] = claimsOf(SCRIPT);
  const sc = lines => ({ headings: [], controls: [], items: lines.map((text, i) => ({ i, text })) });
  // Her number, on its screen (rounded: "about").
  assert.equal(judge(cost, [sc(['Penalty: $35,073', 'Late orders'])]).verdict, 'holds');
  // The tenant shows another one, next to the same thing.
  const d = judge(cost, [sc(['Cost of Delay', 'Penalties: $0', 'Freight: $1,200'])]);
  assert.deepEqual([d.verdict, d.shown[0].shown], ['differs', ['$0']]);
  assert.match(d.why, /\$0 where your line says thirty-five thousand/);
  // An amount about something else isn't taken for hers.
  assert.equal(judge(cost, [sc(['Freight: $1,200'])]).verdict, 'unchecked');
  // A count, by the noun she uses.
  assert.equal(judge(orders, [sc(['3 customer orders at risk'])]).verdict, 'holds');
  assert.equal(judge(orders, [sc(['5 customer orders at risk'])]).verdict, 'differs');
  // A beat that sends a prompt first: its line is about the answer, so the screens before it aren't compared.
  const later = judge(orders, [sc(['5 customer orders at risk'])], { later: true });
  assert.deepEqual([later.verdict, /after recording/.test(later.why)], ['unchecked', true]);
  assert.match(judge(filled, [sc(['$5'])]).why, /\{\{cost\.chargeback\}\}/);
  const all = judgeAll(claimsOf(SCRIPT), b => b === 2 ? { screens: [sc(['Penalties: $0'])] } : null);
  assert.deepEqual(all.map(x => x.verdict), ['differs', 'unchecked', 'unchecked']);
  // A scale word is part of its number, in digits as in words.
  assert.deepEqual(['$2 million', '35 thousand dollars', '1.5 million orders'].map(t => valuesIn(t).map(v => [v.kind, v.value, v.raw])),
    [[['money', 2e6, '$2 million']], [['money', 35000, '35 thousand dollars']], [['count', 1.5e6, '1.5 million']]]);
  assert.equal(judge(claimsOf('## B\n> We ship 1.5 million orders a year.')[0], [sc(['1.5M orders shipped'])]).verdict, 'holds');
  // Her figure about something else on the screen isn't hers: the penalties are $0.
  assert.equal(judge(cost, [sc(['Penalties: $0', 'Freight: $35,000'])]).verdict, 'differs');
  // Each value by its own words: swapped amounts don't hold; a range's two dates each find their own.
  const two = claimFrom('Penalties are $35,000 and freight is $1,200.');
  assert.equal(judge(two, [sc(['Penalties: $1,200', 'Freight: $35,000'])]).verdict, 'differs');
  assert.equal(judge(claimFrom('The delivery moved from November 12 to November 26.'), [sc(['Delivery moved from November 12 to November 26'])]).verdict, 'holds');
  // The one that differs is the one rewritten: freight's $0, not the penalties' before it.
  const repeat = judge(claimFrom('Penalties are $0 and freight is $0.'), [sc(['Penalties: $0', 'Freight: $100'])]);
  assert.deepEqual(repeat.shown.map(s => [s.claimed, s.at, s.shown]), [['$0', 32, ['$100']]]);
  // Cents stay with their amount; "one dollar" is an amount, a bare "one" isn't.
  assert.deepEqual(valuesIn('$1,234.56').map(v => [v.kind, v.value, v.raw]), [['money', 1234.56, '$1,234.56']]);
  assert.deepEqual([valuesIn('one dollar').map(v => [v.kind, v.value]), valuesIn('one of them')], [[['money', 1]], []]);
});

test('claims in any script format the plan reads, with its beats', () => {
  const table = '## Beat 1 \u00b7 Open\n\n| Do | Say |\n|---|---|\n| Open Teams | Hi everyone. |\n\n## Beat 2 \u00b7 Cost\n\n| Do | Say |\n|---|---|\n| Ask Copilot | The delay costs $35,000 in penalties. |\n';
  assert.deepEqual(claimsOf(table).map(c => [c.beat, c.text]), [[2, 'The delay costs $35,000 in penalties.']]);
  const said = 'Beat 1: Open\nSay: Hi everyone.\nBeat 2: Cost\nSay: Three customer orders ship late.\n';
  assert.deepEqual(claimsOf(`<!-- From: talk.txt -->\n\n${said}`, 'source.md').map(c => [c.beat, c.values[0].value]), [[2, 3]]);
});

// ---- Start from a brief (brief.mjs) ---------------------------------------------------------------------------------
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRIEF, draftFromBrief, lintScript, decide, storyEdits, claimsAfter, asShown, claimScreens } from './brief.mjs';
import { makeModel } from './model.mjs';
import { compileEdits, applyEdits, editSig } from '@stuntdouble/core/lib/edits.mjs';
import { buildDiff } from '@stuntdouble/core/lib/buildkey.mjs';
import { applyEditorOverrides, checkEditorOverrides } from '@stuntdouble/core/lib/overrides.mjs';

const demoDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sc-brief-'));
  mkdirSync(join(dir, 'data', 'snaps'), { recursive: true });
  return { dir, data: join(dir, 'data'), cfg: { apps: [{ id: 'teams', title: 'Microsoft Teams' }, { id: 'copilot', title: 'Microsoft 365 Copilot' }] } };
};

test('a brief becomes the story and the Do/Say script, with Copilot\u2019s questions and what the rules catch', async () => {
  const demo = demoDir();
  await assert.rejects(draftFromBrief({ demo, model: await makeModel({ kind: 'stub' }) }), /the brief is empty/);
  writeFileSync(join(demo.dir, 'brief.md'), BRIEF.replace('<name>, about <N> minutes', 'Supplier delay, about 4 minutes').replace('  1.\n', '  1. Kestrel posts a late shipment in Teams.\n').replace('  2.\n', '  2. Copilot says the delay costs $35,073!\n'));
  const r = await draftFromBrief({ demo, model: await makeModel({ kind: 'stub' }) });
  const text = readFileSync(join(demo.dir, 'brief-script.md'), 'utf8');
  assert.match(text, /^# Supplier delay\n\n## Beat 1 · Kestrel posts a late shipment in Teams\n\n> Kestrel posts a late shipment in Teams\.\n\n\*\*Do:\*\* /);
  assert.match(text, /\*\*Check before recording:\*\* the screen shows what this line says/);
  assert.deepEqual(r.questions, ['Who is watching, and what do they already know?']);
  assert.equal(r.claims, 1);
  assert.deepEqual(r.lint.map(x => x.why), ['no exclamation marks: calm and confident']);
  assert.deepEqual(lintScript('## B\n> It unlocks a seamless flow. Learn more, Jess.').map(x => x.why.split(':')[0]), ['"unlocks" is hype', '"Learn more" sells it', 'say "Jessica"']);
});

test('her choice for a claim that doesn\u2019t hold: her line says the tenant\u2019s figure, or a story rule shows hers', async () => {
  const demo = demoDir();
  const line = 'Copilot says the delay costs about thirty-five thousand dollars in penalties.';
  writeFileSync(join(demo.dir, 'brief-script.md'), `# D\n\n## Beat 1 · Open\n> Hi.\n\n## Beat 2 · Cost\n> ${line}\n`);
  writeFileSync(join(demo.dir, 'plan.md'), `# D\n## Beat 2 · Cost\n- Go to copilot\n> ${line}\n`);
  writeFileSync(join(demo.dir, 'script.md'), `# D\n## Beat 2 · Cost\n**Do:** \u2325F\n> ${line}\n`);
  const claims = [{ key: 'k1', beat: 2, text: line, verdict: 'differs', shown: [{ claimed: 'thirty-five thousand dollars', shown: ['$0'] }] }];
  assert.throws(() => decide(demo, 'k1', 'maybe', claims), /data, line or rule/);
  // The script the plan was made from has it word for word, but not as it's checked: formatting inside it. Hers to
  // change; nothing is written.
  writeFileSync(join(demo.dir, 'plan-script.md'), `<!-- From: brief-script.md -->\n\n## Beat 2 \u00b7 Cost\n> Copilot says the delay costs about **thirty-five thousand dollars** in penalties.\n`);
  assert.throws(() => decide(demo, 'k1', 'line', claims), /word for word/);
  assert.match(readFileSync(join(demo.dir, 'plan.md'), 'utf8'), /thirty-five thousand dollars/);
  // Run on over two > lines (one line to the plan), its value split between them: changed where it is.
  writeFileSync(join(demo.dir, 'plan-script.md'), `<!-- From: brief-script.md -->\n\n## Beat 2 \u00b7 Cost\n> Copilot says the delay costs about thirty-five\n> thousand dollars in penalties.\n`);
  decide(demo, 'k1', 'line', claims);
  assert.match(readFileSync(join(demo.dir, 'plan-script.md'), 'utf8'), /> Copilot says the delay costs about \$0 in penalties\./);
  for (const f of ['brief-script.md', 'plan.md', 'script.md']) assert.match(readFileSync(join(demo.dir, f), 'utf8'), /costs about \$0 in penalties\./, f);
  assert.equal(JSON.parse(readFileSync(join(demo.dir, 'claims.json'), 'utf8')).claims.k1.choice, 'line');
  // Only the value that differs changes, not other numbers with its digits; a count is never a story rule.
  const days = 'In 3 days we saved $35,000 on late orders.';
  for (const f of ['plan.md', 'plan-script.md']) writeFileSync(join(demo.dir, f), `${f === 'plan.md' ? '' : '<!-- From: talk.md -->\n\n'}# D\n## Beat 2 · Cost\n> ${days}\n`);
  const dc = [{ key: 'k3', beat: 2, text: days, verdict: 'differs', shown: [{ claimed: '3', kind: 'count', shown: ['5'] }] }];
  decide(demo, 'k3', 'line', dc);
  assert.match(readFileSync(join(demo.dir, 'plan.md'), 'utf8'), /> In 5 days we saved \$35,000 on late orders\./);
  assert.throws(() => decide(demo, 'k3', 'rule', dc), /can\u2019t change a count/);

  // A story rule: on the beat's recorded screens and the answer streamed into them, $0 becomes hers; nowhere else.
  writeFileSync(join(demo.dir, 'plan-script.md'), `<!-- From: brief-script.md -->\n\n# D\n\n## Beat 1 · Open\n> Hi.\n\n## Beat 2 · Cost\n> ${line}\n`);
  const k2 = claimKey(claimsOf(readFileSync(join(demo.dir, 'plan-script.md'), 'utf8'))[0]);
  decide(demo, k2, 'rule', [{ ...claims[0], key: k2 }]);
  writeFileSync(join(demo.dir, 'data', 'snaps', 'a.html'), '<p>Hi</p>');
  writeFileSync(join(demo.dir, 'data', 'snaps', 'b.html'), '<p>Penalties: $0 · fee $0.50</p>');
  const flow = { states: { a: { app: 'copilot', snap: 'a' }, b: { app: 'copilot', snap: 'b' } }, path: [{ checkpoint: 'a' }, { checkpoint: 'b' }],
    beats: [{ active: 'copilot', states: { copilot: 'a' } }, { active: 'copilot', states: { copilot: 'a' } }, { active: 'copilot', states: { copilot: 'b' } }], streams: { s1: { to: 'b' } } };
  const edits = await storyEdits(demo, flow);
  assert.deepEqual(edits, [{ replace: ['$0', '$35,000'], in: ['b', 'stream:s1'], whole: true, story: k2 }]);
  assert.equal(applyEdits('Penalties: $0 · fee $0.50', compileEdits(edits), 'b'), 'Penalties: $35,000 · fee $0.50');
  assert.equal(applyEdits('Penalties: $0', compileEdits(edits), 'a'), 'Penalties: $0');
  assert.equal(applyEdits('Penalties: $0', compileEdits(edits), 'stream:s1'), 'Penalties: $35,000');
  // Served before the next build, as the replica's server applies it: whole values still.
  assert.equal(applyEdits('Penalties: $0 · fee $0.50', compileEdits(buildDiff(null, { edits: edits.map(editSig) }).serveEdits), 'b'), 'Penalties: $35,000 · fee $0.50');
  // Saved as claims --after saves them. The rule shows her figure on the recorded screens: a rule.
  writeFileSync(join(demo.dir, 'flow.editor.json'), JSON.stringify({ version: 1, edits }));
  // Once built in, its screens show her figure: the rule is kept as it was, not lost.
  writeFileSync(join(demo.dir, 'data', 'snaps', 'b.html'), '<p>Penalties: $35,000 \u00b7 fee $0.50</p>');
  assert.deepEqual(await storyEdits(demo, flow), edits);
  writeFileSync(join(demo.dir, 'data', 'snaps', 'b.html'), '<p>Penalties: $0 \u00b7 fee $0.50</p>');
  // Through the editor's file, with its scope.
  assert.deepEqual(checkEditorOverrides({ edits }), []);
  assert.deepEqual(applyEditorOverrides({ beats: [] }, { edits, beats: {} }).edits, edits);
  assert.equal(checkEditorOverrides({ edits: [{ replace: ['a', 'b'], in: 'b' }] }).length, 1);
  // After recording, the rule is a rule; a claim that holds on the recorded screens holds.
  assert.deepEqual((await claimsAfter(demo, flow)).map(c => c.verdict), ['rule']);
  // A rule that made no edit (none saved) shows the tenant's figure still: open again, for her to choose.
  writeFileSync(join(demo.dir, 'flow.editor.json'), JSON.stringify({ version: 1, edits: [] }));
  const open = (await claimsAfter(demo, flow))[0];
  assert.deepEqual([open.verdict, open.choice, /story rule didn\u2019t change it/.test(open.why)], ['differs', undefined, true]);
  // Choosing again drops the rule's edits, so claims --after makes them again.
  writeFileSync(join(demo.dir, 'flow.editor.json'), JSON.stringify({ version: 1, edits }));
  decide(demo, k2, 'rule', [{ ...claims[0], key: k2 }]);
  assert.deepEqual(JSON.parse(readFileSync(join(demo.dir, 'flow.editor.json'), 'utf8')).edits, []);
  // Two beats starting on one screen: each has it.
  const both = await claimScreens(demo, { ...flow, beats: [...flow.beats, { active: 'copilot', states: { copilot: 'b' } }] });
  assert.deepEqual([both[2]?.length, both[3]?.length], [1, 1]);
  // A rule for a line her script no longer has is gone.
  writeFileSync(join(demo.dir, 'plan-script.md'), '<!-- From: talk.md -->\n\n## Beat 1 \u00b7 Open\n> Hi.\n');
  assert.deepEqual(await storyEdits(demo, flow), []);
  writeFileSync(join(demo.dir, 'plan-script.md'), `<!-- From: brief-script.md -->\n\n# D\n\n## Beat 1 · Open\n> Hi.\n\n## Beat 2 · Cost\n> ${line}\n`);
  // A value only in one of the page's frames (<snap>.<frame>.html) is read, and the rule covers it.
  writeFileSync(join(demo.dir, 'data', 'snaps', 'b.html'), '<iframe src="b.f1.html"></iframe>');
  writeFileSync(join(demo.dir, 'data', 'snaps', 'b.f1.html'), '<p>Penalties: $0</p>');
  const framed = await storyEdits(demo, flow);
  assert.equal(applyEdits('Penalties: $0', compileEdits(framed), 'b'), 'Penalties: $35,000');
  assert.equal(asShown({ kind: 'date', value: 1126, raw: 'November 26' }), 'Nov 26');
});

test('Check my script judges her script\u2019s claims on the screens its walk read, beat by beat', async () => {
  const { gzipSync } = await import('node:zlib');
  const { claimsLive } = await import('./brief.mjs');
  const demo = demoDir(), shots = join(demo.dir, 'walk');
  mkdirSync(shots);
  writeFileSync(join(demo.dir, 'source.md'), '<!-- From: talk.md -->\n\n## Beat 1 · Cost\n> The model says penalties are about $35,000.\n\n## Beat 2 · Answer\n> Three customer orders ship late.\n');
  const read = html => gzipSync(JSON.stringify([{ at: new Date().toISOString(), docs: [{ key: 'main', title: 't', html }] }]));
  writeFileSync(join(shots, '1-1.reads.json.gz'), read('<main><h1>Cost of Delay</h1><p>Penalties: $0</p></main>'));
  const walk = { beats: [{ beat: 1, steps: [{ status: 'reached' }] }, { beat: 2, steps: [{ status: 'write' }, { status: 'after-write' }] }] };
  const got = await claimsLive(demo, walk, shots);
  assert.deepEqual(got.map(c => [c.beat, c.verdict]), [[1, 'differs'], [2, 'unchecked']]);
  assert.match(got[1].why, /after recording/);
  // Material she wrote herself isn't a script: no claims from it.
  writeFileSync(join(demo.dir, 'source.md'), '## Notes\n> costs $5\n');
  assert.deepEqual(await claimsLive(demo, walk, shots), []);
});
