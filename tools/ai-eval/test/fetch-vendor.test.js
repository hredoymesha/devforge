const test = require('node:test');
const assert = require('node:assert/strict');
const { untar, PACKAGES, SAFE_SPEC } = require('../fetch-vendor.js');
const pins = require('../engine-ext/vendor/vendor-hashes.json');

// One ustar header: name, size in octal, type flag, optional prefix. The checksum is not read by untar.
function header(name, size, type, prefix = '') {
  const h = Buffer.alloc(512);
  h.write(name, 0, 'utf8');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  if (type !== null) h.write(type, 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write(prefix, 345, 'utf8');
  return h;
}
const pad = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);

test('untar reads files, joins the long-path prefix and skips folders', () => {
  const a = Buffer.from('first file');
  const b = Buffer.alloc(700, 7); // longer than one block
  const c = Buffer.from('old style');
  const tar = Buffer.concat([
    header('package/', 0, '5'),
    header('package/a.txt', a.length, '0'), pad(a),
    header('b.bin', b.length, '0', 'package/dist/deep'), pad(b),
    header('package/c.txt', c.length, null), pad(c),
    Buffer.alloc(1024),
  ]);
  const out = untar(tar);
  assert.deepEqual(Object.keys(out).sort(), ['package/a.txt', 'package/c.txt', 'package/dist/deep/b.bin']);
  assert.equal(out['package/a.txt'].toString(), 'first file');
  assert.ok(out['package/dist/deep/b.bin'].equals(b));
  assert.equal(out['package/c.txt'].toString(), 'old style');
});

test('untar stops at the end marker and ignores what follows', () => {
  const a = Buffer.from('x');
  const tar = Buffer.concat([header('a', 1, '0'), pad(a), Buffer.alloc(512), header('after', 1, '0'), pad(a)]);
  assert.deepEqual(Object.keys(untar(tar)), ['a']);
});

test('the packages fetched produce exactly the pinned engine files', () => {
  const produced = PACKAGES.flatMap((p) => Object.values(p.files)).sort();
  assert.deepEqual(produced, Object.keys(pins).sort());
  for (const p of PACKAGES) {
    assert.match(p.spec, SAFE_SPEC, 'not a plain package@exact-version: ' + p.spec);
    for (const to of Object.keys(p.patch || {})) assert.ok(Object.values(p.files).includes(to), to);
  }
});

test('a package spec that a shell could act on is refused', () => {
  for (const ok of ['onnxruntime-web@1.31.0-dev.20260914-8d85527a0', '@huggingface/transformers@4.3.2']) assert.match(ok, SAFE_SPEC);
  for (const bad of ['x@1.0.0 && calc', 'x@1.0.0;rm', 'x@latest', 'x@^1.0.0', 'x@1.0.0|y', '"x"@1.0.0', 'x@1.0.0 --foo', '../x@1.0.0', 'x@1.0.0&y'])
    assert.doesNotMatch(bad, SAFE_SPEC, bad);
});
