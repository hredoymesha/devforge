// lib/codecolor.mjs: which part of a code is a comment, a string and so on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('../lib/acorn.js');
const load = import('../lib/codecolor.mjs');

// The coloured parts, as "c:text" for a comment, s string, n number, k keyword and a for a name.
async function parts(text, lang) {
  const { colors } = await load;
  const m = colors(text, lang);
  return [...m].flatMap((x, i) => (x & 7 ? [' csnka'[x & 7] + ':' + text.slice(x >>> 3, i + 1 < m.length ? m[i + 1] >>> 3 : text.length)] : []));
}

test('JavaScript: comments, strings, numbers and words of the language', async () => {
  assert.deepEqual(await parts('const a = "b\\"c" + 0xff; // d\n/* e\n */ if (true) return null;', 'js'), ['k:const', 's:"b\\"c"', 'n:0xff', 'c:// d', 'c:/* e\n */', 'k:if', 'n:true', 'k:return', 'n:null']);
  assert.deepEqual(await parts('#!/usr/bin/env node\n1_000n + .5 + 1e-5 + 1.5.toFixed()', 'js'), ['c:#!/usr/bin/env node', 'n:1_000n', 'n:.5', 'n:1e-5', 'n:1.5']);
  assert.deepEqual(await parts('a.delete(b.class, new_a, $if)', 'js'), []);
  assert.deepEqual(await parts('for (const a of set) { get; } x = { get a() {}, async *b() {} }; async () => 1', 'js'), ['k:for', 'k:const', 'k:of', 'k:get', 'k:async', 'k:async', 'n:1']);
});

test('JavaScript: a slash is a division or starts a regular expression', async () => {
  const cases = {
    'a / 2 / b': ['n:2'],
    'x = /[/"]\\//gi.test(y)': ['s:/[/"]\\//gi'],
    'f(a) / 2 / g': ['n:2'],
    'if (a) /b"/.test(c)': ['k:if', 's:/b"/'],
    'return /"/': ['k:return', 's:/"/'],
    'function f() {} /"/.test(a)': ['k:function', 's:/"/'],
    'x = {} / 2 / 3': ['n:2', 'n:3'],
    'i++ / 2 / 3': ['n:2', 'n:3'],
    '[1] / 2 / 3': ['n:1', 'n:2', 'n:3'],
    'a = b\n/ 2': ['n:2'],
    'x = / no end\ny / 2': ['n:2'],
  };
  for (const [code, want] of Object.entries(cases)) assert.deepEqual(await parts(code, 'js'), want, code);
});

test('JavaScript: a template with values in it, also one in another', async () => {
  assert.deepEqual(await parts('`a ${b + 1} c` + 2', 'js'), ['s:`a ${', 'n:1', 's:} c`', 'n:2']);
  assert.deepEqual(await parts('`${ { a: 1 }.a } ${`x${2}`}` / 3', 'js'), ['s:`${', 'n:1', 's:} ${`x${', 'n:2', 's:}`}`', 'n:3']);
  assert.deepEqual(await parts('"no end\nlet b', 'js'), ['s:"no end', 'k:let']);
});

test('JavaScript: the same parts as a real parser finds, in the code of DevForge itself', async () => {
  const { colors } = await load;
  const root = path.resolve(__dirname, '..');
  const files = ['agent.js', 'background.js'].concat(...['lib', 'panel', 'agent', 'e2e'].map((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.js')).map((f) => d + '/' + f)));
  let checked = 0;
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const m = colors(text, 'js');
    const kind = new Uint8Array(text.length);
    m.forEach((x, i) => kind.fill(x & 7, x >>> 3, i + 1 < m.length ? m[i + 1] >>> 3 : text.length));
    const tokens = [];
    const comments = [];
    acorn.parse(text, { ecmaVersion: 'latest', allowHashBang: true, onToken: tokens, onComment: comments });
    for (const c of comments) assert.deepEqual([kind[c.start], kind[c.end - 1]], [1, 1], f + ' ' + c.start);
    for (const { type, start, end } of tokens) {
      const value = /^(true|false|null)$/.test(type.label);
      const want = /^(string|regexp|template)$/.test(type.label) ? 2 : type.label === 'num' || value ? 3 : type.keyword ? 4 : 0;
      if (start === end || /^([`}]|\$\{)$/.test(type.label) || type.label === 'name') continue;
      if (kind[start] !== want || kind[end - 1] !== want) assert.fail(`${f}: ${type.label} is ${kind[start]}, not ${want}: ${text.slice(start - 30, end + 10)}`);
      checked++;
    }
  }
  assert.ok(checked > 100000, String(checked));
});

test('JSON: a key is not a value', async () => {
  assert.deepEqual(await parts('{"a": "b:", "c" : [true, -1.5e3, null]}', 'json'), ['a:"a"', 's:"b:"', 'a:"c"', 'n:true', 'n:1.5e3', 'n:null']);
});

test('CSS: a property is not a selector, also in nested rules', async () => {
  // A "//" starts a comment in SCSS and Less, and nothing in CSS.
  assert.deepEqual(await parts("// don't { \n$ink: 1px; // {x}\nb { // y\n c: url(//a.b/c) }", 'scss'), ["c:// don't { ", 'a:$ink', 'n:1px', 'c:// {x}', 'c:// y', 'a:c', 's://a.b/c']);
  assert.ok(!(await parts('// a\nb { c: d }', 'css')).some((p) => /^c:/.test(p)));
  assert.deepEqual(await parts('a:hover, #b.c1 { color: #fff; margin: -1px .5em 10% !important }', 'css'), ['a:color', 'n:#fff', 'a:margin', 'n:-1px', 'n:.5em', 'n:10%', 'k:!important']);
  assert.deepEqual(await parts('@media (min-width: 10px) { a { &:hover { --x: "y;}" } } } /* z */', 'css'), ['k:@media', 'n:10px', 'a:--x', 's:"y;}"', 'c:/* z */']);
  assert.deepEqual(await parts("a{b:url( data:x;base64,'A/+= ) c;d:url('e')}", 'css'), ['a:b', "s: data:x;base64,'A/+= ", 'a:d', "s:'e'"]);
});

test('HTML: tags, attributes and comments, and the code inside in its own colours', async () => {
  assert.deepEqual(await parts('<!doctype html><a href="x>" b=c/ d>1 < 2</a><br/>', 'html'), ['c:<!doctype html>', 'k:<a', 'a:href', 's:"x>"', 'a:b', 's:c/', 'a:d', 'k:>', 'k:</a><br/>']);
  assert.deepEqual(await parts('<script>let a = "</b>"</script ><STYLE>a{b:1}</STYLE><script type="application/ld+json">{"a":1}</script>', 'html'), ['k:<script>let', 's:"</b>"', 'k:</script', 'k:><STYLE>', 'a:b', 'n:1', 'k:</STYLE><script', 'a:type', 's:"application/ld+json"', 'k:>', 'a:"a"', 'n:1', 'k:</script>']);
  assert.deepEqual(await parts('<textarea><b "></textarea><script type="text/x-unknown">if</script>', 'html'), ['k:<textarea>', 'k:</textarea><script', 'a:type', 's:"text/x-unknown"', 'k:>', 'k:</script>']);
});

test('broken code of every kind gets marks in order, in a moment', async () => {
  const { colors } = await load;
  const bits = ['"', "'", '`', '${', '{', '}', '(', ')', '[', ']', '/', '/*', '*/', '//', '\n', ' ', '\\', ';', ':', '<', '>', '<script>', '</script>', '<style>', '<!--', 'a', 'url(', 'if', '1e-', '@', 'é', '👍', '=', '<div '];
  let seed = 7;
  const next = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const t = Date.now();
  for (let i = 0; i < 4000; i++) {
    const text = Array.from({ length: 1 + next(40) }, () => bits[(next(997) >> 2) % bits.length]).join('');
    for (const lang of ['js', 'json', 'css', 'html']) {
      const m = [...colors(text, lang)];
      assert.ok(m.every((x, n) => x >>> 3 <= text.length && (!n || (x >>> 3 > m[n - 1] >>> 3 && (x & 7) !== (m[n - 1] & 7)))), lang + ' ' + JSON.stringify(text));
    }
  }
  // Each of these made a first version read the rest of the text again and again.
  for (const [bit, lang] of [['<script>/*</script>', 'html'], ['a{b:url(', 'css'], ['=/[', 'js'], ['a:hover,', 'css'], ['`${', 'js'], ['<!--', 'html']]) colors(bit.repeat(1e6 / bit.length), lang);
  assert.ok(Date.now() - t < 6000, String(Date.now() - t));
});
