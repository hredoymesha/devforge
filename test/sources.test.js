const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sources.js');
const gen = require('../e2e/fuzzgen.js');

const PAGE = 'https://shop.example/a/index.html?x=1';
const raw = (over = {}) => ({ page: PAGE + '#top', resources: [], inlineScripts: [], inlineStyles: [], nav: { status: 200, size: 900 }, timing: [], late: [], workers: [], ...over });
const byUrl = (r, u) => r.files.find((f) => f.url === u);

test('the page itself is the first file, without its #part', () => {
  const r = S.build(raw({ resources: [{ url: 'https://shop.example/a.js', kind: 'js', via: ['script'] }] }));
  assert.deepEqual(r.files[0], { id: PAGE, url: PAGE, origin: 'https://shop.example', name: 'index.html?x=1', path: '/a/index.html?x=1', kind: 'page', size: 900, status: 200 });
  assert.equal(r.files.length, 2);
});

test('a page listed again by one of its own links or frames stays one entry', () => {
  const r = S.build(raw({ resources: [{ url: PAGE, kind: 'html', via: ['iframe[src]'] }] }));
  assert.equal(r.files.length, 1);
  assert.equal(r.files[0].kind, 'page');
});

test('size and status come from the load records, and what the browser hides stays unknown', () => {
  const r = S.build(
    raw({
      resources: [
        { url: 'https://shop.example/a.js', kind: 'js', via: ['script'] },
        { url: 'https://shop.example/empty.css', kind: 'css', via: ['link[stylesheet]'] },
        { url: 'https://shop.example/gone.png', kind: 'image', via: ['img[src]'] },
        { url: 'https://cdn.example/lib.js', kind: 'js', via: ['script'] },
        { url: 'https://cdn.example/cors.js', kind: 'js', via: ['script'] },
        { url: 'https://shop.example/notyet.png', kind: 'image', via: ['img[data-src]'] },
      ],
      timing: [
        { url: 'https://shop.example/a.js', size: 1200, status: 200 },
        { url: 'https://shop.example/empty.css', size: 0, status: 200 },
        { url: 'https://shop.example/gone.png', size: 30, status: 404 },
        { url: 'https://cdn.example/lib.js', size: 0, status: 0 },
        { url: 'https://cdn.example/cors.js', size: 0, status: 200 },
      ],
    })
  );
  const facts = (u) => [byUrl(r, u).size, byUrl(r, u).status];
  assert.deepEqual(facts('https://shop.example/a.js'), [1200, 200]);
  // 0 is also what the browser reports for a file the server said has not changed (304).
  assert.deepEqual(facts('https://shop.example/empty.css'), [null, 200]);
  assert.deepEqual(facts('https://shop.example/gone.png'), [30, 404]);
  assert.deepEqual(facts('https://cdn.example/lib.js'), [null, null]);
  assert.deepEqual(facts('https://cdn.example/cors.js'), [null, 200]);
  assert.deepEqual(facts('https://shop.example/notyet.png'), [null, null]);
});

test('a file the server answered with an error is an error response, whatever its name says', () => {
  const at = (u) => 'https://shop.example' + u;
  const r = S.build(
    raw({
      nav: { status: 404, size: 900 },
      resources: [
        { url: at('/favicon.ico'), kind: 'image', via: ['perf:other'] },
        { url: at('/lib.js'), kind: 'js', via: ['script'] },
        { url: at('/chunk.js'), kind: 'api', via: ['perf:fetch'] },
        { url: at('/later.png'), kind: 'image', via: ['img[src]'] },
        { url: at('/moved.png'), kind: 'image', via: ['img[src]'] },
        { url: at('/frame'), kind: 'html', via: ['iframe[src]'] },
        { url: 'https://cdn.example/hidden.png', kind: 'image', via: ['img[src]'] },
      ],
      timing: [
        { url: at('/favicon.ico'), size: 9115, status: 404 },
        { url: at('/lib.js'), size: 40, status: 500 },
        { url: at('/chunk.js'), size: 40, status: 400 },
        { url: at('/later.png'), size: 40, status: 404 },
        { url: at('/later.png'), size: 700, status: 200 },
        { url: at('/moved.png'), size: 700, status: 399 },
        { url: at('/frame'), size: 40, status: 404 },
        { url: 'https://cdn.example/hidden.png', size: 0, status: 0 },
      ],
    })
  );
  const kind = (u) => byUrl(r, u).kind;
  assert.deepEqual(['/favicon.ico', '/lib.js', '/chunk.js'].map((u) => kind(at(u))), ['failed', 'failed', 'failed']);
  assert.equal(byUrl(r, at('/favicon.ico')).size, 9115);
  assert.deepEqual(['/later.png', '/moved.png'].map((u) => kind(at(u))), ['image', 'image']);
  // An error page is what the tab or the frame shows, so these two keep their type.
  assert.equal(r.files[0].kind, 'page');
  assert.equal(kind(at('/frame')), 'frame');
  // The browser does not say how the request to another site ended.
  assert.equal(kind('https://cdn.example/hidden.png'), 'image');
  assert.equal(S.TYPES.failed, 'Error response');
});

test('a file loaded twice keeps the last answer and a size once known', () => {
  const r = S.build(
    raw({
      resources: [{ url: 'https://shop.example/a.js', kind: 'js', via: ['script'] }],
      timing: [
        { url: 'https://shop.example/a.js', size: 500, status: 200 },
        { url: 'https://shop.example/a.js', size: 0, status: 0 },
        { url: 'https://shop.example/a.js', size: 0, status: 200 },
      ],
    })
  );
  assert.deepEqual([byUrl(r, 'https://shop.example/a.js').size, byUrl(r, 'https://shop.example/a.js').status], [500, 200]);
});

test('data requests are counted, not listed; code, fonts and pictures a script fetched are listed', () => {
  const api = (u) => ({ url: 'https://shop.example' + u, kind: 'api', via: ['perf:fetch'] });
  const r = S.build(raw({ resources: [api('/api/cart'), api('/data.json'), api('/part.html'), api('/calc.wasm?v=2'), api('/chunk.js'), api('/f.woff2')] }));
  assert.equal(r.requests, 3);
  assert.deepEqual(r.files.slice(1).map((f) => [f.name, f.kind]), [['calc.wasm?v=2', 'wasm'], ['chunk.js', 'js'], ['f.woff2', 'font']]);
});

test('frames, the manifest and service workers have their own type', () => {
  const r = S.build(
    raw({
      resources: [
        { url: 'https://ads.example/f', kind: 'html', via: ['iframe[src]'] },
        { url: 'https://shop.example/app.webmanifest', kind: 'json', via: ['link[manifest]'] },
        { url: 'https://shop.example/sw.js', kind: 'js', via: ['perf:other'] },
      ],
      workers: ['https://shop.example/sw.js', 'https://shop.example/other/sw.js'],
    })
  );
  assert.equal(byUrl(r, 'https://ads.example/f').kind, 'frame');
  assert.equal(byUrl(r, 'https://shop.example/app.webmanifest').kind, 'manifest');
  assert.equal(byUrl(r, 'https://shop.example/sw.js').kind, 'sw');
  assert.equal(byUrl(r, 'https://shop.example/other/sw.js').kind, 'sw');
  assert.equal(r.files.filter((f) => f.kind === 'sw').length, 2);
});

test('files seen only later are listed too; blob addresses are not', () => {
  const r = S.build(
    raw({
      late: [{ url: 'https://shop.example/late.js', kind: 'script' }, { url: 'https://shop.example/late.json', kind: 'data' }, { url: 'blob:https://shop.example/1', kind: 'script' }],
    })
  );
  assert.equal(byUrl(r, 'https://shop.example/late.js').kind, 'js');
  assert.equal(r.files.length, 2);
  assert.equal(r.requests, 1);
});

test('inline scripts and styles are files of their own, with their size in bytes', () => {
  const r = S.build(
    raw({
      inlineScripts: [
        { index: 0, type: 'classic', code: 'let a = "é";', truncated: false },
        { index: 2, type: 'module', code: 'import "/x.js"', truncated: false },
        { index: 3, type: 'application/ld+json', code: '{}', truncated: false },
        { index: 4, type: 'importmap', code: '{"imports":{}}', truncated: false },
        { index: 5, type: 'text/x-template', code: '<b></b>', truncated: true },
      ],
      inlineStyles: [{ index: 0, css: 'a{}' }],
    })
  );
  const inline = r.files.filter((f) => f.inline);
  assert.deepEqual(inline.map((f) => [f.name, f.kind, f.size]), [
    ['Inline script 1', 'js', 13],
    ['Inline script 2 (module)', 'js', 14],
    ['Inline script 3 (application/ld+json)', 'json', 2],
    ['Inline script 4 (importmap)', 'json', 14],
    ['Inline script 5 (text/x-template)', 'other', null],
    ['Inline style 1', 'css', 3],
  ]);
  assert.equal(new Set(r.files.map((f) => f.id)).size, r.files.length);
  assert.equal(inline[0].text, 'let a = "é";');
  assert.equal(inline[4].truncated, true);
});

test('groups: the origin of the page first, then the others by name, inline last', () => {
  const at = (u) => ({ url: u, kind: 'js', via: ['script'] });
  const r = S.build(raw({ resources: [at('https://z.example/1.js'), at('https://b.example/2.js'), at('https://shop.example/b/2.js'), at('https://shop.example/b/10.js'), at('http://shop.example/3.js')], inlineStyles: [{ index: 0, css: 'a{}' }] }));
  const g = S.groups(r.files);
  assert.deepEqual(g.map((x) => x.label), ['shop.example', 'b.example', 'http://shop.example', 'z.example', 'Inline']);
  assert.deepEqual(g[0].files.map((f) => f.path), ['/a/index.html?x=1', '/b/2.js', '/b/10.js']);
});

test('the filter looks for every word in the address or name, and at the type', () => {
  const r = S.build(raw({ resources: [{ url: 'https://cdn.example/lib/App.js', kind: 'js', via: [] }, { url: 'https://cdn.example/lib/app.css', kind: 'css', via: [] }], inlineStyles: [{ index: 0, css: 'a{}' }] }));
  const names = (q, k) => S.filter(r.files, q, k).map((f) => f.name);
  assert.deepEqual(names('app cdn'), ['App.js', 'app.css']);
  assert.deepEqual(names(' APP ', 'css'), ['app.css']);
  assert.deepEqual(names('', 'css'), ['app.css', 'Inline style 1']);
  assert.deepEqual(names('inline'), ['Inline style 1']);
  assert.deepEqual(names('nothing'), []);
  assert.equal(names('').length, 4);
});

test('says when a limit cut the list', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ url: 'https://shop.example/' + i + '.png', kind: 'image', via: [] }));
  const times = (n) => many(n).map((x) => ({ url: x.url, size: 1, status: 200 }));
  assert.deepEqual(S.build(raw()).limits, { files: false, records: false, inline: false });
  assert.equal(S.build(raw({ resources: many(5000) })).limits.files, true);
  assert.equal(S.build(raw({ timing: times(250) })).limits.records, true);
  assert.equal(S.build(raw({ timing: times(251) })).limits.records, false);
  assert.equal(S.build(raw({ inlineScripts: Array.from({ length: 500 }, (_, i) => ({ index: i, type: 'classic', code: 'x' })) })).limits.inline, true);
});

test('names stay readable: a folder address, an encoded name, a very long query', () => {
  assert.equal(S.nameOf('https://a.example/'), '(index)');
  assert.equal(S.nameOf('https://a.example/docs/'), 'docs/');
  assert.equal(S.nameOf('https://a.example/x/%E0%A6%AC.js'), 'ব.js');
  assert.equal(S.nameOf('https://a.example/x/%E0%A6.js'), '%E0%A6.js');
  assert.ok(S.nameOf('https://a.example/a.js?' + 'q'.repeat(5000)).length <= 80);
  // A name with a text-direction mark could show another ending than the real one.
  assert.ok(!/[\u202a-\u202e\u2066-\u2069]/.test(S.nameOf('https://a.example/photo%E2%80%AEgpj.exe')));
});

test('fuzz: odd input never throws and every file has an id, a name and a type (seed 11)', () => {
  const r = gen.rng(11);
  const pick = r.pick;
  const urls = ['', null, undefined, 'x', 'https://', 'https://a.example/%', 'data:text/css,a', 'javascript:1', 'ftp://a.example/x.js', 'https://a.example/a.js', 'https://a.example:99/\u202e', 7, {}];
  let made = 0;
  for (let i = 0; i < 3000; i++) {
    const list = (f) => Array.from({ length: r.int(5) }, f);
    const out = S.build(
      raw({
        resources: list(() => pick([null, { url: pick(urls), kind: pick(['js', 'api', null, 'zzz']), via: pick([null, [], ['script']]) }])),
        timing: list(() => pick([null, { url: pick(urls), size: pick([NaN, -1, 3, 'x']), status: pick([0, 200, 'x']) }])),
        late: list(() => pick([null, { url: pick(urls), kind: pick(['script', 'data', null]) }])),
        workers: list(() => pick(urls)),
        inlineScripts: list(() => pick([null, { type: pick([null, 'module']), code: pick([null, 'x']) }])),
        inlineStyles: list(() => pick([null, { css: pick([null, 'x']) }])),
        nav: pick([null, {}, { status: 0, size: 0 }]),
      })
    );
    for (const f of out.files) {
      made++;
      assert.ok(f.id && f.name && S.TYPES[f.kind], JSON.stringify(f));
      assert.ok(f.size === null || (Number.isFinite(f.size) && f.size >= 0), JSON.stringify(f));
      if (!f.inline) assert.match(f.url, /^https?:/);
    }
    S.groups(S.filter(out.files, 'a', ''));
  }
  assert.ok(made > 3000);
});
