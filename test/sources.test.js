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

test('a file that a link or a stylesheet asked for late is CSS only when the page or its address says so', () => {
  const at = (x) => 'https://shop.example/' + x;
  const r = S.build(
    raw({
      resources: [
        { url: at('anim.riv'), kind: 'other', via: ['perf:link'] },
        { url: at('model'), kind: 'other', via: ['perf:link'] },
        { url: at('css2?family=Inter'), kind: 'css', via: ['link[stylesheet]'] },
      ],
      late: [...['anim.riv', 'model', 'css2?family=Inter', 'gone', 'late.css', 'brand.woff2', 'pic.png'].map((x) => ({ url: at(x), kind: 'stylesheet' })), { url: at('sheet'), kind: 'stylesheet', via: 'added to the page' }],
    })
  );
  assert.deepEqual(r.files.slice(1).map((f) => f.name + ' ' + f.kind), ['anim.riv other', 'model other', 'css2?family=Inter css', 'gone other', 'late.css css', 'brand.woff2 font', 'pic.png image', 'sheet css']);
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

const js = (u) => ({ url: u, kind: 'js', via: ['script'] });
const frame = (path, over = {}) => ({ id: path.length ? 10 + path[0] : 0, path, url: 'https://shop.example/f' + path.join('-') + '.html', kids: 0, refs: [], timing: [], nav: { status: 200, size: 50 }, inlineScripts: [], inlineStyles: [], ...over });
const every = () => true;
// The tree as text: two spaces a level.
const draw = (r, open = every, max) => S.rows(S.tree(r), open, max).filter((x) => x.type !== 'ask').map((x) => '  '.repeat(x.level - 1) + x.label + (x.kids && x.count !== null ? ' ' + x.count : ''));

test('tree: site of the page first, then the others by name, inline code last', () => {
  const r = S.join(raw({ resources: [js('https://z.example/1.js'), js('https://b.example/2.js'), js('https://shop.example/b/2.js'), js('https://shop.example/b/10.js'), js('http://shop.example/3.js')], inlineStyles: [{ index: 0, css: 'a{}' }] }));
  assert.deepEqual(draw(r), [
    'This page 7',
    '  shop.example 3',
    '    a/ 1',
    '      index.html?x=1',
    '    b/ 2',
    '      2.js',
    '      10.js',
    '  b.example 1',
    '    2.js',
    '  http://shop.example 1',
    '    3.js',
    '  z.example 1',
    '    1.js',
    '  Inline 1',
    '    Inline style 1',
    '  Original sources (maps)',
  ]);
});

test('tree: folders before files, a chain of single folders in one row, the page document on top', () => {
  const at = (p) => js('https://shop.example' + p);
  const r = S.join(raw({ page: 'https://shop.example/docs/', resources: [at('/docs/a.js'), at('/docs/x/y/z/1.js'), at('/docs/x/y/z/2.js'), at('/docs/k/l.js'), at('/docs/k/m/n.js'), at('/b.js')] }));
  assert.deepEqual(draw(r).slice(2, -1), ['    docs/ 6', '      k/ 2', '        m/ 1', '          n.js', '        l.js', '      x/y/z/ 2', '        1.js', '        2.js', '      (index)', '      a.js', '    b.js']);
});

test('tree: a file and a folder of one name, double slashes and odd names stay apart', () => {
  const at = (p) => js('https://shop.example' + p);
  const r = S.join(raw({ page: 'https://shop.example/', resources: [at('/lib'), at('/lib/'), at('/lib/a.js'), at('/lib//a.js'), at('/lib/a.js?v=1'), at('/__proto__/x.js'), at('/constructor/y.js'), at('/%E2%80%AEsj/a%2Fb.js')] }));
  const rows = S.rows(S.tree(r), every);
  assert.equal(new Set(rows.map((x) => x.key)).size, rows.length);
  assert.equal(rows.filter((x) => x.file).length, 9);
  assert.ok(rows.some((x) => x.label === '__proto__/') && rows.some((x) => x.label === 'constructor/'));
  assert.ok(!rows.some((x) => /[\u202a-\u202e]/.test(x.label)));
});

test('tree: what is open at first is the way to the page itself, and a closed row hides what is in it', () => {
  const at = (p) => js('https://shop.example' + p);
  const r = S.join(raw({ page: 'https://shop.example/docs/en/', resources: [at('/docs/en/a.js'), at('/docs/b/1.js'), at('/lib/c.js'), js('https://cdn.example/d.js')], inlineStyles: [{ index: 0, css: 'a{}' }] }), [frame([0], { refs: [js('https://shop.example/in-frame.js')] })]);
  assert.deepEqual(draw(r, (n) => n.open), [
    'This page 6',
    '  shop.example 4',
    '    docs/ 3',
    '      b/ 1',
    '      en/ 2',
    '        (index)',
    '        a.js',
    '    lib/ 1',
    '  cdn.example 1',
    '  Inline 1',
    '  Original sources (maps)',
    'Frame: f0.html 2',
  ]);
});

test('tree: level, place and number of siblings are right for a screen reader, also when a long folder is cut', () => {
  const many = Array.from({ length: 450 }, (_, i) => js('https://shop.example/m/' + i + '.js'));
  const nodes = S.tree(S.join(raw({ page: 'https://shop.example/', resources: many })));
  const all = S.rows(nodes, (n) => n.type !== 'maps', () => 200);
  const m = all.filter((x) => x.level === 4);
  assert.deepEqual([m.length, m[0].pos, m[0].set, m[199].pos], [201, 1, 450, 200]);
  assert.deepEqual([m[200].more, m[200].rest, m[200].parent], [true, 250, m[0].parent]);
  assert.deepEqual(all.filter((x) => x.level === 3).map((x) => [x.label, x.pos, x.set]), [['m/', 1, 2], ['(index)', 2, 2]]);
  assert.equal(all.find((x) => x.label === 'm/').count, 450);
  assert.equal(S.rows(nodes, every, (k) => (k === m[0].parent ? 600 : 200)).filter((x) => x.level === 4).length, 450);
});

test('frames: each one read has its own files, and its document is not listed twice', () => {
  const inFrame = 'https://ads.example/box.html?a=1&b=2';
  const top = raw({ resources: [{ url: inFrame, kind: 'html', via: ['iframe[src]'] }, js('https://shop.example/a.js')] });
  const r = S.join(top, [
    frame([], { kids: 2 }),
    frame([1, 0], { url: 'about:blank', inlineScripts: [{ type: 'classic', size: 12 }] }),
    frame([0], { url: inFrame, kids: 1, refs: [js('https://ads.example/x.js')], inlineStyles: [{ size: 5 }], timing: [{ url: 'https://ads.example/x.js', by: 'script', size: 70, status: 200 }, { url: 'https://ads.example/data', by: 'fetch', size: 9, status: 200 }] }),
    frame([1], { url: 'about:srcdoc', kids: 1 }),
  ]);
  assert.deepEqual(draw(r), [
    'This page 2', '  shop.example 2', '    a/ 1', '      index.html?x=1', '    a.js', '  Original sources (maps)',
    'Frame: box.html (ads.example) 3', '  ads.example 2', '    box.html?a=1&b=2', '    x.js', '  Inline 1', '    Inline style 1',
    'Frame without an address 1', '  Inline 1', '    Inline script 1',
  ]);
  const own = r.files.filter((f) => f.url === inFrame);
  assert.deepEqual(own.map((f) => [f.kind, f.size, f.status]), [['frame', 50, 200]]);
  assert.deepEqual([r.requests, r.unread], [1, { access: 0, browser: 1, empty: 1 }]);
  assert.equal(new Set(r.files.map((f) => f.id)).size, r.files.length);
  assert.equal(r.files.find((f) => f.name === 'Inline script 1').size, 12);
});

test('frames: one that was not read stays a file of the page, and is counted with the reason', () => {
  const at = (u) => ({ url: u, kind: 'html', via: ['iframe[src]'] });
  const r = S.join(raw({ resources: [at('https://no.example/'), at('https://pdf.example/a.pdf')] }), [frame([], { kids: 3 }), { id: 7, path: [0], denied: true }, frame([2])]);
  assert.deepEqual(r.files.map((f) => f.kind), ['page', 'frame', 'frame', 'frame']);
  assert.deepEqual(r.unread, { access: 1, browser: 1, empty: 0 });
  // A frame in a frame that says nothing is not one of those the page counted.
  const deep = S.join(raw(), [frame([], { kids: 2 }), { id: 7, path: [0], denied: true }, { id: 8, path: [0, 0], denied: true }, { id: 9, path: [0, 0, 1], denied: true }]);
  assert.deepEqual(deep.unread, { access: 3, browser: 1, empty: 0 });
});

test('frames: the first frame in the second and the eleventh are two places, and a filter leaves out the empty group for maps', () => {
  const r = S.join(raw(), [frame([], { kids: 11 }), frame([1], { kids: 1 }), frame([1, 0]), frame([10])]);
  assert.deepEqual(r.frames.map((f) => f.key), ['f', 'f1', 'f1.0', 'f10']);
  const some = S.rows(S.tree(r, S.filter(r.files, 'index', '')), every);
  assert.deepEqual(some.map((x) => x.label), ['This page', 'shop.example', 'a/', 'index.html?x=1']);
});

test('frames: the same frame twice, one whose place is not known, and more than the limit', () => {
  const r = S.join(raw(), [frame([], { kids: 2 }), frame([0], { url: 'https://a.example/f' }), frame([1], { url: 'https://a.example/f' }), frame([0], { id: 99, path: null }), frame([-1], { id: 98 })]);
  const nodes = S.tree(r);
  assert.equal(nodes.length, 5);
  assert.equal(new Set(nodes.map((n) => n.key)).size, 5);
  assert.equal(r.unread.browser, 0);
  const lots = Array.from({ length: 300 }, (_, i) => frame([i], { id: i + 1 }));
  const cut = S.join(raw(), [frame([], { kids: 300 }), ...lots]);
  assert.equal(S.tree(cut).length, 101);
  assert.equal(cut.limits.frames, true);
  assert.equal(r.limits.frames, false);
});

test('frames: one in a shadow root, known from its load record only, moves to its own row too', () => {
  const u = 'https://shop.example/shadow.html';
  const top = raw({ resources: [{ url: u, kind: 'html', via: ['perf:iframe'] }] });
  assert.equal(S.join(top).files[1].kind, 'frame');
  const r = S.join(top, [frame([], { kids: 0 }), frame([-1], { url: u })]);
  assert.deepEqual(r.files.filter((f) => f.url === u).map((f) => [f.kind, f.frame === 'f']), [['frame', false]]);
  assert.equal(r.unread.browser, 0);
  // Frames in it: the first two are the ones it counts, the last is in a shadow root again.
  const deep = S.join(top, [frame([], { kids: 1 }), frame([-1], { kids: 3 }), frame([-1, 0]), frame([-1, 1]), frame([-1, -1]), frame([0])]);
  assert.equal(deep.unread.browser, 1);
  assert.deepEqual([deep.frames.length, new Set(deep.frames.map((f) => f.key)).size, deep.frames[1].key], [6, 6, 'f0']);
});

test('frames: a type for what only the load records of a frame name', () => {
  const t = (u, by) => ({ url: 'https://shop.example' + u, by, size: 1, status: 200 });
  const r = S.join(raw(), [frame([], { kids: 1 }), frame([0], { timing: [t('/lib', 'script'), t('/pic', 'img'), t('/in.html', 'iframe'), t('/bg.png', 'css'), t('/f.woff2', 'css'), t('/api', 'xmlhttprequest'), t('/m.css', 'link'), t('/odd', 'other')] })]);
  assert.deepEqual(r.files.slice(2).map((f) => [f.name, f.kind]), [['lib', 'js'], ['pic', 'image'], ['in.html', 'frame'], ['bg.png', 'image'], ['f.woff2', 'font'], ['m.css', 'css'], ['odd', 'other']]);
  assert.equal(r.requests, 1);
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

// The original files of maps that were read, as panel/sources.js keeps them.
const orig = (n, list) => list.map((path, i) => { const segs = path.split('/'); return { id: 'map:' + n + ':' + i, kind: 'source', map: n, url: '', name: segs.pop(), dirs: segs, path, size: 5, status: null, text: 'x' }; });
const looked = (r, list, over = {}) => ({ ...r, maps: { of: r.of, busy: false, done: 2, all: 2, list, ...over } });

test('lookIn: scripts, stylesheets and service workers of all frames, each address once, and inline code', () => {
  const r = S.join(raw({ resources: [js('https://shop.example/a.js'), { url: 'https://shop.example/a.css', kind: 'css', via: ['link[stylesheet]'] }, { url: 'https://shop.example/a.png', kind: 'image', via: ['img'] }, js('https://shop.example/gone.js')], timing: [{ url: 'https://shop.example/gone.js', status: 404 }], workers: ['https://shop.example/sw.js'], inlineScripts: [{ type: 'classic', code: 'x' }, { type: 'application/json', code: '{}' }] }), [frame([0], { refs: [js('https://shop.example/a.js'), js('https://shop.example/f.js')], inlineStyles: [{ size: 9 }] })]);
  assert.deepEqual(S.lookIn(r).map((f) => f.name), ['a.js', 'a.css', 'sw.js', 'Inline script 1', 'f.js', 'Inline style 1']);
});

test('tree: the group for maps asks before it reads anything', () => {
  const r = S.join(raw({ resources: [js('https://shop.example/a.js'), js('https://shop.example/b.js')] }));
  const group = S.tree(r)[0].kids.at(-1);
  assert.deepEqual([group.type, group.open, group.count, group.kids.map((k) => [k.type, k.label])], ['maps', false, null, [['ask', 'Look in 2 scripts and stylesheets']]]);
  assert.equal(S.tree(S.join(raw({ resources: [js('https://shop.example/a.js')] })))[0].kids.at(-1).kids[0].label, 'Look in 1 script or stylesheet');
  const none = S.tree(S.join(raw()))[0].kids.at(-1);
  assert.deepEqual([none.type, none.kids], ['maps', undefined]);
});

test('tree: maps that were read, with folders, and those that were not', () => {
  const r = looked(S.join(raw({ resources: [js('https://shop.example/a.js')] })), [
    { id: 0, name: 'app.js', title: 'https://shop.example/app.js.map', state: 'read', files: orig(0, ['src/pages/home.ts', 'src/pages/cart.ts', 'node_modules/x/i.js', 'main.ts']) },
    { id: 1, name: 'lib.js', title: 'https://shop.example/lib.js.map', state: 'failed', why: 'HTTP 404', files: [] },
    { id: 2, name: 'big.js', title: 'https://shop.example/big.js.map', state: 'waiting', files: [] },
  ]);
  const rows = S.rows(S.tree(r), every);
  const from = rows.findIndex((x) => x.type === 'maps');
  assert.deepEqual(rows.slice(from).map((x) => '  '.repeat(x.level - 2) + x.type + ' ' + x.label + (x.kids ? ' ' + x.count : '')), [
    'maps Original sources (maps) 4',
    '  ask Look again',
    '  map app.js 4',
    '    folder node_modules/x/ 1',
    '      file i.js',
    '    folder src/pages/ 2',
    '      file cart.ts',
    '      file home.ts',
    '    file main.ts',
    '  map lib.js',
    '  map big.js',
  ]);
  assert.equal(rows.find((x) => x.label === 'home.ts').title, 'src/pages/home.ts');
  assert.match(rows.find((x) => x.label === 'lib.js').title, /HTTP 404.*lib\.js\.map/);
  assert.equal(new Set(rows.map((x) => x.key)).size, rows.length);
  // The page's own files are counted without them.
  assert.equal(rows[0].count, 2);
  // One map alone is open once the group is.
  assert.equal(rows.find((x) => x.label === 'app.js').open, true);
  assert.equal(S.tree(r)[0].kids.at(-1).kids[1].open, false);
  assert.equal(S.tree(looked(r, [r.maps.list[0]]))[0].kids.at(-1).kids[1].open, true);
});

test('tree: what the first row of the group says while it reads, and after the page was loaded again', () => {
  const r = { ...S.join(raw({ resources: [js('https://shop.example/a.js')] })), of: 'load 2' };
  const ask = (over) => S.tree(looked(r, [], over))[0].kids.at(-1).kids[0].label;
  assert.equal(ask({ busy: true, done: 1, all: 7 }), 'Reading 1 of 7. Click to stop.');
  assert.equal(ask({ of: 'load 1' }), 'Look again (the page was reloaded)');
  assert.equal(ask({}), 'Look again');
});

test('filter: original files are found by their name in the map, and leave only their own maps in the tree', () => {
  const r = looked(S.join(raw({ resources: [js('https://shop.example/a.js')] })), [
    { id: 0, name: 'app.js', state: 'read', files: orig(0, ['src/cart.ts', 'src/home.ts']) },
    { id: 1, name: 'lib.js', state: 'read', files: orig(1, ['lib/x.ts']) },
    { id: 2, name: 'gone.js', state: 'failed', why: 'x', files: [] },
  ]);
  const all = S.every(r);
  assert.equal(all.length, 5);
  assert.deepEqual(S.filter(all, 'SRC cart', '').map((f) => f.path), ['src/cart.ts']);
  assert.deepEqual(S.filter(all, '', 'source').length, 3);
  assert.equal(S.tree(r, S.filter(all, 'cart', ''))[0].count, 1);
  assert.deepEqual(S.rows(S.tree(r, S.filter(all, 'cart', '')), every).map((x) => x.label), ['This page', 'Original sources (maps)', 'app.js', 'src/', 'cart.ts']);
  assert.ok(!S.rows(S.tree(r, S.filter(all, 'a.js', '')), every).some((x) => x.type === 'maps'));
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
    const path = () => pick([null, 7, [], [0], [1], [0, 0], [2], [-1], [-1, 0], [0, -1]]);
    const all = S.join(raw({ page: pick(urls), resources: list(() => ({ url: pick(urls), kind: 'js' })) }), list(() => pick([null, { id: r.int(9), path: path(), kids: pick([0, 2, NaN]), url: pick(urls), refs: list(() => ({ url: pick(urls) })), timing: list(() => ({ url: pick(urls), by: pick(['img', 'iframe', null]) })), inlineScripts: list(() => ({ size: 1 })), denied: pick([true, false, false]) }])));
    for (const files of [all.files, S.filter(all.files, 'a', '')]) {
      const rows = S.rows(S.tree(all, files), every, () => 3);
      const whole = S.rows(S.tree(all, files), every);
      assert.equal(whole.filter((x) => x.file).length, files.length);
      assert.equal(new Set(whole.map((x) => x.key)).size, whole.length, JSON.stringify(whole.map((x) => x.key)));
      assert.ok(rows.every((x) => x.label !== undefined && x.pos >= 1 && x.pos <= x.set && x.level >= 1));
    }
  }
  assert.ok(made > 3000);
});
