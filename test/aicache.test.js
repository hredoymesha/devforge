const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/aicache.js');
const S = require('../lib/stored.js');
const golden = require('../tools/ai-eval/golden/cases.json').cases.find((c) => c.id === 'css-specificity');

const task = { feature: golden.feature, question: golden.question, evidence: golden.evidence, context: golden.context };
const base = { tabId: 7, origin: 'https://example.com', task, engines: ['chrome'] };
const answer = { headline: 'The text colour is blue.', claims: [{ text: 'The computed colour is blue.', kind: 'fact', evidence: ['E1'] }] };
const entry = (at, tabId = 7) => ({ engine: 'chrome', tabId, at, answer, raw: JSON.stringify(answer), ms: 900, masked: 0, trimmed: false, rounds: 0 });

test('the same question about the same facts has the same key', () => {
  assert.equal(C.key(base), C.key({ ...base, task: JSON.parse(JSON.stringify(task)) }));
});

test('a different tab, site, evidence, level or engine order gives a different key', () => {
  const k = C.key(base);
  const changed = [
    { ...base, tabId: 8 },
    { ...base, origin: 'https://other.example' },
    { ...base, task: { ...task, evidence: task.evidence.map((e, i) => (i ? e : { ...e, text: e.text + ' ' })) } },
    { ...base, task: { ...task, question: task.question + '?' } },
    { ...base, task: { ...task, context: { ...task.context, html: '<p>other</p>' } } },
    { ...base, task: { ...task, level: 'expert' } },
    { ...base, engines: ['chrome', 'pro'] },
  ];
  for (const c of changed) assert.notEqual(C.key(c), k, JSON.stringify(c).slice(0, 80));
  assert.equal(C.key({ ...base, task: { ...task, level: 'beginner' } }), k, 'beginner is the default level');
});

test('origin keeps only the site of an address', () => {
  assert.equal(C.origin('https://example.com/a/b?q=1#x'), 'https://example.com');
  assert.equal(C.origin('about:blank'), '');
  assert.equal(C.origin(''), '');
  assert.equal(C.origin(undefined), '');
});

test('only answers the gate let through are kept', () => {
  assert.deepEqual(['verified', 'notes', 'abstain', 'blocked'].map(C.keeps), [true, true, true, false]);
});

test('the store keeps the newest answers within the limit', () => {
  let s = {};
  for (let i = 1; i <= C.LIMIT + 5; i++) s = C.put(s, 'k' + i, entry(i));
  assert.equal(Object.keys(s).length, C.LIMIT);
  assert.ok(!s.k1 && !s.k5 && s.k6 && s['k' + (C.LIMIT + 5)]);
  const again = C.put(s, 'k6', entry(1000));
  assert.equal(again.k6.at, 1000, 'the same key is replaced');
  assert.equal(Object.keys(again).length, C.LIMIT);
  assert.equal(Object.keys(s).length, C.LIMIT, 'put does not change the store it was given');
});

test("dropping a tab removes only that tab's answers", () => {
  const s = { a: entry(1, 7), b: entry(2, 8), c: entry(3, 7) };
  assert.deepEqual(Object.keys(C.dropTab(s, 7)), ['b']);
  assert.equal(Object.keys(s).length, 3);
});

test('dropping a tab that has no answers gives the same store back, so the panel writes nothing', () => {
  const s = { a: entry(1, 7) };
  assert.equal(C.dropTab(s, 8), s);
  const empty = {};
  assert.equal(C.dropTab(empty, 7), empty);
  assert.notEqual(C.dropTab(s, 7), s, 'a store that lost answers is a new one');
});

test('the stored rule keeps a valid kept answer as it was', () => {
  const r = S.aiAnswers({ k: entry(5) });
  assert.deepEqual(r, { value: { k: entry(5) }, ignored: [] });
  assert.deepEqual(S.aiAnswers(null), { value: {}, ignored: [] });
  assert.match(S.aiAnswers([entry(1)]).ignored[0], /not readable/);
  assert.match(S.aiAnswers('x').ignored[0], /not readable/);
});

test('the stored rule leaves out answers with a wrong shape, and never throws', () => {
  const bad = [
    { ...entry(1), engine: 'chat' },
    { ...entry(1), engine: 'gpt' },
    { ...entry(1), tabId: '7' },
    { ...entry(1), at: -1 },
    { ...entry(1), at: Infinity },
    { ...entry(1), answer: null },
    { ...entry(1), answer: { headline: 5, claims: [] } },
    { ...entry(1), answer: { headline: 'x', claims: 'y' } },
    { ...entry(1), answer: { headline: 'x', claims: [{ text: 'a', kind: 'opinion', evidence: [] }] } },
    { ...entry(1), answer: { headline: 'x', claims: [{ text: 'a', kind: 'fact', evidence: 'E1' }] } },
    { ...entry(1), answer: { headline: 'x', claims: [{ text: 'a', kind: 'fact', evidence: [1] }] } },
    { ...entry(1), answer: { headline: 'x', claims: [], fix: { selector: 'a' } } },
    { ...entry(1), answer: { headline: 'x'.repeat(2001), claims: [] } },
    { ...entry(1), raw: 5 },
    { ...entry(1), raw: 'x'.repeat(20001) },
    null,
    'text',
    [],
  ];
  const raw = Object.fromEntries(bad.map((b, i) => ['k' + i, b]));
  raw.good = entry(9);
  const r = S.aiAnswers(raw);
  assert.deepEqual(Object.keys(r.value), ['good']);
  assert.match(r.ignored[0], new RegExp(`^Kept AI answers: ${bad.length} were not valid`));
  assert.deepEqual(S.aiAnswers({ k: { ...entry(1), ms: -3, masked: 1.5, rounds: 9, trimmed: 'yes' } }).value.k, { ...entry(1), ms: 0, masked: 0, rounds: 2, trimmed: false });
  const noRaw = entry(1);
  delete noRaw.raw;
  assert.deepEqual(S.aiAnswers({ k: noRaw }).value.k, noRaw);
  assert.ok(S.aiAnswers({ ['x'.repeat(401)]: entry(1) }).ignored.length === 1);
});

test('the stored rule keeps only the newest 30', () => {
  const raw = {};
  for (let i = 1; i <= 40; i++) raw['k' + i] = entry(i);
  const v = S.aiAnswers(raw).value;
  assert.equal(Object.keys(v).length, 30);
  assert.ok(!v.k10 && v.k11 && v.k40);
  assert.equal(C.LIMIT, 30);
});

test('fuzz: random kept answers never throw, and what comes back passes the rule again unchanged (seed 11)', () => {
  const gen = require('../e2e/fuzzgen.js');
  const r = gen.rng(11);
  const junk = [null, undefined, 0, -1, 1.5, NaN, Infinity, '', 'x', 'x'.repeat(30000), true, [], {}, [1], { a: 1 }, ['E1'], 'chrome', 'chat', 7, () => 1];
  const fields = ['engine', 'tabId', 'at', 'answer', 'raw', 'ms', 'masked', 'trimmed', 'rounds'];
  for (let i = 0; i < 3000; i++) {
    const raw = {};
    for (let j = 0; j < 4; j++) {
      const e = entry(1 + j);
      for (const f of fields) if (r.chance(0.15)) e[f] = r.pick(junk);
      if (r.chance(0.2)) e.answer = { headline: r.pick(junk), claims: r.chance(0.5) ? r.pick(junk) : [{ text: r.pick(junk), kind: r.pick(['fact', 'advice', 1]), evidence: r.pick(junk) }] };
      raw['k' + j] = r.chance(0.05) ? r.pick(junk) : e;
    }
    const out = S.aiAnswers(r.chance(0.05) ? r.pick(junk) : raw);
    assert.ok(out.value && typeof out.value === 'object' && Array.isArray(out.ignored));
    assert.deepEqual(S.aiAnswers(out.value), { value: out.value, ignored: [] });
  }
});
