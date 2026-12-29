// lib/codepretty.mjs: the same code on more lines.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib/beautifier.min.js');
const load = import('../lib/codepretty.mjs');
const root = path.resolve(__dirname, '..');

test('CSS: one declaration or selector per line, strings and addresses untouched', async () => {
  const { css } = await load;
  assert.equal(css('a:hover,b>c:not(.d,e){color:red;background:url(data:x;base64,A/+=),url("x;y  z")}@media (min-width:10px){a{b:c!important}.e{}}'), 'a:hover,\nb>c:not(.d, e) {\n  color: red;\n  background: url(data:x;base64,A/+=), url("x;y  z")\n}\n@media (min-width:10px) {\n  a {\n    b: c!important\n  }\n  .e {}\n}');
  assert.equal(css('@import "a.css";.x{&:hover{y:z}/* on its line */ q:r; /* beside */}'), '@import "a.css";\n.x {\n  &:hover {\n    y: z\n  }\n  /* on its line */\n  q: r; /* beside */\n}');
  assert.equal(css('a{b:c}\n\n\n\nd{e:f}\ng{h:i}'), 'a {\n  b: c\n}\n\nd {\n  e: f\n}\ng {\n  h: i\n}');
  assert.equal(css(''), '');
  assert.equal(css('}}a{'), '}\n}\na {');
});

test('JSON: numbers keep every digit, short lists stay on one line', async () => {
  const { json } = await load;
  assert.equal(json('{"a":[1,2],"b":{},"c":[],"d":12345678901234567890,"e":[{"f":"[,]"}],"a":2}'), '{\n  "a": [1, 2],\n  "b": {},\n  "c": [],\n  "d": 12345678901234567890,\n  "e": [\n    {\n      "f": "[,]"\n    }\n  ],\n  "a": 2\n}');
  assert.equal(json('["' + 'x'.repeat(60) + '","' + 'y'.repeat(60) + '"]').split('\n').length, 4);
  assert.equal(json('{"a":1}\n{"a":2}\n3 4'), '{\n  "a": 1\n}\n{\n  "a": 2\n}\n3\n4');
  assert.equal(json('{"a":1, // why\n"b":2}'), '{\n  "a": 1,\n  // why\n  "b": 2\n}');
});

test('every file of DevForge and its tools keeps its code, and a second time changes nothing', async () => {
  const { pretty, same } = await load;
  const files = [];
  (function walk(dir, deep) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (deep < 3 && !/^(\.git|release-out|0 Info|test|e2e)$/.test(e.name)) walk(f, deep + 1);
      } else if (/\.(css|json|html)$/.test(e.name) || (/\.js$/.test(e.name) && deep === 1 && !/node_modules/.test(f))) files.push(f);
    }
  })(root, 0);
  const seen = {};
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const lang = path.extname(f).slice(1);
    if (text.length > 300000) continue;
    const out = pretty(text, lang, lib);
    assert.ok(same(text, out), f);
    if (lang === 'css' || lang === 'json') assert.equal(pretty(out, lang, lib), out, f);
    if (lang === 'json') {
      let data;
      try {
        data = JSON.parse(text);
      } catch (_) {
        continue; // a settings file with comments
      }
      assert.deepEqual(JSON.parse(out), data, f);
    }
    seen[lang] = (seen[lang] || 0) + 1;
  }
  assert.ok(seen.css >= 1 && seen.html >= 2 && seen.json > 5 && seen.js > 50, JSON.stringify(seen));
});

test('HTML: the code inside is pretty printed too, each kind in its own way', async () => {
  const { pretty, same } = await load;
  const text = '<body><style>a{b:c}</style><script>if(a){b()}</script><script type="application/ld+json">[{"a":1},{"a":{"b":1}}]</script><pre> x\n  y</pre></body>';
  const out = pretty(text, 'html', lib);
  assert.match(out, /\n( *)<style>\n\1 {2}a \{\n\1 {4}b: c\n\1 {2}\}\n\1<\/style>/);
  assert.match(out, /if \(a\) \{\n\s+b\(\)\n/);
  assert.match(out, /\n( *)\[\n\1 {2}\{\n\1 {4}"a": 1\n\1 {2}\},\n\1 {2}\{\n\1 {4}"a": \{\n\1 {6}"b": 1\n/);
  assert.match(out, /<pre> x\n {2}y<\/pre>/);
  assert.ok(same(text, out));
});

test('same() sees every changed, lost or added character', async () => {
  const { same } = await load;
  assert.ok(same('a b\n{c}', 'ab{\n  c\n}\n'));
  for (const [a, b] of [['ab', 'a'], ['a', 'ab'], ['ab', 'ba'], ['a"\u2028"', 'a"\n"'], ['', 'x'], ['x', '']]) assert.ok(!same(a, b), JSON.stringify([a, b]));
  assert.ok(same('', ' \n'));
});

test('same() looks into strings when it knows them', async () => {
  const { same, pretty } = await load;
  const { colors } = await import('../lib/codecolor.mjs');
  const of = (a, b, lang = 'js') => same(a, b, colors(a, lang), colors(b, lang));
  assert.ok(of('a="b c";`x\r\ny`;d', 'a = "b c";\n`x\ny`;\nd'));
  for (const [a, b] of [['"b c"', '"bc"'], ['"b"', '"b "'], ['`a b${1}`', '`ab${1}`'], ['/a b/', '/ab/'], ['f("a")', 'f ( "a" , )'], ['x="a"', 'x="a";""']]) assert.ok(!of(a, b), a);
  // What js-beautify alone does to these is why.
  const odd = 'let s="a\u2028b";f(s)';
  assert.ok(!of(odd, lib.js(odd)));
  const deep = 'a(`x ${b.c(/`/g,`y ${d}`)}  z`);if(a){b=`\\``;c=/[`"/]/g}d`e  ${{f:1}.f}`';
  assert.ok(!of(deep, lib.js(deep)));
  for (const t of [odd, deep, 'a=`1\ue0000\ue000`;b="`\ue0000\ue000`"']) assert.ok(of(t, pretty(t, 'js', lib)), t);
  assert.equal(pretty(odd, 'js', lib), 'let s = "a\u2028b";\nf(s)');
  assert.match(pretty(deep, 'js', lib), /^a\(`x \$\{b\.c\(\/`\/g,`y \$\{d\}`\)\} {2}z`\);\nif \(a\) \{\n {2}b = `\\``;\n {2}c = \/\[`"\/\]\/g\n\}\nd ?`e {2}\$\{\{f:1\}\.f\}`$/);
});

test('ordinary CSS of 500 KB, and code nested without end, take a moment', async () => {
  const { css, json, pretty } = await load;
  const t = Date.now();
  pretty('<style>' + '.a:hover{color:red}'.repeat(12000) + '</style>', 'html', lib);
  css('.a:hover{color:red}'.repeat(26000));
  css('a{&:hover{b:c}}'.repeat(30000));
  assert.ok(css('a{'.repeat(50000)).length < 6e6);
  assert.ok(json('['.repeat(50000)).length < 6e6);
  json('{"a":[1,2,3],"b":"c"},'.repeat(100000));
  assert.ok(Date.now() - t < 8000, String(Date.now() - t));
});
