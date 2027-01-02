// lib/filenotes.js: what the Sources tab says about one open file.
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../lib/filenotes.js');

// Put together here, so that no scanner takes them for real ones.
const FAKE = {
  stripe: ['sk_' + 'live_', 'a1B2c3D4e5F6g7H8i9J0k1L2'],
  aws: ['AK' + 'IA', 'QWERTYUIOPASDFGH'],
  github: ['gh' + 'p_', 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8'],
  slack: ['xo' + 'xb-', '9182736450-QpWoEiRuTy'],
  google: ['AI' + 'za', 'SyB1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R'],
};
const pieces = (secret, shown) => Array.from({ length: secret.length - 3 }, (_, i) => secret.slice(i, i + 4)).filter((x) => shown.includes(x));

test('secrets: kind, line and the part every key of that kind starts with, and nothing else of it', () => {
  for (const [id, [front, rest]] of Object.entries(FAKE)) {
    const list = N.secrets('let a = 1;\n\nlet b = "' + front + rest + '";\n');
    assert.equal(list.length, 1, id);
    assert.equal(list[0].line, 3, id);
    assert.equal(list[0].prefix, front, id);
    assert.deepEqual(pieces(rest, JSON.stringify(list) + N.saySecret(list[0])), [], id);
  }
});

test('secrets: a password has no known start, so none of it is shown', () => {
  const word = 'Xk7Qp2Lm9Vt4';
  const list = N.secrets('const dbPassword = "' + word + '";');
  assert.equal(list.length, 1);
  assert.equal(list[0].prefix, '');
  assert.deepEqual(pieces(word, JSON.stringify(list) + N.saySecret(list[0])), []);
  assert.equal(N.saySecret(list[0]), 'hard-coded credential-like value, line 1');
});

test('secrets: a token named secret keeps its own kind; a key block shows no key', () => {
  const [front, rest] = FAKE.stripe;
  assert.equal(N.saySecret(N.secrets('let secret = "' + front + rest + '";')[0]), 'Stripe live secret key, line 1: ' + front + '…');
  const pem = '-----BEGIN PRIVATE' + ' KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE' + ' KEY-----\n';
  const [block] = N.secrets('\n' + pem);
  assert.equal(N.saySecret(block), 'private key block, line 2');
});

test('secrets: lines are counted as the open file counts them, also with other line ends', () => {
  const key = '"' + FAKE.stripe.join('') + '"';
  for (const nl of ['\n', '\r\n', '\r']) assert.deepEqual(N.secrets(['a', key, '', key].join(nl)).map((s) => s.line), [2, 4], JSON.stringify(nl));
  assert.deepEqual(N.secrets('a;'.repeat(600000) + key).map((s) => s.line), [1]);
});

test('secrets: the place of each, from its first character to its last', () => {
  const key = FAKE.stripe.join('');
  const text = 'a;'.repeat(600000) + 'let a="' + key + '";\n"' + key + '"';
  assert.deepEqual(N.secrets(text).map((s) => text.slice(s.start, s.end)), [key, key]);
});

test('secrets: every place is a note of its own, and nothing is found in plain code', () => {
  const key = '"' + FAKE.stripe.join('') + '"';
  assert.equal(N.secrets(Array(30).fill(key).join('\n')).length, 30);
  assert.deepEqual(N.secrets('let a = "hello world";'), []);
});

// A map as panel/sources.js keeps it.
const mapOf = (id, files, over = {}) => ({ id, name: 'file' + id + '.js', kind: 'js', state: 'read', files: Object.entries(files).map(([path, text]) => ({ path, text })), ...over });
const packs = (...maps) => N.packages(maps).map((p) => N.sayPackage(p));

test('packages: one copy is no news, whatever way the map writes its folder', () => {
  assert.deepEqual(packs(mapOf(0, { 'src/a.js': '', 'node_modules/tiny/a.js': '1', 'node_modules/tiny/b.js': '2' })), []);
  assert.deepEqual(packs(mapOf(0, { 'webpack://app/./node_modules/tiny/a.js': '1', 'webpack://app/node_modules/tiny/b.js': '2', 'webpack://app/./node_modules/css-loader/x.js!./node_modules/tiny/c.js': '3' })), []);
  assert.deepEqual(packs(mapOf(0, { '../node_modules/tiny/a.js': '1', '\ufffd../node_modules/tiny/a.js?commonjs-module': '2' })), []);
});

test('packages: two versions, by the numbers in the paths', () => {
  const pnpm = (v, text) => ({ ['webpack://app/./node_modules/.pnpm/@scope+pair@' + v + '_react@18.2.0/node_modules/@scope/pair/index.js']: text });
  assert.deepEqual(packs(mapOf(0, { ...pnpm('1.0.0', 'a'), ...pnpm('2.1.0', 'b') })), ['@scope/pair: two versions, 1.0.0 and 2.1.0.']);
  assert.deepEqual(packs(mapOf(0, { ...pnpm('10.0.0', 'a'), ...pnpm('2.1.0', 'b'), ...pnpm('1.0.0', 'c') })), ['@scope/pair: 3 versions, 1.0.0, 2.1.0 and 10.0.0.']);
});

test('packages: the same version twice, by the numbers in the paths, also when the files differ', () => {
  const at = (peer) => 'node_modules/.pnpm/ui@0.2.6_' + peer + '/node_modules/ui/index.js';
  assert.deepEqual(packs(mapOf(0, { [at('a')]: '1', [at('b')]: '1' })), ['ui: the same version twice, 0.2.6.']);
  assert.deepEqual(packs(mapOf(0, { [at('a')]: '1', [at('b')]: '2', [at('c')]: '2' })), ['ui: the same version 3 times, 0.2.6.']);
});

test('packages: what a package manager adds behind the number is not the number', () => {
  const at = (folder) => 'node_modules/' + folder + '/node_modules/ui/index.js';
  assert.deepEqual(packs(mapOf(0, { [at('.bun/ui@1.0.0+a1b2')]: '1', [at('.bun/ui@1.0.0+c3d4')]: '2' })), ['ui: the same version twice, 1.0.0.']);
  assert.deepEqual(packs(mapOf(0, { [at('.pnpm/ui@1.0.0(react@17.0.0)')]: '1', [at('.pnpm/ui@1.0.0_patch_hash=77')]: '2' })), ['ui: the same version twice, 1.0.0.']);
  assert.deepEqual(packs(mapOf(0, { [at('.pnpm/ui@1.0.0-beta.1')]: '1', [at('.pnpm/ui@1.0.0-beta.2')]: '1' })), ['ui: two versions, 1.0.0-beta.1 and 1.0.0-beta.2.']);
});

test('packages: without numbers, by the files that two copies share', () => {
  const two = (a, b) => packs(mapOf(0, { ...a, ...b }));
  assert.deepEqual(two({ 'node_modules/tiny/a.js': 'x', 'node_modules/tiny/b.js': 'y' }, { 'node_modules/kit/node_modules/tiny/a.js': 'x', 'node_modules/kit/node_modules/tiny/c.js': 'z' }), ['tiny: the same version twice, as far as the 1 file in both copies shows.']);
  assert.deepEqual(two({ 'node_modules/tiny/a.js': 'x', 'node_modules/tiny/b.js': 'y' }, { 'node_modules/kit/node_modules/tiny/a.js': 'x', 'node_modules/kit/node_modules/tiny/b.js': 'Y' }), ['tiny: two versions. Their code differs.']);
});

test('packages: what the maps do not show is said as not known', () => {
  assert.deepEqual(packs(mapOf(0, { 'node_modules/tiny/a.js': 'x', 'node_modules/kit/node_modules/tiny/b.js': 'x' })), ['tiny: 2 copies. The source maps do not show whether the versions differ.']);
  assert.deepEqual(packs(mapOf(0, { 'node_modules/tiny/a.js': undefined, 'node_modules/kit/node_modules/tiny/a.js': undefined })), ['tiny: 2 copies. The source maps do not show whether the versions differ.']);
});

test('packages: some copies alike, some not', () => {
  const at = (v, peer) => 'node_modules/.pnpm/ui@' + v + '_' + peer + '/node_modules/ui/index.js';
  assert.deepEqual(packs(mapOf(0, { [at('1.0.0', 'a')]: '1', [at('1.0.0', 'b')]: '1', [at('2.0.0', 'a')]: '2' })), ['ui: 3 copies in two versions, 1.0.0 and 2.0.0.']);
});

test('packages: two files of the page count as two copies only when both hold the same file of it', () => {
  const a = mapOf(0, { '../node_modules/tiny/a.js': 'x' });
  assert.deepEqual(packs(a, mapOf(1, { '../node_modules/tiny/b.js': 'y' })), []);
  assert.deepEqual(packs(a, mapOf(1, { '../../node_modules/tiny/b.js': 'y' })), []);
  assert.deepEqual(packs(a, mapOf(1, { '../node_modules/tiny/a.js': 'x' })), ['tiny: the same version twice, as far as the 1 file in both copies shows.']);
  // Two builds can turn the same source into different text.
  assert.deepEqual(packs(a, mapOf(1, { '../node_modules/tiny/a.js': 'X' })), ['tiny: 2 copies. The source maps do not show whether the versions differ.']);
  const v = (n) => ({ ['node_modules/.pnpm/tiny@' + n + '/node_modules/tiny/' + n + '.js']: 'x' });
  assert.deepEqual(packs(mapOf(0, v('1.0.0')), mapOf(1, v('2.0.0'))), ['tiny: two versions, 1.0.0 and 2.0.0.']);
});

test('packages: parts of one copy are put together by their folder first', () => {
  const [p] = N.packages([mapOf(0, { 'webpack://app/./node_modules/tiny/a.js': 'a' }), mapOf(1, { 'webpack://lib/./node_modules/kit/node_modules/tiny/b.js': 'b' }), mapOf(2, { 'webpack://app/./node_modules/tiny/b.js': 'b' })]);
  assert.deepEqual(p.copies.map((c) => c.at.map((x) => x.id + ' ' + x.folder)), [['0 app/node_modules/tiny', '2 app/node_modules/tiny'], ['1 lib/node_modules/kit/node_modules/tiny']]);
  const [same] = N.packages([mapOf(0, { '../node_modules/tiny/a.js': 'a' }), mapOf(1, { '../../node_modules/tiny/b.js': 'b' }), mapOf(2, { '../node_modules/tiny/b.js': 'b' })]);
  assert.deepEqual(same.copies.map((c) => c.at.map((x) => x.id)), [[0, 2], [1]]);
});

test('packages: a folder inside another package is a copy of its own, also in another file', () => {
  const two = [mapOf(0, { 'webpack://app/./node_modules/tiny/a.js': 'a' }), mapOf(1, { 'webpack://lib/./node_modules/kit/node_modules/tiny/b.js': 'b' })];
  assert.deepEqual(packs(...two), ['tiny: 2 copies. The source maps do not show whether the versions differ.']);
});

test('packages: two copies that differ are not made one by a third that looks like both', () => {
  const lib = mapOf(0, { 'node_modules/tiny/a.js': 'a', 'node_modules/tiny/b.js': 'b', 'node_modules/kit/node_modules/tiny/a.js': 'a', 'node_modules/kit/node_modules/tiny/b.js': 'B' });
  const app = mapOf(1, { 'node_modules/tiny/a.js': 'a' });
  for (const maps of [[lib, app], [app, lib]]) assert.deepEqual(packs(...maps), ['tiny: 3 copies in two versions. Their code differs.']);
});

test('packages: a script, a stylesheet and a service worker are never two copies, and a map that was not read counts for nothing', () => {
  const files = { 'node_modules/tiny/a.css': 'x' };
  assert.deepEqual(packs(mapOf(0, files), mapOf(1, files, { kind: 'css' })), []);
  assert.deepEqual(packs(mapOf(0, files), mapOf(1, files, { kind: 'sw' })), []);
  assert.deepEqual(packs(mapOf(0, files), mapOf(1, {}, { state: 'waiting' })), []);
});

test('packages: each says which files of the page hold it and where', () => {
  const [p] = N.packages([mapOf(3, { 'node_modules/tiny/a.js': 'x' }), mapOf(5, { 'node_modules/tiny/a.js': 'x' })]);
  assert.deepEqual(p.copies.map((c) => c.at), [[{ id: 3, folder: 'node_modules/tiny' }], [{ id: 5, folder: 'node_modules/tiny' }]]);
  const names = N.packages([mapOf(0, { 'node_modules/b/a.js': '', 'node_modules/a/a.js': '', 'node_modules/z/node_modules/b/a.js': '', 'node_modules/z/node_modules/a/a.js': '' })]).map((x) => x.name);
  assert.deepEqual(names, ['a', 'b']);
});

test('packages: 40 maps of 1,000 files take little time', () => {
  const maps = Array.from({ length: 40 }, (_, m) => mapOf(m, Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['node_modules/p' + (i % 50) + '/f' + i + '.js', 'text ' + i]))));
  const t = performance.now();
  assert.equal(N.packages(maps).length, 50);
  assert.ok(performance.now() - t < 2000);
});

test('mapOf: there, missing, or not read, for the file itself', () => {
  const file = { id: 'a', url: 'https://x.test/a.js', kind: 'js' };
  const list = (over) => ({ list: [{ id: 0, from: [file.url], state: 'read', why: '', files: [{}, {}], ...over }] });
  const say = (named, maps, f = file) => N.sayMap(N.mapOf(f, named, maps));
  assert.equal(say(false, undefined), 'Source map: missing. Neither the file nor its server names one.');
  assert.equal(say(true, undefined), 'Source map: there, not read yet. Read it under Original sources in the list.');
  assert.equal(say(true, list()), 'Source map: there, with 2 original files.');
  assert.equal(say(true, list({ files: [{}] })), 'Source map: there, with 1 original file.');
  assert.equal(say(true, list({ state: 'waiting', files: [] })), 'Source map: there, not read yet. Read it under Original sources in the list.');
  assert.equal(say(true, list({ state: 'busy', files: [] })), 'Source map: there, being read.');
  assert.equal(say(true, list({ state: 'failed', files: [], why: 'HTTP 404' })), 'Source map: could not be read (HTTP 404).');
  assert.equal(say(true, { list: [] }), 'Source map: there, not read yet. Read it under Original sources in the list.');
  // Inline code has no address; its text may be cut before the end, where the map is named.
  assert.equal(say(true, { list: [{ id: 0, from: ['f0 inline'], state: 'read', files: [{}] }] }, { id: 'f0 inline', kind: 'js', inline: true }), 'Source map: there, with 1 original file.');
  assert.equal(say(false, undefined, { ...file, truncated: true }), 'Source map: not known. Only the first 2 MB of this code are read.');
  for (const kind of ['json', 'page', 'image', 'source']) assert.equal(N.mapOf({ ...file, kind }, false, undefined), null, kind);
});
