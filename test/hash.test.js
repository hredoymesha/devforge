const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { sha256, hasher } = require('../lib/hash.js');

test('matches the standard test vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('agrees with Node crypto for many lengths, including the padding boundaries and non-ASCII', () => {
  for (const n of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000]) {
    const s = 'é'.repeat(Math.floor(n / 2)) + 'x'.repeat(n % 2);
    assert.equal(sha256(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'), 'length ' + n);
  }
});

// Deterministic bytes, so a failure can be reproduced.
function bytes(n, seed) {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) out[i] = (s = (s * 1664525 + 1013904223) >>> 0) >>> 24;
  return out;
}
const nodeHash = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('hashing in pieces gives the same result as Node crypto, whatever the piece sizes', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const data = bytes(seed * 97 + (seed % 3) * 64, seed);
    const x = hasher();
    let rnd = seed;
    for (let i = 0; i < data.length; ) {
      rnd = (rnd * 1103515245 + 12345) >>> 0;
      const n = [0, 1, 55, 63, 64, 65, 128, 200][rnd % 8];
      x.update(data.subarray(i, i + n));
      i += n;
    }
    assert.equal(x.digest(), nodeHash(data), 'seed ' + seed);
  }
});

test('the one-shot form and the incremental form agree on text and on bytes', () => {
  assert.equal(hasher().update('ab').update('c').digest(), sha256('abc'));
  assert.equal(hasher().update('é').update('漢字').digest(), nodeHash(Buffer.from('é漢字', 'utf8')));
  assert.equal(hasher().digest(), sha256(''));
  const b = bytes(1000, 7);
  assert.equal(hasher().update(new DataView(b.buffer, 10, 500)).digest(), nodeHash(b.subarray(10, 510)));
});

test('a finished hash cannot be fed or finished again', () => {
  const x = hasher().update('abc');
  x.digest();
  assert.throws(() => x.update('d'), /already finished/);
  assert.throws(() => x.digest(), /already finished/);
});

test('a 300 MB stream in 1 MB pieces matches Node crypto', () => {
  const piece = bytes(1 << 20, 3);
  const x = hasher();
  const ref = crypto.createHash('sha256');
  for (let i = 0; i < 300; i++) {
    piece[i % piece.length] ^= i;
    x.update(piece);
    ref.update(piece);
  }
  assert.equal(x.digest(), ref.digest('hex'));
});
