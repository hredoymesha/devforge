const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../lib/originals.js');
const gen = require('../e2e/fuzzgen.js');

const MAP = 'https://shop.example/static/js/app.js.map';
const map = (over = {}) => JSON.stringify({ version: 3, sources: ['src/a.ts'], sourcesContent: ['let a;'], names: [], mappings: 'AAAA', ...over });
const data = (json) => 'data:application/json;charset=utf-8;base64,' + Buffer.from(json).toString('base64');
const read = (over, url = MAP) => O.read(map(over), url);
const places = (sources, over) => read({ sources, sourcesContent: sources.map(() => ''), ...over }).files.map((f) => [...f.dirs, f.name].join(' > '));

test('refs: the comment at the end, or what the server says in its header, which comes first', () => {
  assert.deepEqual(O.refs('a();\n//# sourceMappingURL=app.js.map'), ['app.js.map']);
  assert.deepEqual(O.refs('a{}\n/*# sourceMappingURL=a.css.map */'), ['a.css.map']);
  assert.deepEqual(O.refs('a();\n//# sourceMappingURL=app.js.map', 'https://maps.example/1.map'), ['https://maps.example/1.map']);
  assert.deepEqual(O.refs('a();', ' /m/1.map '), ['/m/1.map']);
  assert.deepEqual(O.refs('a();', ''), []);
  assert.deepEqual(O.refs(''), []);
});

test('refs: a development bundle that runs every module with eval has a map in each of them', () => {
  const one = data(map());
  const two = data(map({ sources: ['src/b.ts'] }));
  const part = (d) => 'eval("let a;//# sourceURL=[module]\\n//# sourceMappingURL=' + d + '\\n//# sourceURL=webpack-internal:///./src/a.ts\\n");\n';
  assert.deepEqual(O.refs(part(one) + part(two) + '/* runtime */' + 'x();'.repeat(1000)), [one, two]);
  // The last module right at the end, where the comment of the file itself would be.
  assert.deepEqual(O.refs(part(one) + part(two)), [one, two]);
  // A file that only speaks of such a comment has no map.
  assert.deepEqual(O.refs('const re = "sourceMappingURL=data:";' + 'x();'.repeat(1000)), []);
});

test('read: the text, the size in bytes and the name each source has in the map', () => {
  const r = read({ sources: ['src/a.ts', 'src/é.css', 'c.js'], sourcesContent: ['let a;', 'é', ''] });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.files.map((f) => [f.path, f.text, f.size]), [['src/a.ts', 'let a;', 6], ['src/é.css', 'é', 2], ['c.js', '', 0]]);
});

test('read: folders come from the name, without the address part and without steps up', () => {
  assert.deepEqual(
    places(['webpack://my-app/./src/App.vue?1a2b', 'webpack:///./src/x.js', 'webpack/runtime/get', '../../src/deep/y.ts', '/home/me/z.ts', 'C:\\work\\w.ts', 'file:///C:/work/v.ts', 'turbopack:///[project]/app/page.tsx', 'https://cdn.example/lib/u.js?v=1', 'plain.js', 'a//b.js']),
    ['my-app > src > App.vue?1a2b', 'src > x.js', 'webpack > runtime > get', 'src > deep > y.ts', 'home > me > z.ts', 'C: > work > w.ts', 'C: > work > v.ts', '[project] > app > page.tsx', 'cdn.example > lib > u.js?v=1', 'plain.js', 'a > b.js']
  );
  assert.deepEqual(places(['a.ts', '/b.ts'], { sourceRoot: 'webpack://x/src' }), ['x > src > a.ts', 'x > src > b.ts']);
  assert.deepEqual(places(['x/', 'webpack://', '..', '']), ['x', '(no name)', '(no name)', '(no name)']);
  // A "?" can hold slashes: they are not folders.
  assert.deepEqual(places(['webpack:///./src/a.css?./node_modules/css-loader/x.js!./b']), ['src > a.css?./node_modules/css-loader/x.js!./b']);
});

test('read: a source without its text keeps the address the map gives, when it is one', () => {
  const at = (sources, over) => read({ sources, sourcesContent: undefined, ...over }).files.map((f) => [f.text, f.url]);
  assert.deepEqual(at(['../../src/a.ts', '/b.ts', 'https://cdn.example/c.ts', 'webpack:///d.ts', 'file:///e.ts', 'javascript:alert(1)', 'C:\\f.ts']), [
    [undefined, 'https://shop.example/src/a.ts'],
    [undefined, 'https://shop.example/b.ts'],
    [undefined, 'https://cdn.example/c.ts'],
    [undefined, ''],
    [undefined, ''],
    [undefined, ''],
    [undefined, ''],
  ]);
  assert.deepEqual(at(['a.ts'], { sourceRoot: '/src' }), [[undefined, 'https://shop.example/src/a.ts']]);
  // null in the list of texts is a missing text, and one that is there needs no address.
  assert.deepEqual(read({ sources: ['a.ts', 'b.ts'], sourcesContent: [null, 'b'] }).files.map((f) => [f.text, f.url]), [[undefined, 'https://shop.example/static/js/a.ts'], ['b', '']]);
});

test('read: a map in sections, and the line that keeps a map from running as a script', () => {
  const sections = JSON.stringify({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: JSON.parse(map()) }, { offset: { line: 9, column: 0 }, map: JSON.parse(map({ sources: ['b.ts'], sourcesContent: ['b'] })) }, { offset: { line: 10, column: 0 }, url: 'other.map' }] });
  assert.deepEqual(O.read(sections, MAP).files.map((f) => f.path), ['src/a.ts', 'b.ts']);
  for (const guard of [")]}'\n", ')]}\n', ")]}'", ')]}\'",\n', '\ufeff']) assert.equal(O.read(guard + map(), MAP).files.length, 1, JSON.stringify(guard));
});

test('read: what is not a source map says so', () => {
  assert.match(O.read('<!doctype html><title>Shop</title>', MAP).error, /not a source map/);
  for (const t of ['', '7', 'null', '[]', '{}', '"a"', '{"sources":7}']) assert.match(O.read(t, MAP).error, /not a source map/, t);
  assert.match(read({ sources: [] }).error, /names no original files/);
  assert.match(O.read(null, MAP).error, /is damaged/);
});

test('read: names that try to look like something else, or are nothing', () => {
  const r = read({ sources: ['src/\u202egnp.js', null, 7, 'a\u0000b.js', '__proto__/constructor', 'x'.repeat(5000), 'd/'.repeat(5000) + 'deep.js'], sourcesContent: [] });
  assert.deepEqual(r.files.map((f) => f.name).slice(0, 5), ['\ufffdgnp.js', '(no name)', '7', 'a\ufffdb.js', 'constructor']);
  // eslint-disable-next-line no-control-regex
  assert.ok(r.files.every((f) => f.name.length <= 80 && f.dirs.length <= O.MAX.depth && !/[\u0000\u202e]/.test(f.path)));
  assert.equal(r.files[6].name, 'deep.js');
});

test('read: a map with too many sources is cut, and says so', () => {
  const n = O.MAX.files + 5;
  const r = O.read(JSON.stringify({ version: 3, sources: Array.from({ length: n }, (_, i) => i + '.js'), mappings: '' }), MAP);
  assert.deepEqual([r.files.length, r.more], [O.MAX.files, 5]);
});

test('fuzz: odd maps never throw, and every file has a name (seed 7)', () => {
  const r = gen.rng(7);
  const odd = [null, undefined, 7, '', 'a', '/', '\\', '..', '://', 'webpack://', 'http://', 'http://[', '%', '?', 'a?b/c', {}, [], true, 'C:', '\ud800'];
  let made = 0;
  for (let i = 0; i < 4000; i++) {
    const list = () => r.pick([null, 'x', {}, Array.from({ length: r.int(5) }, () => r.pick(odd))]);
    const one = () => ({ version: r.pick([3, null]), sources: list(), sourcesContent: list(), sourceRoot: r.pick(odd) });
    const j = r.pick([one(), { sections: r.pick([null, 7, [null, { map: one() }, { map: null }, { map: { sections: [] } }]]) }]);
    const got = O.read(JSON.stringify(j), r.pick([MAP, '', 'https://shop.example/']));
    assert.ok(got.error || got.files.length);
    for (const f of got.files) {
      made++;
      assert.ok(f.name && f.path && Array.isArray(f.dirs) && f.dirs.every(Boolean), JSON.stringify(f));
      assert.ok(f.url === '' || /^https?:\/\//.test(f.url), f.url);
    }
  }
  assert.ok(made > 1000, String(made));
});
