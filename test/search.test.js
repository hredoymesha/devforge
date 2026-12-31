// lib/search.js and lib/searchtext.mjs: what is looked for, where it is, and how the results are listed.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/search.js');
const load = import('../lib/searchtext.mjs');

const find = async (text, what, how = {}, room = 5000) => {
  const { scan } = await load;
  const q = S.compile(what, how);
  assert.ok(!q.error, q.error);
  return scan(text, q, room);
};
const hits = async (...a) => (await find(...a)).hits.map((x) => x.line + ':' + x.hit);

test('plain text is taken as it is, whatever signs it has', async () => {
  for (const what of ['a.b', '$x', '(', '[a', '\\d', 'a|b', '^', '*/', '{2}', '?.']) assert.deepEqual(await hits('zz\n' + what + ' end', what), ['2:' + what], what);
  assert.deepEqual(await hits('axb', 'a.b'), []);
});

test('case counts only when asked', async () => {
  assert.deepEqual(await hits('Token\ntoken TOKEN', 'token'), ['1:Token', '2:token', '2:TOKEN']);
  assert.deepEqual(await hits('Token\ntoken TOKEN', 'token', { match: true }), ['2:token']);
  assert.deepEqual(await hits('ab AB', '[a]b', { regex: true, match: true }), ['1:ab']);
});

test('whole words, also next to signs and in other scripts', async () => {
  const word = { word: true };
  assert.deepEqual(await hits('btn btns mybtn btn2 _btn', 'btn', word), ['1:btn']);
  assert.deepEqual(await hits('.btn-primary $btn btn;', 'btn', word), ['1:btn', '1:btn', '1:btn']);
  // A sign at the end of what is looked for is its own border.
  assert.deepEqual(await hits('a.btn b.btns', '.btn', word), ['1:.btn']);
  assert.deepEqual(await hits('x$(a)', '$(', word), ['1:$(']);
  assert.deepEqual(await hits('কথা কথাটা। কথা।', 'কথা', word), ['1:কথা', '1:কথা']);
  assert.deepEqual(await hits('foobar foo', 'foo|foobar', { word: true, regex: true }), ['1:foobar', '1:foo']);
  assert.deepEqual(await hits('ab a', 'a|ab', { word: true, regex: true }), ['1:ab', '1:a']);
});

test('a pattern that is not valid says why, before anything is searched', () => {
  const why = (p, how) => S.compile(p, { regex: true, ...how }).error;
  assert.equal(why('('), 'Unterminated group');
  assert.equal(why('[a'), 'Unterminated character class');
  assert.equal(why('a**'), 'Nothing to repeat');
  assert.equal(why('a: (/'), 'Unterminated group');
  assert.ok(why('\\'));
  // Valid only once it is put between other brackets.
  assert.ok(why('a)(b'));
  assert.ok(why('a)(b', { word: true }));
  assert.equal(S.compile('(', {}).error, undefined);
});

test('in a pattern ^ and $ are the ends of a line', async () => {
  assert.deepEqual(await hits('one\ntwo\r\nthree', '^t\\w+$', { regex: true }), ['2:two', '3:three']);
});

test('a match without a length moves on and is not a result', async () => {
  for (const p of ['^', '$', '\\b', 'x*', '(?=a)', '']) {
    const r = await find('ab\nab\n', p || '(?:)', { regex: true });
    assert.deepEqual([r.count, r.hits.length, r.empty], [0, 0, true], p);
  }
  const r = await find('baaab', 'a*', { regex: true });
  assert.deepEqual([r.count, r.hits.map((x) => x.at + ':' + x.hit).join(), r.empty], [1, '1:aaa', true]);
  assert.deepEqual(await hits('👍a', 'a*', { regex: true }), ['1:a']);
  assert.equal((await find('abc', 'b')).empty, false);
});

test('lines are counted at every kind of line break, as the open file counts them', async () => {
  const C = require('../lib/codeview.js');
  const text = 'x\r\nx\rx\n\nx\n\r\nx';
  const r = await find(text, 'x');
  assert.deepEqual(r.hits.map((x) => x.line), [1, 2, 3, 5, 7]);
  const l = C.layout(text, 0);
  for (const x of r.hits) assert.equal(l.lines[C.rowAt(l, x.at)], x.line);
});

test('a long match can go over a line break; its line is the one it starts on', async () => {
  const r = await find('a {\n  b\n}\nc', '\\{[^}]*\\}', { regex: true });
  assert.deepEqual(r.hits.map((x) => [x.line, x.at, x.end, x.hit]), [[1, 2, 9, '{']]);
});

test('of a long line only a short piece round the match comes back', async () => {
  const text = 'a'.repeat(1e6) + 'NEEDLE' + 'b'.repeat(1e6);
  const [x] = (await find(text, 'needle')).hits;
  assert.equal(x.at, 1e6);
  assert.equal(x.hit, 'NEEDLE');
  assert.ok(x.before.length <= 15 && x.before.startsWith('…') && x.after.endsWith('…'), x.before);
  assert.ok((x.before + x.hit + x.after).length <= 170);
  const [all] = (await find('c'.repeat(5000), 'c+', { regex: true })).hits;
  assert.ok(all.hit.length <= 101 && all.hit.endsWith('…') && all.end === 5000 && all.after === '');
  // White space in front of a line is left out, and no character is cut in two.
  assert.equal((await find('\t\t    let x', 'x')).hits[0].before, 'let ');
  for (const pad of ['👍'.repeat(40), 'x' + '👍'.repeat(40)]) {
    const [y] = (await find(pad + 'z' + '👍'.repeat(99), 'z')).hits;
    assert.ok((y.before + y.after).isWellFormed ? (y.before + y.after).isWellFormed() : true, y.before);
    assert.ok(!/^…?[\udc00-\udfff]/.test(y.before) && !/[\ud800-\udbff]…$/.test(y.after));
  }
});

test('a mark that turns the direction of the text is made visible', async () => {
  const [x] = (await find('a \u202e b \u2066c', 'b')).hits;
  assert.equal(x.before + x.hit + x.after, 'a \ufffd b \ufffdc');
});

test('only so many results are kept, all are counted', async () => {
  const r = await find('x '.repeat(9000), 'x', {}, 50);
  assert.deepEqual([r.hits.length, r.count], [50, 9000]);
  assert.deepEqual([(await find('x x', 'x', {}, 0)).hits.length, (await find('x x', 'x', {}, 0)).count], [0, 2]);
});

const file = (id, n, count = n) => ({ id, name: id + '.js', title: 'https://a.example/' + id + '.js', count, open: true, hits: Array.from({ length: n }, (_, i) => ({ at: i, end: i + 1, line: i + 1, before: '', hit: 'x', after: '' })) });

test('the results are rows of the tree: files, and the places in them', () => {
  const nodes = S.tree([file('a', 2), file('b', 1, 3)]);
  assert.deepEqual(nodes.map((n) => [n.key, n.type, n.label, n.title, n.kids.length]), [['find a', 'found', 'a.js', 'https://a.example/a.js', 2], ['find b', 'found', 'b.js', 'https://a.example/b.js', 1]]);
  assert.equal(nodes[0].kids[1].type, 'hit');
  assert.equal(nodes[0].kids[1].hit.line, 2);
  assert.equal(new Set(nodes.flatMap((n) => [n.key, ...n.kids.map((k) => k.key)])).size, 5);
});

test('a result that starts at the end of a line', async () => {
  const [x] = await find('ab\ncd', 'b\nc|\n', { regex: true }).then((r) => r.hits);
  assert.deepEqual([x.line, x.before, x.hit, x.after, x.end], [1, 'a', 'b', '', 4]);
  const [y] = await find('ab\ncd', '\\n', { regex: true }).then((r) => r.hits);
  assert.deepEqual([y.line, y.before, y.hit, y.after], [1, 'ab', '↵', '']);
});

test('a result is known again in the text it came from, and not in another', async () => {
  const text = 'one \u202ex\ntwo ' + 'c'.repeat(300) + '\n';
  for (const [what, how] of [['one \u202ex'], ['c+', { regex: true }], ['\\n', { regex: true }]]) {
    const [x] = (await find(text, what, how)).hits;
    assert.ok(S.still(text, x), what);
    if (x.hit !== '↵') assert.ok(!S.still('z' + text, x), what);
  }
});

test('only files with text are searched, each address once', () => {
  const f = (id, kind, url = 'https://a.example/' + id, inline = false) => ({ id, kind, url, inline });
  const list = [f('a.js', 'script'), f('b.woff2', 'font'), f('c.mp4', 'media'), f('d.wasm', 'wasm'), f('e.js', 'failed'), f('f.ts', 'source'), f('g.png', 'image'), f('h.svg?v=1', 'image'), f('i', 'other'), f('again', 'script', 'https://a.example/a.js'), f('inline 1', 'script', '', true), f('inline 2', 'script', '', true)];
  assert.deepEqual(S.files(list).map((x) => x.id), ['a.js', 'h.svg?v=1', 'i', 'inline 1', 'inline 2']);
});

test('what the search says about itself', () => {
  const job = (over) => ({ state: 'done', done: 3, all: 3, of: 3, list: [file('a', 2)], count: 2, kept: 2, empty: false, slow: [], missed: [], late: 0, ...over });
  const say = (over) => S.say(job(over));
  assert.equal(say({}), '2 results in 1 of 3 files.');
  assert.equal(say({ count: 1, kept: 1 }), '1 result in 1 of 3 files.');
  assert.equal(say({ list: [], count: 0 }), 'Nothing found in 3 files.');
  assert.equal(say({ list: [], count: 0, all: 1, done: 1 }), 'Nothing found in 1 file.');
  assert.equal(say({ list: [], count: 0, empty: true }), 'This pattern matches only empty places, so there is nothing to show.');
  assert.equal(say({ count: 7200, kept: 5000 }), '7,200 results in 1 of 3 files. The first 5,000 are listed, 2,200 more are not.');
  assert.equal(say({ state: 'busy', done: 1 }), 'Searching 1 of 3. 2 results so far.');
  assert.equal(say({ state: 'stopped', done: 1 }), 'Stopped after 1 of 3 files. 2 results so far.');
  assert.equal(say({ state: 'slow', done: 2, slow: ['a.js', 'b.js'] }), 'This pattern is too slow: it took over 5 seconds in a.js and in b.js, so the search stopped after 2 of 3 files. 2 results so far.');
  assert.equal(say({ state: 'slow', done: 2, slow: ['0.js', 'a.js', 'b.js'] }), say({ state: 'slow', done: 2, slow: ['a.js', 'b.js'] }));
  assert.equal(say({ state: 'full', done: 2 }), 'One search reads 50 MB at most, so it paused after 2 of 3 files. 2 results so far.');
  assert.equal(say({ state: 'bad', why: 'Regular expression too large' }), 'The browser cannot run this pattern: Regular expression too large.');
});

test('what was not searched is named', () => {
  const notes = (over) => S.notes({ slow: [], missed: [], state: 'done', reloaded: false, ...over });
  assert.deepEqual(notes({}), []);
  assert.deepEqual(notes({ missed: [{ name: 'a.js', why: 'HTTP 404' }] }), ['1 file was not searched: a.js (HTTP 404).']);
  assert.deepEqual(notes({ missed: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, why: 'over 8 MB' })) }), ['5 files were not searched: a (over 8 MB), b (over 8 MB), c (over 8 MB) and 2 more.']);
  assert.deepEqual(notes({ slow: ['a.js'] }), ['Given up after 5 seconds: a.js. The rest was searched.']);
  assert.deepEqual(notes({ slow: ['a.js', 'b.js', 'c.js', 'd.js'] }), ['Given up after 5 seconds: a.js, b.js, c.js and 1 more. The rest was searched.']);
  assert.deepEqual(notes({ slow: ['a.js', 'b.js'], state: 'slow' }), []);
  assert.deepEqual(notes({ reloaded: true }), ['The page was loaded again after this search.']);
});

test('original files are searched when their text came with the map, also two of the same name', () => {
  const o = (id, text, dirs = ['shop', 'src']) => ({ id, kind: 'source', url: '', text, dirs, name: 'index.ts', path: 'webpack://shop/./src/index.ts', by: 'app.js' });
  assert.deepEqual(S.files([o('map:0:0', 'a'), o('map:0:1', ''), o('map:0:2', undefined), o('map:1:0', 'a')]).map((x) => x.id), ['map:0:0', 'map:0:1', 'map:1:0']);
  assert.equal(S.nameOf(o('a', '')), 'shop/src/index.ts');
  assert.equal(S.nameOf(o('a', '', [])), 'index.ts');
  assert.equal(S.titleOf(o('a', '')), 'webpack://shop/./src/index.ts (source map of app.js)');
  assert.equal(S.nameOf({ kind: 'script', name: 'a.js', url: 'https://a.example/a.js' }), 'a.js');
  assert.equal(S.titleOf({ kind: 'script', name: 'a.js', url: 'https://a.example/a.js' }), 'https://a.example/a.js');
  assert.equal(S.titleOf({ kind: 'script', name: 'Inline script 1', url: '' }), 'Inline script 1');
  const notes = (bare) => S.notes({ slow: [], missed: [], state: 'done', bare });
  assert.deepEqual(notes(0), []);
  assert.deepEqual(notes(1), ['1 original file was not searched: the source map does not hold its text.']);
  assert.deepEqual(notes(3), ['3 original files were not searched: the source map does not hold their text.']);
});

test('the fields ask the same as the results answer, or not', () => {
  const look = { text: 'a', regex: false, word: false, match: false };
  assert.ok(S.same(look, { ...look }));
  for (const other of [{ text: 'A' }, { text: 'a ' }, { regex: true }, { word: true }, { match: true }]) assert.ok(!S.same(look, { ...look, ...other }), JSON.stringify(other));
});

test('all places of a text in one file', () => {
  assert.deepEqual(S.places('Aa.a\nA', 'a'), { list: [0, 1, 3, 5], more: false });
  assert.deepEqual(S.places('a.b axb', 'a.b'), { list: [0], more: false });
  assert.deepEqual(S.places('abc', ''), { list: [], more: false });
  assert.deepEqual(S.places('aaaa', 'aa'), { list: [0, 2], more: false });
  assert.deepEqual(S.places('aaaa', 'a', 3), { list: [0, 1, 2], more: true });
  assert.deepEqual(S.places('aaa', 'a', 3), { list: [0, 1, 2], more: false });
});

// Values that look real, put together here so that no scanner takes this file for a leak.
const G = require('../lib/exportguard.js');
const stripe = 'sk_' + 'live_' + '4eC39HqLyjWDarjtT1zdp7dc';
const pass = 'Zx9!kQ2' + '#vLm7$Rt';
const pem = '-----BEGIN RSA ' + 'PRIVATE KEY-----\n' + 'MIIEowIBAAKCAQEAfakefakefakefake\nabcdefghijklmnopqrst\n' + '-----END RSA ' + 'PRIVATE KEY-----';
const sealed = async (text, what, how) => {
  const { scan, seal } = await load;
  const got = scan(text, S.compile(what, how), 5000);
  seal(text, got, G.spansOf(text));
  return got.hits;
};
const line = (x) => x.before + x.hit + x.after;
// No four signs in a row of a value may be left.
const leaks = (shown, value) => Array.from({ length: value.length - 3 }, (_, i) => value.slice(i, i + 4)).filter((s) => shown.includes(s));

test('a result that shows a secret, or a part of one, has a masked form', async () => {
  const cases = [
    ['before', 'let needle = "' + stripe + '";', 'needle', stripe, 'stripe-secret'],
    ['cut off at the end', 'let needle' + ' '.repeat(30) + '= "' + stripe + '";', 'needle', stripe, 'stripe-secret'],
    ['cut off in front', 'let a = "' + stripe + '", needle = 1;', 'needle', stripe, 'stripe-secret'],
    ['the name in front is not in the piece', 'password' + ' '.repeat(4) + '= "' + pass + '"; needle();', 'needle', pass, 'generic-secret'],
    ['the result is inside', 'let password = "' + pass + '";', 'kQ2', pass, 'generic-secret'],
    ['the result is all of it', 'let password = "' + pass + '";', pass, pass, 'generic-secret'],
    ['the result begins in it and goes on', 'let password = "' + pass + '"; let b = 1;', 'vLm.*b', pass, 'generic-secret', { regex: true }],
  ];
  for (const [what, text, find, value, type, how] of cases) {
    const [x] = await sealed(text, find, how);
    assert.ok(leaks(line(x), value).length, what + ': the test shows nothing');
    assert.ok(x.safe, what);
    assert.deepEqual(leaks(line(x.safe), value), [], what + ' ' + line(x.safe));
    assert.equal(line(x.safe).split('[REDACTED:' + type + ']').length, 2, what + ' ' + line(x.safe));
    assert.equal(x.safe.kinds[0].type, type);
  }
  const body = (await sealed('a\n' + pem + '\nb', 'abcdefgh'))[0];
  assert.equal(line(body), 'abcdefghijklmnopqrst');
  assert.equal(line(body.safe), '[REDACTED:private-key-block]');
});

test('the rest of a masked result stays as it is, and others have no masked form', async () => {
  const [a, b, c] = await sealed('let needle = "' + stripe + '", b;\nlet needle = 2;\n' + 'x'.repeat(50) + 'needle' + 'y'.repeat(60) + '"' + stripe + '"', 'needle');
  assert.equal(line(a.safe), 'let needle = "[REDACTED:stripe-secret]", b…');
  assert.deepEqual([a.safe.before, a.safe.hit], ['let ', 'needle']);
  assert.deepEqual([b.safe, c.safe], [undefined, undefined]);
  const two = (await sealed('k = "' + stripe + '", needle, "' + stripe + '";', 'needle'))[0];
  assert.equal(line(two.safe), '…[REDACTED:stripe-secret]", needle, "[REDACTED:stripe-secret]";');
  assert.equal(new Set(two.safe.kinds.map((k) => k.start)).size, 2);
});

test('what was looked for counts as given away only when it shows much of the value', async () => {
  const text = 'let password = "' + pass + '";';
  const named = async (what, how) => (await sealed(text, what, how))[0].safe.named;
  assert.equal(await named('password'), false);
  assert.equal(await named('Zx9'), false);
  assert.equal(await named(pass.slice(0, 8)), true);
  assert.equal(await named(pass), true);
});

const job = async (text, what, how = {}) => {
  const list = await sealed(text, what, how);
  return { look: { text: what, ...how }, list: [{ id: 'a', name: 'a.js', title: 'https://a.example/a.js', count: list.length, hits: list }], count: list.length, kept: list.length, state: 'done', done: 2, all: 2, slow: [], missed: [], empty: false, bare: 0 };
};
const about = { page: 'https://a.example/', at: '2027-01-01T10:00:00.000Z', reloaded: false };

test('the results as Markdown', async () => {
  const md = S.report(await job('a `needle` b\n\nlet x = needle;', 'needle', { match: true, word: true }), { ...about, choice: 'keep', found: [], format: 'md' });
  assert.equal(
    md,
    ['# Search results', '', '- Page: `https://a.example/`', '- Searched for: `needle` (match case, whole word)', '- Saved: 2027-01-01T10:00:00.000Z', '', '2 results in 1 of 2 files.', '', '## `a.js`', '', '`https://a.example/a.js`, 2 results', '', '- Line 1: ``a `needle` b``', '- Line 3: `let x = needle;`', ''].join('\n')
  );
  // Nothing in a result can end its own code mark.
  const odd = S.report(await job('``` needle `', 'needle'), { ...about, choice: 'keep', found: [], format: 'md' });
  assert.ok(odd.includes('- Line 1: ```` ``` needle ` ````'), odd);
});

test('the results as JSON', async () => {
  const got = await job('a "needle" \\ b', 'nee', { regex: true });
  Object.assign(got, { missed: [{ name: 'b.js', why: 'HTTP 404' }] });
  const json = JSON.parse(S.report(got, { ...about, reloaded: true, choice: 'keep', found: [], format: 'json' }));
  assert.deepEqual(json, {
    kind: 'devforge-search-results',
    page: 'https://a.example/',
    savedAt: '2027-01-01T10:00:00.000Z',
    search: { text: 'nee', regex: true, matchCase: false, wholeWord: false },
    results: 1,
    listed: 1,
    filesSearched: 2,
    filesInAll: 2,
    notes: ['1 result in 1 of 2 files.', '1 file was not searched: b.js (HTTP 404).', 'The page was loaded again after this search.'],
    files: [{ name: 'a.js', from: 'https://a.example/a.js', results: 1, listed: [{ line: 1, before: 'a "', match: 'nee', after: 'dle" \\ b' }] }],
  });
});

test('masked or kept, the file says what was done, and a masked one holds no value', async () => {
  const text = 'let password = "' + pass + '";\nlet needle = "' + stripe + '";';
  for (const format of ['md', 'json']) {
    const got = await job(text, 'let', {});
    const found = ['generic-secret in a.js, line 1', 'stripe-secret in a.js, line 2'];
    assert.deepEqual(S.secrets(got.list).map((f) => [f.type, f.file, f.line]), [['generic-secret', 'a.js', 1], ['stripe-secret', 'a.js', 2]]);
    const masked = S.report(got, { ...about, choice: 'mask', found, format });
    assert.deepEqual([...leaks(masked, pass), ...leaks(masked, stripe)], []);
    assert.match(masked, /2 values that look like secrets were replaced with \[REDACTED:type\]\./);
    // Nothing is left that a second check would find, and nothing that it would mask twice.
    assert.equal(G.mask(masked), masked);
    const kept = S.report(got, { ...about, choice: 'keep', found, format });
    assert.ok(kept.includes(pass) && leaks(kept, stripe).length);
    assert.match(kept, /2 values that look like secrets are still in this file\. Treat it as sensitive\./);
    for (const x of [masked, kept]) assert.ok(found.every((f) => x.includes(f)));
  }
  const own = await job(text, pass);
  assert.ok(!S.report(own, { ...about, choice: 'mask', found: ['generic-secret in a.js, line 1'], format: 'md' }).includes(pass));
  assert.match(S.report(own, { ...about, choice: 'mask', found: ['generic-secret in a.js, line 1'], format: 'md' }), /1 value that looks like a secret was replaced[^]*Searched for: `\[REDACTED\]`/);
  assert.match(S.report(own, { ...about, choice: 'keep', found: ['generic-secret in a.js, line 1'], format: 'json' }), /1 value that looks like a secret is still/);
});

test('one value in several results is one finding', async () => {
  const got = await job('needle = "' + stripe + '"; needle', 'needle');
  assert.equal(got.kept, 2);
  assert.equal(S.secrets(got.list).length, 1);
  assert.ok(!JSON.stringify(S.secrets(got.list)).includes(stripe.slice(8, 14)));
});
