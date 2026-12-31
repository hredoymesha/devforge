// lib/codeview.js: what is text, and which part of it each row holds.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/codeview.js');

const bytes = (s) => new TextEncoder().encode(s);
const rows = (text, width) => {
  const l = C.layout(text, width);
  return Array.from({ length: l.count }, (_, i) => l.lines[i] + ':' + C.rowText(l, i));
};

test('lines end at every kind of line break, and the last empty line counts', () => {
  assert.deepEqual(rows('a\nb\r\nc\rd\n'), ['1:a', '2:b', '3:c', '4:d', '5:']);
  assert.deepEqual(rows(''), ['1:']);
  assert.deepEqual(rows('\n\n'), ['1:', '2:', '3:']);
  assert.equal(C.layout('a\r\n\r\nb').lineCount, 3);
});

test('wrapped rows keep every character and the number of their line', () => {
  assert.deepEqual(rows('0123456789abcdef\nxy', 8), ['1:01234567', '1:89abcdef', '2:xy']);
  // After a space or a sign when one is near, so words stay whole.
  assert.deepEqual(rows('let abc = def;', 12), ['1:let abc = ', '1:def;']);
  assert.deepEqual(rows('f(aa,bb,cc,dd)', 12), ['1:f(aa,bb,cc,', '1:dd)']);
  for (const text of ['var a = "\t\tx";\r\nif(a){b()}\n'.repeat(40), 'বাংলা লেখা আর কোড একসাথে '.repeat(30), '漢字とカナ'.repeat(50), '👩‍👩‍👧👍🏽 ok '.repeat(40)])
    for (const width of [8, 13, 40, 0]) {
      const l = C.layout(text, width);
      let all = '';
      for (let i = 0; i < l.count; i++) all += text.slice(l.starts[i], i + 1 < l.count ? l.starts[i + 1] : text.length);
      assert.equal(all, text);
      assert.equal(Array.from({ length: l.count }, (_, i) => C.rowText(l, i)).join(''), text.replace(/[\r\n]/g, ''));
    }
});

test('a row is never longer than fits: tabs, wide characters, and nothing cut inside a character', () => {
  assert.deepEqual(rows('漢字漢字漢字', 8), ['1:漢字漢字', '1:漢字']);
  assert.deepEqual(rows('\t\t\t\t\tx', 8), ['1:\t\t\t\t', '1:\tx']);
  assert.deepEqual(rows('a\ta\ta\ta\ta', 8), ['1:a\ta\ta\ta\t', '1:a']);
  // A vowel sign, an accent and a joined emoji stay with what they belong to.
  for (const text of ['কি'.repeat(20), 'e\u0301'.repeat(20), '👍'.repeat(20), 'ক্ষ্ম'.repeat(20), 'x👩\u200d👩\u200d👧'.repeat(9), '👍🏽'.repeat(20)])
    for (const r of rows(text, 9)) assert.ok(!/^\d+:(?:[\u{1f3fb}-\u{1f3ff}\u{dc00}-\u{dfff}\u200d]|\p{M})/u.test(r) && !/(?:\u200d|\u09cd)$/.test(r), r);
  assert.deepEqual(rows('é'.repeat(9), 8), ['1:' + 'é'.repeat(8), '1:é']);
  assert.deepEqual(rows('e\u0301'.repeat(9), 8), ['1:' + 'e\u0301'.repeat(8), '1:e\u0301']);
  // A family of three is one sign, two columns wide.
  assert.deepEqual(rows('👩\u200d👩\u200d👧'.repeat(5), 8), ['1:' + '👩\u200d👩\u200d👧'.repeat(4), '1:👩\u200d👩\u200d👧']);
  // A letter with more marks than fit in a row is cut rather than never ending.
  assert.ok(rows('e' + '\u0903'.repeat(30), 8).length < 31);
});

test('without wrapping a line goes on in the next row after 2,000 characters', () => {
  const l = C.layout('x'.repeat(4500) + '\ny');
  assert.deepEqual([...l.lines], [1, 1, 1, 2]);
  assert.equal(C.rowText(l, 0).length, 2000);
  assert.equal(C.rowText(l, 2).length, 500);
  assert.equal(l.cut, false);
});

test('only a row that goes on because of the 2,000 characters is a piece, a wrapped one is not', () => {
  const pieces = (l) => Array.from({ length: l.count }, (_, i) => C.isPiece(l, i));
  const text = 'a\n' + 'x'.repeat(4500) + '\ny';
  assert.deepEqual(pieces(C.layout(text)), [false, false, true, true, false]);
  assert.equal(C.layout(text).pieces, true);
  assert.equal(C.layout('a\n' + 'x'.repeat(2000) + '\ny').pieces, false);
  const wrapped = C.layout(text, 80);
  assert.ok(wrapped.count > 50 && !pieces(wrapped).includes(true));
  assert.equal(wrapped.pieces, false);
});

test('a text of very many rows is cut and says so, with all its lines counted', () => {
  const l = C.layout('a\n'.repeat(50), 0, 20);
  assert.deepEqual([l.count, l.lineCount, l.cut, C.rowText(l, 19)], [20, 51, true, 'a']);
  assert.equal(C.layout('a\n'.repeat(19), 0, 20).cut, false);
  assert.equal(C.layout('a\n'.repeat(19) + 'b'.repeat(3000), 0, 20).cut, true);
});

test('a character that turns the direction of the text is drawn as a sign', () => {
  const l = C.layout('a = "\u202e b\u2066";', 0);
  assert.equal(C.rowDrawn(l, 0), 'a = "\ufffd b\ufffd";');
  assert.equal(C.rowText(l, 0), 'a = "\u202e b\u2066";');
});

test('rowAt finds the row of a character', () => {
  const l = C.layout('0123456789abcdef\nxy', 8);
  assert.deepEqual([0, 7, 8, 16, 17, 18, 99].map((n) => C.rowAt(l, n)), [0, 0, 1, 1, 2, 2, 2]);
});

test('langOf: the server first, then the type in the list, the ending and the text', () => {
  const of = (kind, url, type, text = '') => C.langOf({ kind, url }, type, text);
  assert.equal(of('other', 'https://a.b/x', 'application/ld+json; charset=utf-8'), 'json');
  assert.equal(of('js', 'https://a.b/app.js', 'text/html'), 'html'); // the page a server sends for a file it does not have
  assert.equal(of('js', 'https://a.b/app.js', 'text/plain'), 'js');
  assert.equal(of('image', 'https://a.b/x.svg', 'image/svg+xml'), 'html');
  assert.equal(of('other', 'https://a.b/m.ts?v=1#x.css', ''), 'js');
  assert.equal(of('manifest', 'https://a.b/site', ''), 'json');
  assert.equal(of('other', '', undefined, ' <p>{{ name }}</p>'), 'html');
  assert.equal(of('other', 'https://a.b/readme.txt', 'text/plain', 'a < b'), null);
  const original = (path, text = '') => C.langOf({ kind: 'source', url: '', path }, undefined, text);
  assert.deepEqual(['webpack://x/./src/a.tsx', 'b.mts', 'c.scss', 'd.less', 'package.json', 'webpack/runtime/get', 'notes.txt'].map((p) => original(p)), ['js', 'js', 'scss', 'scss', 'json', 'js', null]);
  assert.deepEqual([original('App.vue?1a2b', '<template>'), original('App.svelte', '\n<script>'), original('App.vue?type=script', 'export default {}')], ['html', 'html', 'js']);
});

test('moveTo finds the same character in a text with other white space', () => {
  const [a, b] = ['if(a){b(1)}c', 'if (a) {\n  b(1)\n}\nc'];
  for (let i = 0; i < a.length; i++) assert.equal(b[C.moveTo(a, b, i)], a[i], String(i));
  assert.equal(C.moveTo(b, a, b.indexOf('b(1)') - 2), a.indexOf('b(1)'));
  assert.equal(C.moveTo(a, b, a.length), b.length);
  assert.equal(C.moveTo(a, b, 0), 0);
});

test('colorsOf: the parts of one row, cut at its ends and at the columns on screen', () => {
  const l = C.layout('ab"0123456789"cd\n12', 8); // ab"01234 | 56789"cd | 12
  const marks = Uint32Array.of((2 << 3) | 2, 14 << 3, (17 << 3) | 3);
  assert.deepEqual([0, 1, 2].map((i) => C.colorsOf(l, i, marks)), [[[2, 8, 2]], [[0, 6, 2]], [[0, 2, 3]]]);
  assert.deepEqual(C.colorsOf(l, 0, Uint32Array.of()), []);
  const flat = C.layout('"' + 'x'.repeat(1998) + '"');
  assert.deepEqual(C.colorsOf(flat, 0, Uint32Array.of(2), 100, 200), [[100, 200, 2]]);
  // With wide characters a column is not a character, so more is coloured rather than too little.
  const wide = C.layout('"' + '漢'.repeat(500) + '"');
  assert.deepEqual(C.colorsOf(wide, 0, Uint32Array.of(2), 100, 200), [[50, 400, 2]]);
});

test('decode: the file\'s own mark, then the server, then what the text says', () => {
  const d = (b, type) => C.decode(b, type);
  assert.deepEqual(d(bytes('é'), 'text/css'), { text: 'é', charset: 'utf-8' });
  assert.deepEqual(d(Uint8Array.of(0xe9), 'text/css; charset=ISO-8859-1'), { text: 'é', charset: 'windows-1252' });
  assert.deepEqual(d(Uint8Array.of(0xef, 0xbb, 0xbf, 0x61), 'text/css; charset=iso-8859-1'), { text: 'a', charset: 'utf-8' });
  assert.deepEqual(d(Uint8Array.of(0xff, 0xfe, 0x61, 0), 'text/plain'), { text: 'a', charset: 'utf-16le' });
  assert.deepEqual(d(Uint8Array.of(0xfe, 0xff, 0, 0x61), ''), { text: 'a', charset: 'utf-16be' });
  const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  assert.equal(d(latin('@charset "iso-8859-1";a{content:"é"}'), 'text/css').charset, 'windows-1252');
  assert.equal(d(latin('<!doctype html><meta charset=windows-1251>'), 'text/html').charset, 'windows-1251');
  assert.equal(d(latin('s = "<meta charset=windows-1251>"'), 'text/javascript').charset, 'utf-8');
  assert.equal(d(latin('<?xml version="1.0" encoding="iso-8859-1"?><svg/>'), 'image/svg+xml').charset, 'windows-1252');
  assert.equal(d(bytes('a'), 'text/css; charset=nonsense').charset, 'utf-8');
});

test('decode: a file that does not say its encoding and is not UTF-8 is read in the one of its page', () => {
  assert.deepEqual(C.decode(Uint8Array.of(0xe9), 'text/css', 'windows-1252'), { text: 'é', charset: 'windows-1252' });
  assert.deepEqual(C.decode(bytes('é'), 'text/css', 'windows-1252'), { text: 'é', charset: 'utf-8' });
  assert.equal(C.decode(Uint8Array.of(0xe9), 'text/css; charset=utf-8', 'windows-1252').charset, 'utf-8');
  assert.equal(C.decode(Uint8Array.of(0xe9), 'text/css', 'nonsense').charset, 'utf-8');
});

test('decode: pictures, fonts and binary files are not text, one odd character does not matter', () => {
  assert.equal(C.decode(bytes('GIF89a'), 'image/gif'), null);
  assert.equal(C.decode(bytes('let a: string;'), 'video/mp2t').text, 'let a: string;'); // what servers say for ".ts"
  assert.equal(C.decode(bytes('wOF2'), 'font/woff2'), null);
  assert.equal(C.decode(Uint8Array.of(0, 0x61, 0x73, 0x6d), 'application/octet-stream'), null);
  // Compressed data can go without a zero byte for a while.
  assert.equal(C.decode(Uint8Array.from({ length: 3000 }, (_, i) => ((i * 97) % 255) + 1), 'application/octet-stream'), null);
  assert.equal(C.decode(bytes('a = "\0";' + ' '.repeat(100)), 'text/javascript').text.length, 108);
  assert.equal(C.decode(bytes('\u001b[31mred\u001b[0m\f\n'), 'text/plain').text.length, 14);
  assert.equal(C.decode(bytes('<svg/>'), 'image/svg+xml').text, '<svg/>');
  assert.equal(C.decode(bytes('let a'), 'application/octet-stream').text, 'let a');
  assert.equal(C.decode(new Uint8Array(0), 'text/css').text, '');
});

test('a big minified script is laid out in a moment', () => {
  const text = ('function a(b,c){return b&&c?d.e(b,"f"):null}'.repeat(24000) + '\n').repeat(5) + 'é';
  const t = Date.now();
  const l = C.layout(text, 45);
  assert.ok(l.count > 100000 && !l.cut);
  assert.ok(Date.now() - t < 4000);
  // Bengali, 8 MB as the server sends it.
  const code = '// বাংলা কোড একসাথে x\n'.repeat(170000);
  const s = Date.now();
  assert.equal(C.layout(code, 45).lineCount, 170001);
  assert.ok(Date.now() - s < 4000);
});
