const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../lib/topics.js');
const gen = require('../e2e/fuzzgen.js');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const tabIds = fs
  .readdirSync(path.join(root, 'panel'))
  .flatMap((f) => [...read('panel/' + f).matchAll(/^registerTab\('([a-z]+)'/gm)].map((m) => m[1]));

test('every place belongs to a real tab, once, with lower-case search words', () => {
  const seen = new Set();
  for (const p of T.PLACES) {
    assert.ok(tabIds.includes(p.tab), p.tab + ' is not a tab');
    assert.ok(!seen.has(p.tab + '|' + p.title), 'listed twice: ' + p.title);
    seen.add(p.tab + '|' + p.title);
    assert.equal(p.words, p.words.toLowerCase(), p.title);
    assert.ok(p.title.trim() === p.title && p.title.length > 2, p.title);
  }
});

test('every place title is a heading written in the panel code', () => {
  const code = fs.readdirSync(path.join(root, 'panel')).map((f) => read('panel/' + f)).join('\n') + read('lib/guide.js');
  for (const p of T.PLACES) assert.ok(code.includes(p.title.replace(/'/g, "\\'")) || code.includes(p.title), p.title);
});

test('search needs every word and ranks title matches first', () => {
  const items = [
    { title: 'Network › Saved captures', words: 'har rules' },
    { title: 'Network › Interception rules', words: 'block' },
    { title: 'Settings › Stored data', words: '' },
  ];
  assert.deepEqual(T.search('rules', items).map((r) => r.title), ['Network › Interception rules', 'Network › Saved captures']);
  assert.deepEqual(T.search('network block', items).map((r) => r.title), ['Network › Interception rules']);
  assert.deepEqual(T.search('RULES  network', items).length, 2);
  assert.deepEqual(T.search('', items), []);
  assert.deepEqual(T.search('   ', items), []);
  assert.deepEqual(T.search('xyz', items), []);
  // A word at the start of a title word beats one inside a word; equal scores keep their order.
  const two = [{ title: 'Stored data' }, { title: 'Data tab' }, { title: 'Update' }];
  assert.deepEqual(T.search('dat', two).map((r) => r.title), ['Stored data', 'Data tab', 'Update']);
});

test('a heading matches by its start, whatever its spacing', () => {
  const p = { title: 'Interception rules' };
  assert.ok(T.matches(p, 'Interception rules (0 active of 0)'));
  assert.ok(T.matches(p, '\n  Interception   rules '));
  assert.ok(!T.matches(p, 'Other interception rules'));
});

test('fuzz: random queries never throw (seed 9)', () => {
  const r = gen.rng(9);
  const chars = 'ab (){}[].*+?^$|\\/ 0-9›é\u0000';
  const items = T.PLACES.map((p) => ({ ...p, title: p.tab + ' › ' + p.title }));
  let tried = 0;
  for (let i = 0; i < 2000; i++) {
    let q = '';
    for (let n = r.int(13); n > 0; n--) q += chars[r.int(chars.length)];
    const out = T.search(r.chance(0.05) ? r.pick([null, undefined, 5, {}]) : q, items);
    if (typeof q === 'string' && q.trim()) tried++;
    assert.ok(Array.isArray(out) && out.every((x) => items.includes(x)));
  }
  assert.ok(tried > 1500, 'most queries had text: ' + tried);
});
