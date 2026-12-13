const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../lib/guide.js');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// The tab ids the panel really registers, read from the source so a new tab cannot be forgotten.
const tabIds = fs
  .readdirSync(path.join(root, 'panel'))
  .flatMap((f) => [...read('panel/' + f).matchAll(/^registerTab\('([a-z]+)'/gm)].map((m) => m[1]));

test('every registered tab has exactly one guide card', () => {
  assert.ok(tabIds.length >= 20, 'found the registered tabs');
  for (const id of tabIds) assert.equal(G.CARDS.filter((c) => c.id === id).length, 1, 'card for ' + id);
  for (const c of G.CARDS) assert.ok(tabIds.includes(c.id), c.id + ' is not a tab');
});

test('each card has a meaning, three steps and a limit', () => {
  for (const c of G.CARDS) {
    assert.ok(c.name && c.does && c.cannot, c.id);
    assert.equal(c.steps.length, 3, c.id + ' steps');
  }
});

test('the tab order and the overflow groups know the Guide tab', () => {
  const boot = read('panel/boot.js');
  assert.match(boot, /'home',\s*'guide'/);
  assert.match(boot, /\['Start', \['home', 'guide'\]\]/);
});

// A tab missing from ORDER sorts to the front of the tab bar, and the a11y and layout runs, which
// read ORDER, would skip it.
test('every registered tab is in the tab order', () => {
  const order = read('panel/boot.js').match(/const ORDER = \[([\s\S]*?)\];/)[1];
  const listed = [...order.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(tabIds.filter((id) => !listed.includes(id)), []);
  assert.deepEqual(listed.filter((id) => !tabIds.includes(id)), []);
});

test('sentences are short: average under 15 words, none over 25', () => {
  const s = G.readingStats();
  assert.ok(s.sentences > 100);
  assert.ok(s.average < 15, 'average is ' + s.average.toFixed(1));
  assert.ok(s.longest <= 25, 'longest is ' + s.longest);
});

test('no very long words', () => {
  for (const t of G.allText()) for (const w of t.split(/[^A-Za-z]+/)) {
    if (w.length > 14) assert.fail('long word: ' + w);
  }
});

test('every technical term used in the text is in the glossary', () => {
  const defined = new Set(G.GLOSSARY.map((g) => g.term.toLowerCase()));
  const text = G.allText().join(' ');
  const used = (t) => new RegExp('\\b' + t.replace(/ /g, '\\s+') + 's?\\b', 'i').test(text);
  const missing = G.JARGON.filter((t) => used(t) && !defined.has(t.toLowerCase()));
  // fetch / XHR is one glossary line for two terms
  assert.deepEqual(missing.filter((t) => !(t === 'XHR' && defined.has('fetch / xhr'))), []);
});

test('glossary terms are unique and each has a one-line meaning', () => {
  const seen = new Set();
  for (const g of G.GLOSSARY) {
    assert.ok(!seen.has(g.term), 'duplicate ' + g.term);
    seen.add(g.term);
    assert.ok(g.meaning.length > 8 && g.meaning.length < 120, g.term);
    assert.ok(G.sentences(g.meaning).length === 1, g.term + ' should be one sentence');
  }
});

test('every [Label] in the text still exists in the panel code', () => {
  const code = [read('sidepanel.html'), ...fs.readdirSync(path.join(root, 'panel')).map((f) => read('panel/' + f))].join('\n');
  const gone = G.labels().filter((l) => !code.includes(l));
  assert.deepEqual(gone, []);
});

test('parts() splits running text around labels', () => {
  assert.deepEqual(G.parts('Click [Go] now.'), [{ text: 'Click ' }, { label: 'Go' }, { text: ' now.' }]);
  assert.deepEqual(G.parts('Plain.'), [{ text: 'Plain.' }]);
  assert.deepEqual(G.parts('[A][B]'), [{ label: 'A' }, { label: 'B' }]);
});

test('reading stats count sentences and words', () => {
  const s = G.readingStats(['One two three. Four five.']);
  assert.equal(s.sentences, 2);
  assert.equal(s.words, 5);
  assert.equal(s.longest, 3);
  assert.deepEqual(G.readingStats([]).sentences, 0);
});

// A label must be the whole text of a control, not part of a longer one: [Download ZIP] must not pass
// because some button reads "Download ZIP + report". A tab card's labels must be in that tab's own file.
test('each [Label] is a whole control text, and a card names controls of its own tab', () => {
  const files = fs.readdirSync(path.join(root, 'panel'));
  const fileOf = {};
  for (const f of files) for (const m of read('panel/' + f).matchAll(/^registerTab\('([a-z]+)'/gm)) fileOf[m[1]] = f;
  // Parts of a tab that live in their own file. Workspace points at buttons in other tabs.
  const extra = { export: ['bundle.js'], site: ['mirror.js'], work: files };
  const shared = read('sidepanel.html') + read('panel/core.js') + read('panel/boot.js');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The label starts a string or follows an icon/space, and ends the string or comes before " (" or a name.
  const whole = (l, code) => new RegExp(`(['"\`]|>\\s*|['"\`][^'"\`\\n]{0,2}\\s)${esc(l)}(['"\`]|\\s*<|\\s\\(|\\s'\\s*\\+)`).test(code);
  const bad = [];
  for (const c of G.CARDS) {
    const own = [fileOf[c.id], ...(extra[c.id] || [])].map((f) => read('panel/' + f)).join('\n') + shared;
    const text = [c.does, ...c.steps, c.cannot].join(' ');
    for (const m of text.matchAll(/\[([^\]]+)\]/g)) if (!whole(m[1], own)) bad.push(c.id + ': ' + m[1]);
  }
  const all = [shared, ...files.map((f) => read('panel/' + f))].join('\n');
  const loose = [...G.FIRST_STEPS, ...G.PRIVACY, ...G.PROBLEMS.map((p) => p.a)].join(' ');
  for (const m of loose.matchAll(/\[([^\]]+)\]/g)) if (!whole(m[1], all)) bad.push('text: ' + m[1]);
  assert.deepEqual(bad, []);
});
