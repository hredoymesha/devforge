// Names, folders and the README of files saved from the Sources tab (lib/sourcesave.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sourcesave.js');
const Sources = require('../lib/sources.js');
const Originals = require('../lib/originals.js');

const at = (url, kind = 'other') => ({ id: url, url, origin: new URL(url).origin, name: Sources.nameOf(url), path: new URL(url).pathname, kind, frame: 'f' });
const inline = (id, name, kind, frame = 'f') => ({ id, inline: true, name, path: name, origin: '', url: '', kind, frame });
const originals = (paths, id = 3, by = 'app.js') => Originals.read(JSON.stringify({ version: 3, sources: paths, sourcesContent: paths.map(() => 'x') }), 'https://a.test/app.js.map').files.map((f, i) => ({ ...f, id: 'map:' + id + ':' + i, kind: 'source', by }));
const paths = (files, cut = 0) => S.pack(files.map((f) => (f.file ? f : { file: f, type: '', data: 'x' })), cut).map((f) => f.path);

test('one file gets its own name, with an ending that says what it is', () => {
  const name = (f, type = '', pretty = false) => S.nameOf(f, type, pretty);
  assert.equal(name(at('https://a.test/js/app.min.js?v=3')), 'app.min.js');
  assert.equal(name(at('https://a.test/js/app.min.js?v=3'), 'text/javascript', true), 'app.min.pretty.js');
  assert.equal(name(at('https://a.test/', 'page'), 'text/html; charset=utf-8'), 'index.html');
  assert.equal(name(at('https://a.test/docs/intro/', 'page'), 'text/html'), 'index.html');
  assert.equal(name(at('https://a.test/about', 'page'), 'text/html'), 'about.html');
  assert.equal(name(at('https://a.test/shop.php', 'page'), 'text/html'), 'shop.php.html');
  assert.equal(name(at('https://a.test/load.php?m=site'), 'text/css'), 'load.php.css');
  assert.equal(name(at('https://a.test/caf%C3%A9.js')), 'café.js');
  assert.equal(name(at('https://a.test/no-ending'), '', true), 'no-ending.pretty');
  assert.equal(name(inline('inline:script:0', 'Inline script 1', 'js')), 'inline-script-1.js');
  assert.equal(name(inline('inline:script:1', 'Inline script 2 (importmap)', 'json')), 'inline-script-2.json');
  assert.equal(name(inline('inline:script:2', 'Inline script 3 (text/x-template)', 'other')), 'inline-script-3.txt');
  assert.equal(name(inline('f0 inline:style:0', 'Inline style 1', 'css', 'f0'), '', true), 'inline-style-1.pretty.css');
});

test('an original file is saved under the name in its map, whole and without its query', () => {
  const [vue, long, longer, none, dots] = originals(['webpack://shop/./src/App.vue?1a2b', 'src/' + 'a'.repeat(90) + '.tsx', 'src/' + 'a'.repeat(120) + '.tsx', '', 'src/..']);
  assert.equal(S.nameOf(vue, ''), 'App.vue');
  assert.equal(S.nameOf(long, ''), 'a'.repeat(90) + '.tsx');
  assert.match(S.nameOf(longer, ''), /^a{80}~\w+\.tsx$/);
  assert.equal(S.nameOf(none, ''), '(no name)');
  assert.ok(!/[/\\]|^\.+$/.test(S.nameOf(dots, '')));
});

test('a name cannot leave the folder, hide its ending or be one that Windows keeps for itself', () => {
  for (const p of ['..\\..\\evil.js', '../../../etc/passwd', 'C:\\Windows\\x.js', 'a/con.js', 'photo\u202egpj.exe', 'a/%2e%2e/b.js', 'a:b.js', 'x. ', '/', 'a//b.js']) {
    const [f] = originals([p]);
    for (const out of [S.nameOf(f, ''), ...paths([f])]) {
      assert.ok(!/^[/\\]|[\\:\u202e]|(^|\/)\.\.?(\/|$)|[. ](\/|$)|(^|\/)(con|nul)(\.|\/|$)/i.test(out), p + ' -> ' + out);
      assert.ok(out.length > 0);
    }
  }
});

test('a ZIP has the files by site and folder, inline code and original files apart', () => {
  const files = [
    { file: at('https://a.test/', 'page'), type: 'text/html', data: 'x' },
    at('https://a.test/js/app.js'),
    at('https://a.test/js/app.js?v=2'),
    at('https://cdn.test:8443/lib/x.css'),
    inline('inline:script:0', 'Inline script 1', 'js'),
    inline('f0 inline:script:0', 'Inline script 1', 'js', 'f0'),
    ...originals(['webpack://shop/./src/a.ts', 'webpack://shop/./src/A.ts', 'src/a.ts?x=1']),
    ...originals(['src/a.ts'], 5),
  ];
  const got = paths(files);
  assert.deepEqual(got.slice(0, 2), ['site/a.test/index.html', 'site/a.test/js/app.js']);
  assert.match(got[2], /^site\/a\.test\/js\/app~\w+\.js$/);
  assert.deepEqual(got.slice(3, 8), ['site/cdn.test_8443/lib/x.css', 'inline/inline-script-1.js', 'inline/frame-1/inline-script-1.js', 'original-sources/app.js/shop/src/a.ts', 'original-sources/app.js/shop/src/A~2.ts']);
  assert.match(got[8], /^original-sources\/app\.js\/src\/a~\w+\.ts$/);
  assert.equal(got[9], 'original-sources/app.js~2/src/a.ts');
  assert.equal(new Set(got.map((p) => p.toLowerCase())).size, got.length);
  const frames = ['f0', 'f0/1', 'f0'].map((k, i) => inline(k + ' inline:script:' + i, 'Inline script ' + (i + 1), 'js', k));
  assert.deepEqual(paths(frames), ['inline/frame-1/inline-script-1.js', 'inline/frame-2/inline-script-2.js', 'inline/frame-1/inline-script-3.js']);
});

test('a file and a folder of one name both have a place, and so has the same name fifty times', () => {
  const got = paths([at('https://a.test/a'), at('https://a.test/a/b'), at('https://a.test/a/b/c'), ...originals(Array(120).fill('src/x.ts'))]);
  const low = got.map((p) => p.toLowerCase());
  assert.equal(new Set(low).size, got.length);
  for (const p of low) assert.ok(!low.some((q) => q.startsWith(p + '/')), p);
});

test('a folder of the list is the first thing in its own ZIP', () => {
  const raw = { page: 'https://a.test/docs/5.3/intro/', resources: ['https://a.test/docs/5.3/assets/js/a.js', 'https://a.test/docs/5.3/assets/b.png', 'https://a.test//twice/c.js', 'https://cdn.test/x.js'].map((url) => ({ url })) };
  const scan = Sources.join({ ...raw, inlineScripts: [{ code: 'x' }] }, []);
  scan.maps = { of: '', list: [{ id: 0, name: 'a.js', title: '', state: 'read', files: originals(['src/one/a.ts', 'src/one/b.ts', 'src/c.ts'], 0, 'a.js') }] };
  const all = [];
  const walk = (nodes) => nodes.forEach((n) => (all.push(n), n.kids && walk(n.kids)));
  walk(Sources.tree(scan));
  const zip = (label, type) => {
    const n = all.find((x) => x.label === label && (!type || x.type === type));
    return paths(S.inside(n), S.cutOf(n));
  };
  assert.deepEqual(zip('assets/'), ['assets/js/a.js', 'assets/b.png']);
  assert.deepEqual(zip('js/'), ['js/a.js']);
  assert.deepEqual(zip('/twice/'), ['twice/c.js']);
  assert.deepEqual(zip('cdn.test'), ['cdn.test/x.js']);
  assert.deepEqual(zip('Inline'), ['inline/inline-script-1.js']);
  assert.deepEqual(zip('a.js', 'map').sort(), ['a.js/src/c.ts', 'a.js/src/one/a.ts', 'a.js/src/one/b.ts']);
  assert.deepEqual(zip('one/'), ['one/a.ts', 'one/b.ts']);
  assert.equal(zip('Original sources (maps)').length, 3);
  assert.equal(zip('This page').length, 9);
  assert.deepEqual(S.inside(all.find((n) => n.type === 'ask')), []);
});

test('20,000 original files are placed in good time', () => {
  const files = originals(Array.from({ length: 20000 }, (_, i) => 'src/' + (i % 200) + '/f' + (i >> 3) + '.ts'));
  const t = Date.now();
  const got = paths(files);
  assert.ok(Date.now() - t < 4000, Date.now() - t + ' ms');
  assert.equal(new Set(got).size, 20000);
});

test('the README says what is in the ZIP and what is not, and why', () => {
  const page = 'https://a.test/?token=abc';
  const text = S.readme({ page, at: '2026-12-31T06:00:00.000Z', what: 'js/', missed: [{ name: 'big.js', url: 'https://a.test/js/big.js?token=abc', why: 'over 25 MB' }], bare: ['film.webm'], textless: 2, cut: ['Inline script 4'], paths: ['js/a.js', 'original-sources/a.js/x.ts'] });
  assert.match(text, /^# Files from a\.test\n/);
  assert.match(text, /2026-12-31/);
  assert.match(text, /`js\/`/);
  assert.match(text, /https:\/\/a\.test\/js\/big\.js.*over 25 MB/);
  assert.match(text, /original-sources\//);
  assert.match(text, /2 original files/);
  assert.match(text, /Inline script 4/);
  assert.match(text, /without your cookies.*film\.webm/);
  assert.ok(!text.includes('token=abc'));
  const plain = S.readme({ page, at: '', what: '', missed: [], bare: [], textless: 0, cut: [], paths: ['site/a.js'] });
  assert.ok(!/Not saved|original|cookies/i.test(plain), plain);
  const many = S.readme({ page, at: '', what: '', missed: Array.from({ length: 900 }, (_, i) => ({ name: 'n' + i, url: '', why: 'x\n# y' })), bare: [], textless: 0, cut: [], paths: [] });
  assert.match(many, /and 400 more/);
  assert.ok(!/^# y/m.test(many));
});

test('a set gives back the bytes of each file, in any encoding', () => {
  const file = at('https://a.test/js/app.js', 'js');
  const keep = (data, type = 'text/javascript', page) => S.keep({ file, type, data: Uint8Array.from(data) }, page);
  const back = (kept) => {
    const [, f] = S.unpack({ readme: 'r', files: [{ path: 'a', ...JSON.parse(JSON.stringify(kept)) }] });
    return [...(typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data)];
  };
  const code = 'let a = "বাংলা 😀";\r\n'.repeat(3) + '\0';
  const utf8 = [...new TextEncoder().encode(code)];
  assert.deepEqual(keep(utf8), { lang: 'js', text: code });
  assert.deepEqual(back(keep(utf8)), utf8);
  // Its mark is not in the text on show, but in the file.
  const marked = [0xef, 0xbb, 0xbf, 97];
  assert.deepEqual(back(keep(marked)), marked);
  assert.equal(S.textOf(keep(marked)), 'a');
  const latin = [0x2f, 0x2f, 0xe9, 0xff];
  assert.deepEqual(keep(latin, 'text/javascript; charset=windows-1252'), { lang: 'js', raw: '//\xe9\xff', charset: 'windows-1252' });
  assert.equal(S.textOf(keep(latin, '', 'windows-1252')), '//éÿ');
  assert.deepEqual(back(keep(latin, '', 'windows-1252')), latin);
  // Not valid in the encoding it names.
  assert.deepEqual(back(keep(latin)), latin);
  assert.equal(S.textOf(keep(latin)), '//\ufffd\ufffd');
  const wide = [0xff, 0xfe, 97, 0, 98, 0];
  assert.equal(S.textOf(keep(wide)), 'ab');
  assert.deepEqual(back(keep(wide)), wide);
  // UTF-8 that the server calls something else is read as the browser reads it.
  assert.equal(S.textOf(keep([0xc3, 0xa9], 'text/css; charset=iso-8859-1')), 'Ã©');
  const long = Array.from({ length: 100000 }, (_, i) => 128 + (i % 128));
  assert.deepEqual(back(keep(long, 'text/plain; charset=koi8-r')), long);
  assert.equal(keep([0, 1, 2, 3, 0, 1], ''), null);
  assert.equal(keep([97], 'image/png'), null);
});

test('a set starts with its README, and only files that are not text stay out', () => {
  const set = { readme: '# x', files: [{ path: 'site/a.js', text: 'a' }, { path: 'site/b.js', raw: '\xe9', charset: 'windows-1252' }] };
  assert.deepEqual(S.unpack(set), [{ path: 'README.md', data: '# x' }, { path: 'site/a.js', data: 'a' }, { path: 'site/b.js', data: Uint8Array.of(0xe9) }]);
  const out = [at('https://a.test/a.png', 'image'), at('https://a.test/a.woff2', 'font'), at('https://a.test/a.mp4', 'media'), at('https://a.test/a.wasm', 'wasm')];
  const into = [at('https://a.test/a.js', 'js'), at('https://a.test/a.svg?x', 'image'), at('https://a.test/a', 'page'), at('https://a.test/late.js', 'failed'), inline('inline:script:0', 'Inline script 1', 'js'), { ...at('https://a.test/x.ts'), kind: 'source' }];
  assert.deepEqual([...out, ...into].map(S.wordless), [true, true, true, true, false, false, false, false, false, false]);
  assert.equal(S.SET, 10 * 1024 * 1024);
  const readme = (other) => S.readme({ page: 'https://a.test/', at: '', what: '', missed: [], bare: [], textless: 0, other, cut: [], paths: ['site/a.js'] });
  assert.match(readme(1), /\n1 file is not here, because the Workspace holds only code and text: pictures, fonts and the like\.\n/);
  assert.match(readme(5), /\n5 files are not here, because/);
  assert.doesNotMatch(readme(0), /not here/);
});
