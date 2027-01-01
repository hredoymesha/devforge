// lib/classfind.mjs and lib/classuse.js: where the classes of an element are used as selectors, and how that is listed.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/classuse.js');
const load = import('../lib/classfind.mjs');

const look = async (css, names = ['btn'], { max = 100, scss = false } = {}) => {
  const { find } = await load;
  return find(css, names, { most: max, scss });
};
const lines = async (...a) => (await look(...a)).hits.map((x) => x.line + ' ' + x.hit);

test('a class is found in every kind of selector', async () => {
  for (const css of ['.btn{}', '.btn:hover{}', '.a .btn{}', '.btn.active{}', '.active.btn{}', 'a.btn{}', 'h1,.btn,h2{}', '.a>.btn+p{}', ':not(.btn){}', ':is(.a,.btn) i{}', '.btn::before{}', '.btn[data-x]{}', '#x.btn{}', '*.btn{}', '.btn/**/{}', '.btn\n{}'])
    assert.deepEqual(await lines(css), ['1 .btn'], css);
  assert.deepEqual(await lines('.btn:hover,\n.btn:focus{}'), ['1 .btn', '2 .btn']);
  assert.deepEqual(await lines('.BTN{}'), []);
});

test('and not where only a part of a name, an id or a tag is the same', async () => {
  for (const css of ['.btn-primary{}', '.mybtn{}', '#btn{}', 'btn{}', '.btn_x{}', '.btn2{}', '.btné{}', '.btn\\:x{}', '.-btn{}', '[class=btn]{}', '[class~=".btn"]{}', 'a\\.btn{}']) assert.deepEqual(await lines(css), [], css);
});

test('nor in comments, texts, addresses and values', async () => {
  for (const css of ['/* .btn{} */', '/* .btn{', 'a/* .btn */{}', 'a{color:red/*;.btn{}*/}', 'a{}/* x */.b/*.btn*/ i{}', 'a{content:".btn{"}', "a{content:'.btn{\\'.btn{'}", 'a{background:url(x.btn{.png)}', 'a{background:URL( x.btn.png )}', 'a{background:url(data:x;.btn{)}', 'a{--x:.btn;color:red}', 'a{--x:.btn}', '.btn;a{}', '@import url(a.btn.css);a{}', '@import "a.btn";a{}'])
    assert.deepEqual(await lines(css), [], css);
  // A text that is not closed ends with its line.
  assert.deepEqual(await lines('a{content:"x\n}.btn{}'), ['2 .btn']);
});

test('inside @media, @supports, @layer and nested rules, but not in the names of those', async () => {
  for (const css of ['@media (min-width:1.5em){.btn{}}', '@supports (display:grid){.btn{}}', '@layer base{.btn{}}', '@container card (width>1px){.btn{}}', '@media print{@layer x{.a{}.btn{}}}', '.card{color:red;.btn{}}', '.card{&.btn{}}', '@scope (.btn) to (.x){a{}}', '@charset "x";.btn{}'])
    assert.deepEqual(await lines(css), ['1 .btn'], css);
  for (const css of ['@layer ui.btn{a{}}', '@layer ui.btn;a{}', '@supports selector(.btn){a{}}', '/* x */ @layer ui.btn{a{}}']) assert.deepEqual(await lines(css), [], css);
});

test('names that CSS writes with a backslash', async () => {
  const names = ['md:flex', 'w-1/2', '2xl', 'top-[3px]', 'p-1.5', 'naïve'];
  const css = ['.md\\:flex{}', '.w-1\\/2{}', '.\\32 xl{}', '.\\000032xl{}', '.top-\\[3px\\]{}', '.p-1\\.5{}', '.na\\ef ve{}', '.naïve{}', '.w-1{}', '.md{}'].join('\n');
  const { hits } = await look(css, names);
  assert.deepEqual(hits.map((x) => x.line + ' ' + x.name), ['1 md:flex', '2 w-1/2', '3 2xl', '4 2xl', '5 top-[3px]', '6 p-1.5', '7 naïve', '8 naïve']);
  assert.equal(hits[0].hit, '.md\\:flex');
  assert.equal(hits[1].hit, '.w-1\\/2');
  assert.equal(css.slice(hits[1].at, hits[1].end), '.w-1\\/2');
});

test('in a file on one line a piece round the place is given, not the line', async () => {
  const css = '.x{color:red}'.repeat(20000) + '.a .btn:hover{color:#fff;background:#000;border:1px solid #123;margin:0 auto}' + '.y{color:red}'.repeat(20000);
  const { hits } = await look(css);
  assert.equal(hits.length, 1);
  const { before, hit, after, line, at } = hits[0];
  assert.equal(line, 1);
  assert.equal(css.slice(at, at + 4), '.btn');
  assert.match(before + hit + after, /^….*\.a \.btn:hover\{color:#fff;.*…$/);
  assert.ok((before + hit + after).length < 80, before + hit + after);
});

test('SCSS and Less: written out it is found, put together it is not', async () => {
  const scss = { scss: true };
  const two = async (css) => (await look(css, ['btn', 'btn-primary'], scss)).hits.map((x) => x.line + ' ' + x.name);
  assert.deepEqual(await two('.btn {\n  &-primary { color: red; }\n}'), ['1 btn']);
  assert.deepEqual(await two('.card {\n  // .btn { }\n  .btn { a: url(//x.y/z); }\n  &.btn-primary { }\n}'), ['3 btn', '4 btn-primary']);
  for (const css of ['.btn#{$x} {}', '.btn-#{$x}{}', '.#{$x}btn{}', '.btn@{x} {}', '.@{x}btn{}', '@include m(".btn") { a: b }', '@extend .btn;', '.btn();']) assert.deepEqual(await two(css), [], css);
  assert.deepEqual(await two('.a-#{map-get($m, "{")} .btn { }'), ['1 btn']);
  assert.deepEqual(await two('.btn #{$x} { }'), ['1 btn']);
  assert.deepEqual(await two('a, // .btn { }\nb { }'), []);
  assert.deepEqual(await two('@at-root .btn { }'), ['1 btn']);
  // Only there is // a comment.
  assert.deepEqual(await lines('a{}//\n.btn{}'), ['2 .btn']);
  assert.deepEqual(await lines('// .btn{}'), ['1 .btn']);
});

test('every place counts, and of each class only so many are given', async () => {
  const css = '.a{}'.repeat(5) + '.b{}'.repeat(2);
  const { find } = await load;
  const got = find(css, ['a', 'b', 'c'], { most: 3 });
  assert.deepEqual(got.counts, { a: 5, b: 2, c: 0 });
  assert.deepEqual(got.hits.map((x) => x.name).join(''), 'aaabb');
  assert.equal(find(css, ['a', 'b'], { most: 3, room: 4 }).hits.length, 4);
  assert.deepEqual(find('.toString{}.__proto__{}', ['toString', '__proto__'], { most: 9 }).hits.map((x) => x.name), ['toString', '__proto__']);
});

test('lines are counted with every line end', async () => {
  assert.deepEqual(await lines('a{}\r\n.btn{}\r.btn{}\n\n.btn{}'), ['2 .btn', '3 .btn', '5 .btn']);
});

test('broken and hostile texts take little time', async () => {
  for (const css of ['.'.repeat(3e6), '{'.repeat(3e6), '"'.repeat(3e6), '/*'.repeat(15e5), 'url('.repeat(1e6), '.a\\'.repeat(1e6), '@'.repeat(3e6), '.btn'.repeat(1e6), ' '.repeat(3e6) + '@', '#{'.repeat(15e5), '.btn,'.repeat(6e5) + '{', '"' + 'a'.repeat(8e6) + '"', '\\'.repeat(3e6)])
    for (const scss of [false, true]) {
      const t = performance.now();
      await look(css, ['btn'], { scss });
      assert.ok(performance.now() - t < 2500, css.slice(0, 10) + ' ' + Math.round(performance.now() - t));
    }
});

const file = (kind, url, extra) => ({ id: url, url, kind, name: url.split('/').pop(), ...extra });
const from = (path, text = '') => ({ id: 'map:' + path, kind: 'source', url: '', name: path.split('/').pop(), path, dirs: path.split('/').slice(0, -1), by: 'app.css', text });

test('which files are looked in', () => {
  const all = [file('page', 'http://a/'), file('css', 'http://a/x.css'), file('css', 'http://a/x.css', { id: 'f0 x' }), file('js', 'http://a/x.js'), file('failed', 'http://a/gone.css'), { ...file('css', ''), id: 'inline:style:0', inline: true, name: 'Inline style 1' }, from('src/_btn.scss'), from('src/x.less'), from('src/old.css'), from('src/app.ts'), from('src/x.sass'), from('src/y.styl'), { ...from('src/bare.scss'), text: undefined }, { ...from('src/bare.ts'), text: undefined }];
  const got = C.files(all);
  assert.deepEqual(got.files.map((f) => f.id), ['http://a/x.css', 'inline:style:0', 'map:src/_btn.scss', 'map:src/x.less', 'map:src/old.css', 'map:src/x.sass', 'map:src/y.styl']);
  assert.equal(got.bare, 1);
  assert.equal(C.unfit(from('src/x.sass')), 'its rules have no braces');
  assert.equal(C.unfit(from('src/x.scss')), '');
  assert.ok(C.isScss(from('a.scss')) && C.isScss(from('a.less')) && !C.isScss(from('a.css')) && !C.isScss(file('css', 'http://a/x.scss')));
});

test('an original file whose name has a query is looked in too', () => {
  const list = [from('src/x.scss?v=1'), from('src/y.css?a.b'), from('src/app.ts?x.css'), from('src/old.sass?v=1')];
  assert.deepEqual(C.files(list).files.map((f) => f.path), ['src/x.scss?v=1', 'src/y.css?a.b', 'src/old.sass?v=1']);
  assert.ok(C.isScss(list[0]));
  assert.equal(C.unfit(list[3]), 'its rules have no braces');
});

const job = (over) => ({ state: 'done', done: 3, all: 3, missed: [], slow: [], bare: 0, classes: C.start(['btn', 'md:flex', 'js-go']), ...over });
const hit = (name, line) => ({ name, at: 0, end: 4, line, before: '', hit: '.' + name, after: '{}' });

test('the list: each class in the order of the element, its files, the places in them', () => {
  const j = job();
  C.add(j.classes, file('css', 'http://a/x.css'), { hits: [hit('btn', 1), hit('md:flex', 2), hit('btn', 9)], counts: { btn: 2, 'md:flex': 1, 'js-go': 0 } });
  C.add(j.classes, from('src/_btn.scss'), { hits: [hit('btn', 4)], counts: { btn: 1, 'md:flex': 0, 'js-go': 0 } });
  const t = C.tree(j);
  assert.deepEqual(t.map((n) => [n.label, n.said, (n.kids || []).map((k) => k.label + ' ' + k.found.count + ' ' + k.kids.map((x) => x.hit.line).join()).join('; ')]), [
    ['.btn', '3 places', 'x.css 2 1,9; src/_btn.scss 1 4'],
    ['.md:flex', '1 place', 'x.css 1 2'],
    ['.js-go', 'not found', ''],
  ]);
  assert.equal(t[2].kids, undefined);
  assert.equal(C.tree({ ...j, state: 'stopped' })[2].said, 'not found yet');
  assert.ok(t[0].open && t[0].kids[0].open);
  assert.equal(new Set(t.flatMap((n) => [n, ...(n.kids || []).flatMap((k) => [k, ...k.kids])]).map((n) => n.key)).size, 10);
  assert.equal(t[0].kids[0].kids[1].title, 'Line 9 of http://a/x.css');
  assert.equal(C.say(j), '4 places in 2 of 3 files.');
});

test('after 200 places the classes start closed', () => {
  const j = job({ classes: C.start(['a', 'b', 'c', 'd']) });
  const some = (name, n) => Array.from({ length: n }, () => hit(name, 1));
  C.add(j.classes, file('css', 'http://a/x.css'), { hits: [...some('a', 100), ...some('b', 99), ...some('c', 1), ...some('d', 1)], counts: { a: 100, b: 99, c: 1, d: 1 } });
  assert.deepEqual(C.tree(j).map((n) => n.open), [true, true, true, false]);
});

test('what is said while it works, when it ends and when there is more than is listed', () => {
  assert.equal(C.say(job({ state: 'busy', done: 1 })), 'Looking in 1 of 3 files.');
  assert.equal(C.say(job({ state: 'stopped', done: 1 })), 'Stopped after 1 of 3 files. 0 places so far.');
  assert.equal(C.say(job({ state: 'full', done: 1 })), 'At most 50 MB are read in one go, so it paused after 1 of 3 files. 0 places so far.');
  assert.equal(C.say(job()), 'None of these classes is in a selector in the 3 CSS files of this page.');
  assert.equal(C.say(job({ all: 1, done: 1 })), 'None of these classes is in a selector in the one CSS file of this page.');
  assert.equal(C.say(job({ all: 0, done: 0 })), 'This page has no CSS files to look in.');
  const j = job();
  C.add(j.classes, file('css', 'http://a/x.css'), { hits: Array.from({ length: C.MAX }, () => hit('btn', 1)), counts: { btn: C.MAX + 1234, 'md:flex': 0, 'js-go': 0 } });
  assert.equal(C.say(j), '1,334 places in 1 of 3 files. Of each class at most 100 a file are listed, and 5,000 in all. 1,234 more are not.');
  assert.deepEqual(C.room(j.classes), { most: 100, room: 4900 });
});

test('which element, and why there is nothing to look for', () => {
  const el = (over) => ({ tag: 'button', id: 'go', classes: ['btn'], ...over });
  assert.equal(C.who(el()), '<button id="go">');
  assert.equal(C.who(el({ id: '' })), '<button>');
  assert.match(C.who(el({ id: 'x'.repeat(200) })), /^<button id="x{39}…">$/);
  assert.equal(C.cannot(null), 'No element is selected. Click Pick, then an element on the page.');
  assert.equal(C.cannot(el({ classes: [] })), 'The selected element, <button id="go">, has no classes.');
  assert.equal(C.cannot(el()), '');
});

test('names with & are said to be missing once SCSS or Less was looked in', () => {
  const NESTED = 'Names put together in SCSS or Less, such as &-name, cannot be found there, only names that are written out.';
  assert.deepEqual(C.notes(job()), []);
  assert.deepEqual(C.notes(job({ scss: true })), [NESTED]);
  assert.match(C.notes(job({ inShadow: true }))[0], /^This element is in a shadow root\. Style blocks in there are not in this list\.$/);
});
