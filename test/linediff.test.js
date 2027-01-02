// lib/linediff.mjs: two texts line by line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('../lib/acorn.js');
const FILE = path.join(__dirname, '../lib/linediff.mjs');
const load = import('../lib/linediff.mjs');

// The same file with a counter in every loop and function. It counts the work, which is the same on a slow PC, and
// stops what goes past work.max.
const counted = (async () => {
  const code = fs.readFileSync(FILE, 'utf8');
  const puts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (/^(For|While|DoWhile|.*Function)/.test(node.type) && !node.expression) {
      const [before, after] = node.body.type === 'BlockStatement' ? [1, 0] : [0, 1];
      puts.push([node.body.start + before, (after ? '{' : '') + 'turn();']);
      if (after) puts.push([node.body.end, '}']);
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
  };
  walk(acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' }));
  assert.ok(puts.length > 20, String(puts.length));
  let out = code;
  for (const [at, text] of puts.sort((a, b) => b[0] - a[0])) out = out.slice(0, at) + text + out.slice(at);
  return import('data:text/javascript,' + encodeURIComponent(out + `
export const work = { turns: 0, max: Infinity };
function turn() {
  if (++work.turns > work.max) throw new Error('more than ' + work.max + ' turns');
}`));
})();

// Puts the changes into a, as `patch` does. Every line that is not new has to be there.
function patched(a, diff) {
  const lines = a.match(/[^\n]*\n|[^\n]+$/g) || [];
  const out = [];
  let at = 0;
  let last = '';
  for (const row of diff.split('\n').slice(0, -1)) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/.exec(row);
    if (head) {
      const from = +head[1] - (head[2] === '0' ? 0 : 1);
      while (at < from) out.push(lines[at++]);
      assert.equal(out.length, +head[3] - (head[4] === '0' ? 0 : 1), 'the place in the new text: ' + row);
    } else if (row[0] === '\\') {
      if (last !== '-') out.push(out.pop().slice(0, -1));
    } else {
      if (row[0] !== '+') assert.equal(lines[at++].replace(/\n$/, ''), row.slice(1));
      if (row[0] !== '-') out.push(row.slice(1) + '\n');
    }
    last = row[0];
  }
  return out.concat(lines.slice(at)).join('');
}
// Numbers that are the same in every run.
function dice(seed) {
  return (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
}
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i) + '\n').join('');

test('the lines that are only in one of the two, with three lines around them', async () => {
  const { compare } = await load;
  const a = many(20, (i) => 'line ' + (i + 1));
  const b = a.replace('line 5\n', 'line five\n').replace('line 15\n', '').replace('line 18\n', 'line 18\nmore\n');
  const r = compare(a, b);
  assert.equal(r.text, '@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n+line five\n line 6\n line 7\n line 8\n@@ -12,9 +12,9 @@\n line 12\n line 13\n line 14\n-line 15\n line 16\n line 17\n line 18\n+more\n line 19\n line 20\n');
  assert.deepEqual([r.added, r.removed, r.places, r.rough], [2, 2, 3, false]);
  // The number of each line in its own file, and what it is.
  assert.deepEqual([...r.no].slice(0, 9), [0, 2, 3, 4, 5, 5, 6, 7, 8]);
  assert.deepEqual([...r.what].slice(0, 9), [3, 0, 0, 0, 2, 1, 0, 0, 0]);
  assert.equal(patched(a, r.text), b);
  // Six lines between two changes: one piece, as their lines around would touch. Seven: two.
  const far = (n) => compare(a, a.replace('line 5\n', 'x\n').replace('line ' + n + '\n', 'y\n')).text.match(/^@@.*/gm);
  assert.deepEqual(far(12), ['@@ -2,14 +2,14 @@']);
  assert.deepEqual(far(13), ['@@ -2,7 +2,7 @@', '@@ -10,7 +10,7 @@']);
  // A line that is there twice in one of the two holds nothing together.
  for (const [x, y] of [['b\na\nb\n', 'b\na\na\n'], ['a\nb\nb\n', 'a\nb\na\n']]) assert.equal(compare(x, y).added, 1, x);
});

test('at the start, at the end, one line, nothing at all', async () => {
  const { compare } = await load;
  const of = (a, b) => compare(a, b).text;
  assert.equal(of('a\nb\n', 'x\nb\n'), '@@ -1,2 +1,2 @@\n-a\n+x\n b\n');
  assert.equal(of('a\n', 'a\nb\n'), '@@ -1 +1,2 @@\n a\n+b\n');
  assert.equal(of('', 'a\nb\n'), '@@ -0,0 +1,2 @@\n+a\n+b\n');
  assert.equal(of('a\n', ''), '@@ -1 +0,0 @@\n-a\n');
  // Whether the last line ends is a difference too.
  assert.equal(of('a', 'b'), '@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n');
  assert.equal(of('a\nb', 'a\nb\n'), '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b\n');
  assert.equal(of('x\nb', 'y\nb'), '@@ -1,2 +1,2 @@\n-x\n+y\n b\n\\ No newline at end of file\n');
});

test('the same lines: only the ends of the lines are other ones', async () => {
  const { compare } = await load;
  for (const [a, b] of [['a\r\nb\r\n', 'a\nb\n'], ['a\rb', 'a\nb'], ['a\n', 'a\n'], ['', '']]) assert.deepEqual(compare(a, b), { same: true });
  assert.equal(compare('a\r\nb\r\n', 'a\nc\n').text, '@@ -1,2 +1,2 @@\n a\n-b\n+c\n');
});

test('what it says can be put into the old text and gives the new one', async () => {
  const { compare } = await load;
  const roll = dice(7);
  for (let t = 0; t < 3000; t++) {
    const kinds = 1 + roll(8);
    const text = () => Array.from({ length: roll(14) }, () => 'l' + roll(kinds)).join('\n') + (roll(2) ? '\n' : '');
    const [a, b] = [text(), text()];
    const r = compare(a, b);
    if (r.same) assert.equal(a, b);
    else assert.equal(patched(a, r.text), b, JSON.stringify([a, b]));
  }
});

test('a long file with many changes: little work, and no line too much', async () => {
  const { compare, work } = await counted;
  const roll = dice(3);
  const lines = Array.from({ length: 100000 }, (_, i) => (i % 3 ? '  }' : 'call(' + i + ');'));
  const now = lines.slice();
  const places = new Set();
  while (places.size < 5000) places.add(roll(now.length));
  for (const i of places) now[i] = 'new ' + i;
  [work.turns, work.max] = [0, 2.5e6]; // 1.5 million are needed
  const r = compare(lines.join('\n'), now.join('\n'));
  assert.equal(r.rough, false);
  assert.ok(r.added >= 5000 && r.added === r.removed && r.added < 5100, String(r.added));
  assert.equal(patched(lines.join('\n'), r.text), now.join('\n'));
});

test('two files with nothing in common, and lines that changed their places: no endless work', async () => {
  const { compare, work, MAX } = await counted;
  const roll = dice(5);
  const a = many(60000, (i) => 'a' + i);
  [work.turns, work.max] = [0, 1.5e6];
  assert.deepEqual([compare(a, many(60000, (i) => 'b' + i))].map((r) => [r.added, r.removed, r.places, r.rough]), [[60000, 60000, 1, false]]);
  // Few kinds of lines in any order: matching all of them would take minutes.
  const any = () => many(60000, () => 'w' + roll(400));
  const [x, y] = [any(), any()];
  [work.turns, work.max] = [0, 90e6]; // it gives up after 40 million steps, each of them two turns
  const r = compare(x, y);
  assert.equal(r.rough, true);
  assert.equal(patched(x, r.text), y);
  // With a line of its own here and there the same is compared to the end.
  const marked = (text) => text.replace(/(?:.*\n){100}/g, (part) => part + 'mark ' + places++ + '\n');
  let places = 0;
  const p = marked(x);
  places = 0;
  const q = marked(y);
  [work.turns, work.max] = [0, 20e6];
  const s = compare(p, q);
  assert.equal(s.rough, false);
  assert.equal(patched(p, s.text), q);
  // The limit is one for the whole file, not one for each part of it.
  const parts = () => many(8, (i) => many(10000, () => 'w' + roll(400)) + 'mark ' + i);
  const [v, w] = [parts(), parts()];
  [work.turns, work.max] = [0, 8e6];
  const u = compare(v, w, { ...MAX, steps: 2e6 });
  assert.equal(u.rough, true);
  assert.equal(patched(v, u.text), w);
});

test('too many lines are not compared', async () => {
  const { compare, MAX } = await load;
  assert.equal(MAX.lines, 200000); // lib/loads.js says it
  assert.deepEqual(compare(many(11, String), 'a\n', { ...MAX, lines: 10 }), { big: [11, 1] });
  assert.deepEqual(compare('a\n', many(11, String), { ...MAX, lines: 10 }), { big: [1, 11] });
  assert.equal(compare(many(10, String), many(10, (i) => i + 1), { ...MAX, lines: 10 }).added, 1);
});

test('minified: most of it is in long lines', async () => {
  const { minified } = await load;
  const line = 'f(a,b)?c:d;'.repeat(60);
  assert.equal(minified(line), true);
  assert.equal(minified('/* name\n * license\n */\n' + line), true);
  assert.equal(minified(many(40, () => 'let a = 1; // a line of an ordinary length')), false);
  assert.equal(minified(many(40, () => 'let a = 1; // a line of an ordinary length') + 'x'.repeat(900)), false);
  assert.equal(minified('let a=1;'), false);
  assert.equal(minified(''), false);
});

test('values that look like secrets are covered, also when a line of one is not in the changes', async () => {
  const { compare, cover } = await load;
  const word = 'sk_' + 'live_0123456789';
  const a = 'one\nkey = "' + word + '"\nthree\n';
  const b = 'one\nkey = "' + word + 'x"\nthree\nfour\n';
  const span = (text, what, type = 'stripe') => ({ type, label: type, severity: 'high', start: text.indexOf(what), end: text.indexOf(what) + what.length });
  const r = compare(a, b);
  const got = cover(r, [span(a, word)], [span(b, word + 'x')]);
  assert.deepEqual(got.safe.map(([from, to, type]) => r.text.slice(from, to) + ' ' + type), [word + ' stripe', word + 'x stripe']);
  assert.deepEqual(got.kinds.map((k) => k.type + ' ' + k.line + ' ' + k.gone), ['stripe 2 true', 'stripe 2 false']);
  // Of a value over many lines every line that is shown, and it counts once.
  const pem = many(12, (i) => 'KEY' + i);
  const c = 'x\n' + pem + 'y\n';
  const d = c.replace('KEY6\n', 'KEY6b\n');
  const s = compare(c, d);
  const long = cover(s, [span(c, pem.trimEnd(), 'pem')], [span(d, pem.trimEnd().replace('KEY6', 'KEY6b'), 'pem')]);
  assert.equal(long.safe.map(([from, to]) => s.text.slice(from, to)).join(), 'KEY3,KEY4,KEY5,KEY6,KEY6b,KEY7,KEY8,KEY9');
  assert.deepEqual(long.kinds.map((k) => k.line + ' ' + k.gone), ['5 false', '8 true']);
  // The same when the text comes without its last line end: nothing of the last line is left.
  const cut = cover({ ...s, text: s.text.slice(0, -1) }, [span(c, pem.trimEnd(), 'pem')], [span(d, pem.trimEnd().replace('KEY6', 'KEY6b'), 'pem')]);
  assert.deepEqual(cut.safe, long.safe);
  // And nothing for one that is not among the lines that are listed.
  const far = many(20, String);
  assert.deepEqual(cover(compare(far + 'a\n', far + 'b\n'), [span(far, '3')], [span(far, '3')]), { safe: [], kinds: [] });
});
