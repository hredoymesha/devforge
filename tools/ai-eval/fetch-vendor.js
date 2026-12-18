#!/usr/bin/env node
/*
 * Rebuilds engine-ext/vendor/ from the published npm packages, so the 27 MB engine is not kept in git.
 *
 *   node fetch-vendor.js
 *
 * Downloads three packages with `npm pack` (no install, no scripts run), takes the four files the
 * engine needs, applies the two changes listed in vendor/PATCHES.md and writes them only if each
 * matches its SHA-256 in vendor/vendor-hashes.json. Anything else is an error and nothing is written.
 */
const { execSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const VENDOR = path.join(__dirname, 'engine-ext', 'vendor');
// Scoped name, @, exact version: nothing a shell would treat as special.
const SAFE_SPEC = /^(@[a-z0-9-]+\/)?[a-z0-9-]+@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const PACKAGES = [
  {
    spec: '@huggingface/transformers@4.3.2',
    files: { 'package/dist/transformers.min.js': 'transformers.min.js' },
    // The default ONNX Runtime address is a code-loading address; DevForge sets wasmPaths itself.
    patch: { 'transformers.min.js': ['https://cdn.jsdelivr.net/npm/onnxruntime-web@${ft.versions.web}/dist/', './ort/'] },
  },
  {
    spec: '@huggingface/transformers-structured-output@4.3.2',
    files: { 'package/dist/index.js': 'tjsso.js' },
    // A bare import needs a bundler; the packaged copy sits next to it.
    patch: { 'tjsso.js': ['"@huggingface/transformers"', '"./transformers.min.js"'] },
  },
  {
    spec: 'onnxruntime-web@1.31.0-dev.20260914-8d85527a0',
    files: {
      'package/dist/ort-wasm-simd-threaded.asyncify.mjs': 'ort/ort-wasm-simd-threaded.asyncify.mjs',
      'package/dist/ort-wasm-simd-threaded.asyncify.wasm': 'ort/ort-wasm-simd-threaded.asyncify.wasm',
    },
  },
];

// The plain ustar entries in an npm tarball: name, size, type. Long names use the prefix field.
function untar(buf) {
  const out = {};
  for (let at = 0; at + 512 <= buf.length; ) {
    const head = buf.subarray(at, at + 512);
    if (head.every((b) => b === 0)) break;
    const str = (from, to) => head.subarray(from, to).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const prefix = str(345, 500);
    const name = (prefix ? prefix + '/' : '') + str(0, 100);
    const type = String.fromCharCode(head[156] || 48);
    if (type === '0') out[name] = buf.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function main() {
  const pins = JSON.parse(fs.readFileSync(path.join(VENDOR, 'vendor-hashes.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-vendor-'));
  const ready = {};
  try {
    for (const p of PACKAGES) {
      // One command line through the shell, so npm.cmd is found on Windows. It holds only the fixed
      // package name and version (checked below), and packs into the current folder, so no path is in it.
      if (!SAFE_SPEC.test(p.spec)) throw new Error('not a plain package@version: ' + p.spec);
      const name = execSync(`npm pack ${p.spec} --silent`, { cwd: tmp, encoding: 'utf8' }).trim().split('\n').pop().trim();
      const entries = untar(zlib.gunzipSync(fs.readFileSync(path.join(tmp, name))));
      for (const [from, to] of Object.entries(p.files)) {
        if (!entries[from]) throw new Error(`${p.spec} has no ${from}`);
        let data = Buffer.from(entries[from]);
        const change = (p.patch || {})[to];
        if (change) {
          const text = data.toString('utf8');
          const count = text.split(change[0]).length - 1;
          if (count !== 1) throw new Error(`${to}: expected the text to change once, found it ${count} times`);
          data = Buffer.from(text.replace(change[0], () => change[1]), 'utf8');
        }
        if (pins[to] !== sha256(data)) throw new Error(`${to}: SHA-256 ${sha256(data)} does not match vendor-hashes.json`);
        ready[to] = data;
      }
    }
    const missing = Object.keys(pins).filter((f) => !ready[f]);
    if (missing.length) throw new Error('pinned but not produced: ' + missing.join(', '));
    for (const [to, data] of Object.entries(ready)) {
      fs.mkdirSync(path.dirname(path.join(VENDOR, to)), { recursive: true });
      fs.writeFileSync(path.join(VENDOR, to), data);
      console.log(`ok ${to}  ${data.length} bytes  sha256 ${sha256(data)}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error('fetch-vendor: ' + e.message);
    process.exit(1);
  }
}
module.exports = { untar, PACKAGES, SAFE_SPEC };
