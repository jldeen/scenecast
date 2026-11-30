import { parseTalkTrack } from '@scenecast/script/talk.mjs';

// Claims in a presenter's script, checked against her tenant (a port of narrated-film's scripts/claims.py, its
// accuracy gate, with the tenant's screens as the evidence).
//   claimsOf(text, name)           the lines that state a number, a date or a result, by beat; {{placeholders}}
//   valuesIn(text)                 the amounts, percents, counts and dates in words or digits
//   judge(claim, screens, opts)    holds | differs (what the screens show instead) | unchecked (why)
//   judgeAll(claims, screensOf)    every claim, against its beat's screens
//   claimKey(claim)                a claim's id in claims.json, the same however often the script is drafted
// A claim holds when its beat's screens show the same value, in words near the same words her line uses; it differs
// when they show another value of the same kind there; anything else can't be checked before recording (an answer
// that only comes once a prompt is sent, or a claim with no number).

// claims.py's claim words: a comparison or a result.
const CLAIM = /\b(faster|slower|quicker|cheaper|lower|higher|more|less|fewer|better|worse|reduc\w*|cut\w*|sav\w*|fraction|times|percent|half|double\w*|triple\w*|improv\w*|accura\w*|outperform\w*|beat\w*|only)\b|[×%]/i;
const APPROX = /\b(about|around|roughly|nearly|almost|over|under|more than|less than|some|just over|just under|close to)\b/i;

const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALE = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD = Object.keys({ ...ONES, ...TENS, ...SCALE }).join('|');
const NUMWORDS = new RegExp(`\\b(?:(?:${WORD})(?:[\\s-]+(?:and\\s+)?)?)+\\b`, 'gi');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi;
const STOP = new Set('about after again also because been before being both from have here into just like more most much only other over same some such than that their them then there these they this those through very what when where which while with would your yours ours mine and the for are was were will can our its it'.split(' '));

// Number words to a number: "thirty-five thousand" 35000, "seventy" 70, "one hundred twenty" 120.
export function wordsToNumber(s) {
  let total = 0, cur = 0, any = false;
  for (const w of String(s).toLowerCase().split(/[\s-]+/)) {
    if (w === 'and' || !w) continue;
    if (w in ONES) { cur += ONES[w]; any = true; } else if (w in TENS) { cur += TENS[w]; any = true; } else if (w === 'hundred') { cur = (cur || 1) * 100; any = true; } else if (w in SCALE) { total += (cur || 1) * SCALE[w]; cur = 0; any = true; } else return null;
  }
  return any ? total + cur : null;
}

// The values a text states, each { kind: money|percent|count|date, value, raw, at }: digits ($35,073 · 70K · 92% · 3
// orders · Nov 26) and words (thirty-five thousand dollars · ninety-two percent · three orders).
export function valuesIn(text) {
  const t = String(text || ''), out = [];
  const add = (kind, value, raw, at) => { if (value !== null && Number.isFinite(value) && !out.some(o => at >= o.at && at < o.at + o.raw.length)) out.push({ kind, value, raw, at }); };
  for (const m of t.matchAll(MONTH)) add('date', (MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1) * 100 + +m[2], m[0], m.index);
  for (const m of t.matchAll(/(\$|USD\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?([kKmM](?![a-z])|(?:thousand|million|billion)\b)?\+?(\s?%|\s?percent\b|\s?(?:dollars|USD)\b)?/g)) {
    const n = parseFloat(m[2].replace(/,/g, '')) * (m[3] ? (/^(k|thousand)/i.test(m[3]) ? 1e3 : /^billion/i.test(m[3]) ? 1e9 : 1e6) : 1);
    if (/^\d{4}$/.test(m[2]) && !m[1] && !m[3] && !m[4] && +m[2] >= 1900 && +m[2] <= 2100) continue;
    if (!m[1] && !m[4] && /^[A-Z]{2}-?$/.test(t.slice(Math.max(0, m.index - 3), m.index).trim().slice(-3))) continue;
    if (!m[1] && !m[4] && /[A-Za-z]-$/.test(t.slice(Math.max(0, m.index - 2), m.index))) continue;
    add(m[1] || /dollar|usd/i.test(m[4] || '') ? 'money' : m[4] ? 'percent' : 'count', n, m[0].trim(), m.index);
  }
  for (const m of t.matchAll(NUMWORDS)) {
    const words = m[0].trim(), n = wordsToNumber(words);
    // Its unit is part of it ("thirty-five thousand dollars"), so her line changes as a whole. A bare "one" is a word,
    // not a count; "one dollar" is an amount.
    const end = m.index + words.length, unit = /^\s*(dollars?|percent)\b/i.exec(t.slice(end));
    if (n === null || (/^(one)$/i.test(words) && !unit)) continue;
    add(unit ? (/^d/i.test(unit[1]) ? 'money' : 'percent') : 'count', n, t.slice(m.index, end + (unit ? unit[0].length : 0)), m.index);
  }
  return out.sort((a, b) => a.at - b.at);
}

// Her words for one value: those in its own part of the line ("Penalties are $35,000 and freight is $1,200": penalties
// for $35,000), or the whole line's when that part has none.
const PART = /[,;]\s|\.\s|\s(?:and|but|while|whereas|versus|vs\.?)\s/gi;
function wordsNear(text, at) {
  let start = 0, end = text.length;
  for (const m of text.matchAll(PART)) { if (m.index + m[0].length <= at) start = m.index + m[0].length; else if (m.index >= at) { end = m.index; break; } }
  const w = wordsOf(text.slice(start, end));
  return w.length ? w : wordsOf(text);
}
// Her words around a value, to find the same thing on a screen (the noun after a count: "three customer orders").
const wordsOf = t => (String(t).toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).filter(w => !STOP.has(w) && !(w in ONES) && !(w in TENS) && !(w in SCALE) && !/^(dollars?|percent)$/.test(w));

// A script in any format "Make it from my script" reads (Markdown with > lines or a Say column, Say: lines, Word,
// RunLines, plain text), read as the plan is made from it (parseTalkTrack), so its beats are the plan's. A "From" line
// (source.md) names the file it came from. "**Check before recording:** …" after a line is what it depends on.
// → [{ beat, line, text, values, words, approx, check, placeholders }] for each line with a value or a claim word.
export function claimsOf(text, name = 'script.md') {
  const src = String(text || ''), from = /^<!-- From: (.+?) -->\s*/.exec(src), body = from ? src.slice(from[0].length) : src;
  const said = [];
  let at = 0;
  for (const b of parseTalkTrack(body, from ? from[1] : name).beats) b.lines.forEach((l, k) => {
    const s = String(l.say || '').trim(), i = s ? body.indexOf(s, at) : -1;
    if (i >= 0) at = i + s.length;
    said.push({ beat: b.n, line: k + 1, text: s, pos: i });
  });
  for (const m of body.matchAll(/\*\*Check before recording:\*\*\s*(.+)/gi)) {
    const l = said.filter(x => x.pos >= 0 && x.pos < m.index).pop();
    if (l) l.check = m[1].trim();
  }
  return said.map(({ beat, line, text: t, check = null }) => ({ beat, line, ...claimFrom(t), check })).filter(c => c.values.length || CLAIM.test(c.text) || c.placeholders.length);
}
// One line's claim: its values, the words around them, and whether she said it's about.
export function claimFrom(text) {
  const s = String(text || '').trim();
  return { text: s, values: valuesIn(s.replace(/{{[^}]+}}/g, '')), words: wordsOf(s), approx: APPROX.test(s), placeholders: [...s.matchAll(/{{\s*([^}]+?)\s*}}/g)].map(m => m[1]) };
}

export const claimKey = c => `${c.beat}:${c.text.toLowerCase().replace(/[^a-z0-9$%]+/g, ' ').trim().slice(0, 80)}`;

// Same, or within 5% when she rounded ("about seventy thousand", "$70K") or said it's about.
function same(claimed, shown, approx) {
  if (claimed.kind !== shown.kind) return false;
  if (claimed.value === shown.value) return true;
  const round = claimed.kind !== 'date' && (approx || /[kKmM]|thousand|million|billion|hundred/.test(claimed.raw) || (claimed.value >= 100 && claimed.value % 100 === 0));
  return round && claimed.value > 0 && Math.abs(shown.value - claimed.value) / claimed.value <= 0.05;
}

// A screen's lines: its items' texts (readScreen), or plain text split by line.
const linesOf = sc => typeof sc === 'string' ? sc.split('\n') : [...(sc.headings || []), ...(sc.items || []).map(i => i.text), ...(sc.controls || []).map(c => c.name)].filter(Boolean);

// One claim against the screens its beat shows. opts.later: the beat sends a prompt or saves something first, so what
// its line is about only shows once it records (the screens before aren't compared): checked again after recording.
export function judge(claim, screens, { later = false } = {}) {
  if (claim.placeholders.length) return { verdict: 'unchecked', why: `it has ${claim.placeholders.map(p => `{{${p}}}`).join(', ')} to fill in` };
  if (!claim.values.length) return { verdict: 'unchecked', why: 'it has no number to compare with the screens: read it against them yourself' };
  if (later) return { verdict: 'unchecked', why: 'its beat sends a prompt or saves something first, so it\u2019s checked again after recording' };
  const lines = screens.flatMap(linesOf).map(t => String(t)).filter(Boolean);
  if (!lines.length) return { verdict: 'unchecked', why: 'none of its screens were read' };
  const shownAll = [], missing = [];
  for (const v of claim.values) {
    const near = lines.map(t => ({ t, vals: valuesIn(t).filter(x => x.kind === v.kind), words: new Set(wordsOf(t)) })).filter(x => x.vals.length);
    // The same thing on the screen: a line with a value of this kind and one of her words; in it, the value nearest
    // her word ("Penalties: $0 · fee $0.50" is $0). Where there is one, only its value holds: "Freight: $35,000" isn't
    // her penalties.
    const mine = wordsNear(claim.text, v.at), about = near.filter(x => mine.some(w => x.words.has(w)));
    const nearest = x => {
      // Every place each word is ("from November 12 to November 26": each date has its own).
      const low = x.t.toLowerCase(), at = mine.flatMap(w => { const out = []; for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) out.push(i); return out; });
      const d = s => Math.min(...at.map(i => Math.abs(s.at - i)));
      const best = Math.min(...x.vals.map(d));
      return x.vals.filter(s => d(s) === best);
    };
    if (about.length ? about.some(x => nearest(x).some(s => same(v, s, claim.approx))) : near.some(x => x.vals.some(s => same(v, s, claim.approx)))) continue;
    if (about.length) { shownAll.push({ claimed: v.raw, at: v.at, kind: v.kind, shown: [...new Set(about.flatMap(x => nearest(x).map(s => s.raw)))], on: about[0].t.slice(0, 120) }); continue; }
    missing.push(v.raw);
  }
  if (shownAll.length) return { verdict: 'differs', shown: shownAll, why: shownAll.map(s => `your tenant shows ${s.shown.join(' or ')} where your line says ${s.claimed}`).join('; ') };
  if (missing.length) return { verdict: 'unchecked', why: `${missing.join(', ')} isn\u2019t on its screens, and nothing there says otherwise` };
  return { verdict: 'holds' };
}

// Every claim, each against its beat's screens: screensOf(beat) → { screens, later }.
export function judgeAll(claims, screensOf) {
  return claims.map(c => { const { screens = [], later = false } = screensOf(c.beat) || {}; return { key: claimKey(c), beat: c.beat, line: c.line, text: c.text, check: c.check, ...judge(c, screens, { later }) }; });
}
