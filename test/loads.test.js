// lib/loads.js: two loads of one page, file by file.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib/loads.js');

const url = (x) => (/^http/.test(x) ? x : 'https://a.example/' + x);
const file = (x, over) => ({ id: url(x), url: url(x), kind: /\.(png|jpg)/.test(x) ? 'image' : 'js', name: url(x).split('/').pop(), size: 10, status: 200, frame: 'f', ...over });
const inline = (i, over) => ({ id: 'inline:script:' + i, inline: true, url: '', kind: 'js', name: 'Inline script ' + (i + 1), size: 5, status: null, frame: 'f', ...over });
// A load whose files were read: { address: hash }, or an entry of its own.
const load = (files) =>
  L.list(files.map(([x, , over]) => (typeof x === 'number' ? inline(x, over) : file(x, over)))).map((e, i) => {
    const hash = files[i][1];
    return hash ? { ...e, hash, own: true } : e;
  });
const diff = (a, b) => L.diff(load(a), load(b));
const say = (r) => r.map((x) => x.what + ' ' + [x.a, x.b].map((e) => (e ? e.name : '-')).join(' ') + (x.why ? ' (' + x.why + ')' : ''));

test('added, removed, changed and unchanged, by address and content', () => {
  const r = diff([['same.js', 'h1'], ['edit.js', 'h2'], ['old.js', 'h3']], [['same.js', 'h1'], ['edit.js', 'h4'], ['new.js', 'h3']]);
  assert.deepEqual(say(r).sort(), ['added - new.js', 'changed edit.js edit.js', 'removed old.js -', 'same same.js same.js']);
  assert.equal(L.say(r), '1 changed, 1 added, 1 removed, 1 unchanged.');
});

test('a name with another hash is the same file under a new name', () => {
  for (const [a, b] of [
    ['app.1a2b.js', 'app.9f8e.js'], ['app.1a2b3c4d5e6f.min.js', 'app.0f9e8d7c6b5a.min.js'], ['index-BxK3dT_q.js', 'index-D-x_3fGh.js'], ['start.CaQXnCkC.js', 'start.B7dh2_Lz.js'], ['chunk-KLQWERTY.js', 'chunk-2ABCDEF7.js'],
    ['framework-945b357d4a851f4b.js', 'framework-aec844d2ccbe7592.js'], ['123.0a1b2c3d.js', '123.4d3c2b1a.js'], ['main_20270101.css', 'main_20270102.css'], ['logo.1a2b3c4d.png', 'logo.9f8e7d6c.png'], ['app.1a2b.js.map', 'app.9f8e.js.map'],
  ]) {
    assert.deepEqual(say(diff([[a, 'h1']], [[b, 'h2']])), ['changed ' + a + ' ' + b], a);
    assert.deepEqual(say(diff([['x/' + a, 'h1']], [['y/' + b, 'h2']])).length, 2, 'another folder: ' + a);
  }
});

test('and words, versions, sizes and numbers of pictures are no hash', () => {
  for (const [a, b] of [
    ['jquery-carousel.js', 'jquery-dropdown.js'], ['widget-MyCanvas.js', 'widget-MyButton.js'], ['poly-es2015.js', 'poly-es2017.js'], ['jquery-3.6.0.min.js', 'jquery-3.7.1.min.js'], ['hero-1920x1080.png', 'hero-1280x0720.png'],
    ['photo_123456789_n.jpg', 'photo_987654321_n.jpg'], ['icon-face1.png', 'icon-face2.png'], ['icon-Bar-Baz2.js', 'icon-Foo-Qux3.js'], ['app.js', 'app.css'], ['app.1a2b.js', 'lib.1a2b.js'],
    ['dot.png?ns=1798814149753', 'pix.png?ns=1798814161193'], ['app.1a2b.js', 'app.9f8e.css'],
  ])
    assert.deepEqual(say(diff([[a, 'h1']], [[b, 'h2']])).sort(), ['added - ' + b, 'removed ' + a + ' -'], a);
});

test('the same content under a new hash is unchanged', () => {
  const [x] = diff([['app.1a2b.js', 'h1']], [['app.9f8e.js', 'h1']]);
  assert.equal(x.what, 'same');
  assert.equal(x.b.name, 'app.9f8e.js');
});

test('a pair that is not clear is removed and added, and says why', () => {
  const two = diff([['part.1a2b.js', 'h1'], ['part.3c4d.js', 'h2']], [['part.5e6f.js', 'h3'], ['part.7a8b.js', 'h4']]);
  assert.deepEqual(two.map((x) => x.what).sort(), ['added', 'added', 'removed', 'removed']);
  assert.ok(two.every((x) => x.why === 'more than one file fits'));
  // One of them did not change, so the name alone does not say which the others are.
  const left = diff([['part.1a2b.js', 'h1'], ['part.3c4d.js', 'h2']], [['part.1a2b.js', 'h1'], ['part.7a8b.js', 'h4']]);
  assert.deepEqual(say(left).sort(), ['added - part.7a8b.js (more than one file fits)', 'removed part.3c4d.js - (more than one file fits)', 'same part.1a2b.js part.1a2b.js']);
  // One file on one side and two on the other, either way round.
  const one = ['part.1a2b.js', 'h1'];
  const both = [['part.5e6f.js', 'h3'], ['part.7a8b.js', 'h4']];
  assert.deepEqual(say(diff([one], both)).sort(), ['added - part.5e6f.js (more than one file fits)', 'added - part.7a8b.js (more than one file fits)', 'removed part.1a2b.js - (more than one file fits)']);
  assert.deepEqual(say(diff(both, [one])).sort(), ['added - part.1a2b.js (more than one file fits)', 'removed part.5e6f.js - (more than one file fits)', 'removed part.7a8b.js - (more than one file fits)']);
  const bare = diff([['x/0a1b2c3d4e5f.js', 'h1']], [['x/f5e4d3c2b1a0.js', 'h2']]);
  assert.ok(bare.length === 2 && bare.every((x) => x.why === 'its name is only a hash'), say(bare).join());
  // Without anything it could be there is nothing to say.
  assert.deepEqual(say(diff([['part.1a2b.js', 'h1']], [])), ['removed part.1a2b.js -']);
  assert.deepEqual(say(diff([], [['part.1a2b.js', 'h1'], ['part.3c4d.js', 'h1']])), ['added - part.1a2b.js', 'added - part.3c4d.js']);
});

test('the same address with another query', () => {
  for (const [a, b] of [['x.js?v=1', 'x.js?v=2'], ['x.js?ver=6.1.1', 'x.js?ver=6.2'], ['x.js?1a2b3c4d', 'x.js?9f8e7d6c'], ['x.js?id=1a2b3c4d', 'x.js?id=9f8e7d6c'], ['x.js?a=1&v=1', 'x.js?a=1&v=2'], ['app.1a2b.js?v=1', 'app.9f8e.js?v=2'], ['x.js?1700000001', 'x.js?1700000002']])
    assert.deepEqual(say(diff([[a, 'h1']], [[b, 'h2']])), ['changed ' + a + ' ' + b], a);
  for (const [a, b] of [['x.js?lang=en', 'x.js?lang=bn'], ['x.js?a=1&v=1', 'x.js?a=2&v=2'], ['x.js', 'x.js?v=1'], ['dot.png?sid=x3Kp9Qz7', 'dot.png?sid=B7dh2aLz'], ['load.php?m=jquery.ui,ext.a1|b2', 'load.php?m=ext.visual2,core3.x|y']]) {
    const r = diff([[a, 'h1']], [[b, 'h2']]);
    assert.ok(r.length === 2 && r.every((x) => x.why === 'the same address with another query'), a + ' ' + say(r).join());
  }
  assert.deepEqual(say(diff([['x.js?v=1', 'h1']], [['x.js?v=1', 'h1'], ['x.js?v=2', 'h1']])).filter((x) => /^(changed|removed)/.test(x)), []);
});

test('a file that failed is failed, whatever the other load has', () => {
  const gone = [null, { status: 404, kind: 'failed' }];
  const cut = (x, over) => load([[x, null]]).map((e) => ({ ...e, failed: 'timed out after 20 s', ...over }));
  assert.deepEqual(say(diff([['x.js', 'h1']], [['x.js', ...gone]])), ['failed x.js x.js']);
  assert.deepEqual(say(diff([['x.js', ...gone]], [['x.js', 'h1']])), ['failed x.js x.js']);
  assert.deepEqual(say(diff([['x.js', ...gone]], [])), ['failed x.js -']);
  assert.deepEqual(say(diff([], [['x.js', ...gone]])), ['failed - x.js']);
  assert.deepEqual(say(diff([['dot.png', null]], [['dot.png', ...gone]])), ['failed dot.png dot.png']);
  assert.deepEqual(say(diff([['app.1a2b.js', 'h1']], [['app.9f8e.js', ...gone]])), ['failed app.1a2b.js app.9f8e.js']);
  const r = L.diff(load([['x.js', 'h1']]), cut('x.js'));
  assert.deepEqual(say(r), ['failed x.js x.js']);
  assert.equal(L.said(r[0]), 'now: timed out after 20 s');
  assert.equal(L.said(L.diff(cut('x.js'), cut('x.js'))[0]), 'A: timed out after 20 s, now: timed out after 20 s');
  assert.equal(L.said(diff([['x.js', ...gone]], [['x.js', 'h1']])[0]), 'A: HTTP 404');
  assert.equal(L.say(r), '0 changed, 0 added, 0 removed, 0 unchanged, 1 failed.');
});

test('pictures, fonts and media by address, size and status only', () => {
  assert.deepEqual(say(diff([['dot.png', null]], [['dot.png', null]])), ['same dot.png dot.png']);
  assert.deepEqual(say(diff([['dot.png', null]], [['dot.png', null, { size: 11 }]])), ['changed dot.png dot.png']);
  assert.deepEqual(say(diff([['dot.png', null, { size: null }]], [['dot.png', null]])), ['skipped dot.png dot.png (its size is not known)']);
  assert.deepEqual(say(diff([['logo.1a2b.png', null]], [['logo.9f8e.png', null]])), ['changed logo.1a2b.png logo.9f8e.png']);
  const kinds = L.list(['image', 'font', 'media', 'wasm', 'js', 'css', 'html', 'page', 'json', 'map'].map((kind) => file(kind, { kind }))).filter((e) => !e.read).map((e) => e.kind);
  assert.deepEqual(kinds, ['image', 'font', 'media', 'wasm']);
  assert.equal(L.list([file('pic.svg', { kind: 'image' })])[0].read, true);
});

test('what was not kept or read is not compared, and not called changed', () => {
  const a = load([['x.js', null], ['y.js', 'h1']]);
  a[0].why = 'over 50 MB together';
  const b = load([['x.js', null], ['y.js', null]]);
  b[1].why = 'over 8.0 MB';
  assert.deepEqual(say(L.diff(a, b)), ['skipped x.js x.js (not kept in A: over 50 MB together)', 'skipped y.js y.js (over 8.0 MB)']);
  assert.deepEqual(say(L.diff(a, [])), ['removed x.js -', 'removed y.js -']);
  // With the cookies of the user once and without them the other time.
  const bare = load([['y.js', 'h2']]).map((e) => ({ ...e, own: false }));
  assert.deepEqual(say(L.diff(load([['y.js', 'h1']]), bare)), ['skipped y.js y.js (read with your cookies only one of the two times)']);
  assert.deepEqual(say(L.diff(load([['y.js', 'h2']]), bare)), ['same y.js y.js']);
});

test('inline code: by content first, then by its place', () => {
  assert.deepEqual(say(diff([[0, 'a'], [1, 'b']], [[0, 'a'], [1, 'c']])), ['same Inline script 1 Inline script 1', 'changed Inline script 2 Inline script 2']);
  // One more at the start moves all others.
  const moved = diff([[0, 'a'], [1, 'b'], [2, 'b']], [[0, 'x'], [1, 'a'], [2, 'b'], [3, 'b']]);
  assert.deepEqual(say(moved).sort(), ['added - Inline script 1', 'same Inline script 1 Inline script 2', 'same Inline script 2 Inline script 3', 'same Inline script 3 Inline script 4']);
  const mixed = diff([[0, 'a'], [1, 'b']], [[0, 'x']]);
  assert.ok(mixed.length === 3 && mixed.every((x) => x.why === 'inline code has no name, and its number changed'), say(mixed).join());
  // That of a frame stays with its frame.
  assert.deepEqual(say(diff([[0, 'a', { frame: 'f0', id: 'f0 inline:script:0' }]], [[0, 'a']])).sort(), ['added - Inline script 1', 'removed Inline script 1 -']);
  assert.deepEqual(say(diff([[0, 'a']], [[0, 'a', { id: 'inline:style:0', kind: 'css', name: 'Inline style 1' }]])).sort(), ['added - Inline style 1', 'removed Inline script 1 -']);
});

test('a file that two frames name counts once, and original files not at all', () => {
  const two = [file('x.js'), file('x.js', { id: 'f0 x', frame: 'f0' }), file('d.png'), file('d.png', { id: 'f0 d', frame: 'f0' }), { ...file('a.ts'), kind: 'source', text: 'x' }];
  assert.deepEqual(L.list(two).map((e) => e.name), ['x.js', 'd.png']);
  // What A keeps holds no text besides its bytes.
  assert.equal(JSON.stringify(L.kept(L.list([inline(0, { text: 'secret' })])[0])).includes('secret'), false);
});

test('every file is counted once, also in big lists', () => {
  const a = [];
  const b = [];
  for (let i = 0; i < 5000; i++) {
    a.push(['d' + (i % 50) + '/f' + i + '.' + (0x10a0 + i).toString(16) + 'a1.js', 'h' + i]);
    if (i % 3) b.push(i % 2 ? a.at(-1) : ['d' + (i % 50) + '/f' + i + '.' + (0x10a0 + i).toString(16) + 'b2.js', 'k' + i]);
  }
  const t = performance.now();
  const r = diff(a, b);
  assert.ok(performance.now() - t < 1500);
  assert.equal(r.filter((x) => x.a).length, 5000);
  assert.equal(r.filter((x) => x.b).length, b.length);
});

test('the list: a group for each, the long ones closed', () => {
  const r = diff([['same.js', 'h1'], ['edit.js', 'h2'], ['app.1a2b.js', 'h2'], ['old.js', 'h3'], ['p.1a2b.js', 'h'], ['p.3c4d.js', 'h']], [['same.js', 'h1'], ['edit.js', 'h4', { size: 12 }], ['app.9f8e.js', 'h3'], ['p.5e6f.js', 'h9']]);
  const t = L.tree(r, (n) => n + ' B');
  assert.deepEqual(t.map((n) => [n.label, n.count, n.open]), [['Changed', 2, true], ['Added', 1, true], ['Removed', 3, true], ['Unchanged', 1, false]]);
  assert.deepEqual(t[0].kids.map((k) => k.label + ': ' + k.said), ['edit.js: 10 B → 12 B', 'app.1a2b.js → app.9f8e.js: 10 B, other content']);
  assert.deepEqual(t[1].kids.map((k) => k.label + ': ' + k.said), ['p.5e6f.js: 10 B, not paired: more than one file fits']);
  assert.equal(t[2].kids[0].said, '10 B');
  assert.equal(new Set(t.flatMap((n) => [n.key, ...n.kids.map((k) => k.key)])).size, 4 + 7);
  const none = L.tree(diff([['same.js', 'h1']], [['same.js', 'h1']]), String);
  assert.deepEqual(none.map((n) => [n.label, n.count, !!n.kids]), [['Changed', 0, false], ['Added', 0, false], ['Removed', 0, false], ['Unchanged', 1, true]]);
  const many = L.tree(diff([], Array.from({ length: 300 }, (_, i) => ['x' + i + '.js', 'h'])), String);
  assert.equal(many.find((n) => n.label === 'Added').open, false);
  // A name does not change a picture: its hash does, and its size is all there is to say.
  assert.equal(L.tree(diff([['logo.1a2b.png', null]], [['logo.9f8e.png', null]]), (n) => n + ' B')[0].kids[0].said, '10 B, new name');
  // Rounded, the two sizes would read the same.
  assert.equal(L.tree(diff([['big.js', 'h1', { size: 120201 }]], [['big.js', 'h2', { size: 120204 }]]), (n) => Math.round(n / 1024) + ' KB')[0].kids[0].said, '120,201 B → 120,204 B');
});

const a = (over) => ({ tab: 1, page: 'https://a.example/x?q=1', of: 'one', at: '14:03:22', state: 'done', done: 3, size: 2048, list: load([['x.js', 'h1'], ['y.js', 'h2'], ['d.png', null]]), cut: false, ...over });
const here = { tab: 1, page: 'https://a.example/x?q=1', of: 'two' };
const size = (n) => n / 1024 + ' KB';

test('what is said about A: there, of another tab or address, not complete', () => {
  assert.deepEqual(L.about(a(), here, size), ['A is this page as it was at 14:03:22: 3 files, 2 KB kept.']);
  assert.deepEqual(L.about(a(), { ...here, of: 'one' }, size), ['A is this page as it was at 14:03:22: 3 files, 2 KB kept. Now load the page again, then click Compare with A.']);
  assert.deepEqual(L.about(a({ state: 'busy', done: 1, all: 2 }), here, size), ['Reading 1 of 2 files for A.']);
  assert.deepEqual(L.about(a(), { ...here, tab: 2 }, size), ['A belongs to another tab, a.example/x?q=1, so it is not compared with this page. Keeping this load takes its place.']);
  assert.deepEqual(L.about(a(), { ...here, page: 'https://a.example/y' }, size), ['A belongs to another address in this tab, a.example/x?q=1, so it is not compared with this page. Keeping this load takes its place.']);
  // A long address is cut: 80 characters are shown.
  const long = (n) => L.about(a({ page: 'https://a.example/' + 'x'.repeat(n - 10) }), here, size)[0].split(', ')[1];
  assert.equal(long(80), 'a.example/' + 'x'.repeat(70));
  assert.equal(long(81), 'a.example/' + 'x'.repeat(69) + '…');
  const less = a();
  less.list[0] = { ...less.list[0], hash: undefined, why: 'over 50 MB together' };
  less.list[1] = { ...less.list[1], hash: undefined, failed: 'HTTP 404' };
  assert.deepEqual(L.about(less, here, size).slice(1), ['1 file was not kept in A, so it cannot be compared: x.js (over 50 MB together).', '1 file failed in A: y.js (HTTP 404).']);
  less.list = Array.from({ length: 5 }, (_, i) => ({ ...less.list[0], name: i + '.js' }));
  assert.equal(L.about(less, here, size)[1], '5 files were not kept in A, so they cannot be compared: 0.js (over 50 MB together), 1.js (over 50 MB together), 2.js (over 50 MB together) and 2 more.');
  assert.equal(L.belongs(a(), here), true);
  assert.equal(L.belongs(a(), { ...here, tab: 2 }), false);
  assert.equal(L.belongs(a({ state: 'busy' }), here), false);
  assert.equal(L.belongs(null, here), false);
});

test('while a new A is read, the older one is named with its time', () => {
  const busy = a({ state: 'busy', at: '14:09:00', done: 1, all: 2 });
  assert.deepEqual(L.about(busy, here, size, a()), ['Reading 1 of 2 files for a new A.', 'Until it is complete, A stays this page as it was at 14:03:22: 3 files, 2 KB kept.']);
  assert.deepEqual(L.about(busy, { ...here, tab: 2 }, size, a()), ['Reading 1 of 2 files for a new A.', 'Until it is complete, A stays that of another tab, a.example/x?q=1, of 14:03:22.']);
  assert.deepEqual(L.about(busy, { ...here, page: 'https://a.example/y' }, size, a()), ['Reading 1 of 2 files for a new A.', 'Until it is complete, A stays that of another address in this tab, a.example/x?q=1, of 14:03:22.']);
  assert.deepEqual(L.about(busy, here, size, null), ['Reading 1 of 2 files for A.']);
});

test('what is said when the reading of A ends before it is complete', () => {
  const ends = (why, old) => L.ended(why, old, size(51200));
  assert.equal(ends('stop', null), 'Stopped. Nothing was kept as A.');
  assert.equal(ends('load', null), 'The page was loaded again before A was complete, so nothing was kept. Click Keep this load as A once more.');
  assert.equal(ends('away', null), 'Another page came to the front before A was complete, so nothing was kept.');
  assert.equal(ends('tab', null), 'Chrome replaced the tab before A was complete, so nothing was kept.');
  assert.equal(ends('stop', a()), 'Stopped. The A of 14:03:22 stays.');
  assert.equal(ends('load', a()), 'The page was loaded again before the new A was complete, so the A of 14:03:22 stays. Click Keep this load as A once more.');
  assert.equal(ends('away', a()), 'Another page came to the front before the new A was complete, so the A of 14:03:22 stays.');
  assert.equal(ends('tab', a()), 'Chrome replaced the tab before the new A was complete, so the A of 14:03:22 stays.');
  assert.equal(ends('full', a()), 'The A of 14:03:22 and the new one are over 50 KB together, so the older one stays. Click Keep this load as A once more to let it go first.');
});

test('what is said about a comparison', () => {
  const notes = (x, y, over, now = {}) => L.notes({ list: L.diff(x.list, y) }, a({ ...x, ...over }), { of: 'two', cut: false, ...now });
  const LIMIT = 'The files were fetched again, so A and B are what the server gave at those two moments, not what the page got.';
  const text = { list: load([['x.js', 'h1']]) };
  assert.deepEqual(notes(text, text.list), [LIMIT]);
  assert.deepEqual(notes({ list: load([['d.png', null]]) }, []), [LIMIT, 'Pictures, fonts, sound, video and WebAssembly were not downloaded, only their address, size and status count.', 'A page can load more files after its list was read. Read again, under All files, reads the list anew.']);
  assert.ok(notes(text, text.list, {}, { of: 'one' }).includes('The page was not loaded again since A was kept, so the list of files is the same.'));
  for (const [x, y] of [[true, false], [false, true]]) assert.ok(notes(text, text.list, { cut: x }, { cut: y }).some((t) => t.startsWith('The list of files is not complete in one of the two loads')));
  const lost = load([['x.js', null]]).map((e) => ({ ...e, why: 'over 50 MB together' }));
  assert.ok(notes({ list: lost }, text.list).includes('1 file was not kept in A, so it cannot be compared: x.js (over 50 MB together).'));
});

const text = (over) => ({ ...load([['x.js', 'h1']])[0], own: true, bytes: new Uint8Array(3), len: 2048, hash: 'aa', ...over });
const pair = (x, y, what = 'changed') => ({ what, a: text(x), b: text({ hash: 'bb', bytes: undefined, ...y }), was: '14:03:22', now: '14:05:10' });

test('whether a file can be compared line by line, and why not', () => {
  const no = (why) => 'This file cannot be compared line by line: ' + why + '.';
  assert.equal(L.cannot(pair()), '');
  assert.equal(L.cannot(pair({ bytes: undefined, hash: undefined, failed: 'HTTP 404' }, {}, 'failed')), no('A could not load it (HTTP 404)'));
  assert.equal(L.cannot(pair({}, { hash: undefined, failed: 'timed out after 20 s' }, 'failed')), no('it did not load for the comparison (timed out after 20 s)'));
  assert.equal(L.cannot(pair({ bytes: undefined, hash: undefined, why: 'over 50.0 MB together' }, { hash: undefined }, 'skipped')), no('A does not hold it (over 50.0 MB together)'));
  assert.equal(L.cannot(pair({}, { hash: undefined, why: 'over 8.0 MB' }, 'skipped')), no('it was not read for the comparison (over 8.0 MB)'));
  assert.equal(L.cannot(pair({ bytes: undefined, hash: undefined }, { hash: undefined })), no('it is not text'));
  assert.equal(L.cannot(pair({ bytes: undefined, hash: undefined })), no('it is not text'));
  assert.equal(L.cannot(pair({}, { hash: undefined })), no('it is not text'));
  // Nothing to say where there is nothing to compare.
  for (const x of [{ what: 'added', a: null, b: text() }, { what: 'removed', a: text(), b: null }, pair({}, {}, 'same')]) assert.equal(L.cannot(x), null);
});

const lines = { text: '@@ -1 +1 @@\n-a\n+b', added: 1, removed: 1200, places: 2 };
const fresh = { hash: 'bb', len: 4096, own: true };
test('what is said about the changed lines', () => {
  const t = (r, now, p = pair()) => L.changes({ ...lines, ...r }, p, { ...fresh, ...now }, size);
  assert.deepEqual(t(), { said: 'Changes from A, kept at 14:03:22, to this load: 1 line added, 1,200 lines removed, in 2 places.', notes: ['Lines that start with - are only in A, lines that start with + only in this load.'] });
  assert.equal(t({ added: 2, removed: 1, places: 1 }).said, 'Changes from A, kept at 14:03:22, to this load: 2 lines added, 1 line removed, in 1 place.');
  assert.deepEqual(t({ printed: true }).notes.slice(1), ['Both were pretty-printed first, so the line numbers are not those of the files.']);
  assert.deepEqual(t({ unprinted: true }).notes.slice(1), ['They cannot be pretty-printed without changing their code, so they are compared as they came.']);
  assert.deepEqual(t({ rough: true }).notes.slice(1), ['Some parts have too many differences to match each line, so all lines of those parts are listed.']);
  assert.deepEqual(t({}, { hash: 'cc' }).notes.slice(1), ['The server sent another file just now than for the comparison at 14:05:10. This is A next to the file of now.']);
  assert.deepEqual(t({}, { own: false }).notes.slice(1), ['Only one of the two was read with your cookies, so they can differ for that reason.']);
});

test('and when there are no lines to show', () => {
  const t = (r, now, p = pair()) => L.changes(r, p, { ...fresh, ...now }, size);
  const facts = ['A, kept at 14:03:22: 2 KB, SHA-256 aa', 'Now: 4 KB, SHA-256 bb'];
  assert.deepEqual(t({ same: true }), { said: 'Every line is the same. Only the line ends or the encoding are different.', notes: facts });
  assert.deepEqual(t({ same: true, printed: true }), { said: 'After pretty-printing the two are the same: only white space outside of strings is different.', notes: facts });
  assert.deepEqual(t({ big: [312000, 1] }), { said: 'This file is too big to compare line by line: it has 312,000 lines in A and 1 line now, and the limit is 200,000.', notes: facts });
  assert.deepEqual(t({ slow: true }), { said: 'Comparing this file line by line took too long, so it was stopped.', notes: facts });
  assert.deepEqual(t({ failed: true }), { said: 'This file could not be compared line by line.', notes: facts });
  assert.deepEqual(t({ binary: true }), { said: 'This file cannot be compared line by line: it is not text.', notes: facts });
  const back = t({ same: true }, { hash: 'aa', len: 2048 });
  assert.equal(back.said, 'The server sent the file of A again just now, so there is no difference any more.');
  assert.deepEqual(back.notes, ['A, kept at 14:03:22: 2 KB, SHA-256 aa', 'Now: 2 KB, SHA-256 aa', 'For the comparison at 14:05:10 it sent another one.']);
  assert.deepEqual(t({ same: true }, { hash: 'cc' }).notes.slice(2), ['The server sent another file just now than for the comparison at 14:05:10. This is A next to the file of now.']);
});

test('the changed lines as a file, with the values that look like secrets masked or named', () => {
  const p = { ...pair(), a: { ...text(), name: 'app.1a2b.js', url: url('app.1a2b.js') }, b: { ...text(), name: 'app.9f8e.js', url: url('app.9f8e.js') } };
  const r = { ...lines, printed: true, safe: [[13, 14, 'token']], read: '14:06:30' };
  const head = 'Changes of https://a.example/app.9f8e.js\nA was kept at 14:03:22, the other one read at 14:06:30.\nBoth were pretty-printed first, so the line numbers are not those of the files.\n';
  const files = '--- app.1a2b.js\n+++ app.9f8e.js\n';
  assert.equal(L.patch(r, p, 'keep', []), head + files + r.text + '\n');
  assert.equal(L.patch(r, p, 'mask', []), head + files + '@@ -1 +1 @@\n-[REDACTED:token]\n+b\n');
  assert.equal(L.patch(r, p, 'keep', ['Token, line 2']), head + 'Secrets check: 1 value that looks like a secret is still in this file. Treat it as sensitive.\n  Token, line 2\n' + files + r.text + '\n');
  assert.ok(L.patch(r, p, 'mask', ['x', 'y']).includes('Secrets check: 2 values that look like secrets were replaced with [REDACTED:type].\n  x\n  y\n'));
  assert.ok(L.patch({ ...lines, safe: [] }, { ...p, b: { ...p.b, url: '', name: 'Inline script 2' } }, 'keep', []).startsWith('Changes of Inline script 2\n'));
});
