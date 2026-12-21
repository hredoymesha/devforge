const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
const run = (out) => execFileSync(process.execPath, ['scripts/package.js', '--out', out], { cwd: root, encoding: 'utf8' });
const hasUnzip = spawnSync('unzip', ['-v']).status === 0;

function names(zip) {
  return execFileSync('unzip', ['-Z1', zip]).toString().split('\n').filter(Boolean);
}

test('npm run package makes both ZIPs and checksum files named after the manifest version', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    run(out);
    const files = fs.readdirSync(out).sort();
    assert.deepEqual(files, [`DevForge-${version}-extension.zip`, `DevForge-${version}-extension.zip.sha256`, `DevForge-${version}-source.zip`, `DevForge-${version}-source.zip.sha256`]);
    for (const z of files.filter((f) => f.endsWith('.zip'))) {
      const want = fs.readFileSync(path.join(out, z + '.sha256'), 'utf8');
      const sum = crypto.createHash('sha256').update(fs.readFileSync(path.join(out, z))).digest('hex');
      assert.equal(want, sum + '  ' + z + '\n');
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('two runs give byte-identical files and the same checksums', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    run(a);
    run(b);
    for (const f of fs.readdirSync(a)) assert.ok(fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))), f);
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test('the extension ZIP holds the extension files at its root and nothing else', { skip: !hasUnzip }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    run(out);
    const zip = path.join(out, `DevForge-${version}-extension.zip`);
    execFileSync('unzip', ['-tq', zip]);
    const list = names(zip);
    assert.ok(list.includes('manifest.json') && list.includes('sidepanel.html') && list.includes('agent.js') && list.includes('lib/zip.js') && list.includes('panel/boot.js') && list.includes('icons/icon128.png'));
    const bad = list.filter((n) => /^(test|e2e|docs|scripts|node_modules|\.github)\//.test(n) || /^(README|CHANGELOG|CONTRIBUTING|SECURITY|package|eslint|LICENSE)/.test(n) || /\.(md|zip|log)$/.test(n));
    assert.deepEqual(bad, []);
    // every file the manifest and the panel page refer to is in the ZIP
    const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
    for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) assert.ok(list.includes(src), src);
    assert.ok(list.every((n, i) => i === 0 || list[i - 1] <= n), 'sorted');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the source ZIP leaves out installs, builds, archives and secrets', { skip: !hasUnzip }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    run(out);
    const list = names(path.join(out, `DevForge-${version}-source.zip`));
    assert.ok(list.includes('devforge/manifest.json') && list.includes('devforge/test/package.test.js') && list.includes('devforge/scripts/package.js'));
    assert.deepEqual(list.filter((n) => /node_modules|release-out|\.zip$|\.pem$|\/\.env/.test(n)), []);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the AI release gate keeps its downloaded engine, run data and reports out of git and the source ZIP', { skip: !hasUnzip }, () => {
  const gate = path.join(root, 'tools/ai-eval');
  const probes = ['report/probe/report.md', 'lab-ext/_data/probe.json', 'engine-ext/_data/probe.json', 'engine-ext/vendor/ort/probe.wasm', 'engine-ext/vendor/transformers.min.js', 'engine-ext/vendor/tjsso.js'];
  const made = [];
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    for (const p of probes) {
      const f = path.join(gate, p);
      if (fs.existsSync(f)) continue;
      // Remember the first folder this creates, so cleaning up leaves nothing behind.
      made.push(fs.mkdirSync(path.dirname(f), { recursive: true }) || f);
      fs.writeFileSync(f, 'probe\n');
    }
    run(out);
    const list = names(path.join(out, `DevForge-${version}-source.zip`));
    const generated = /^devforge\/tools\/ai-eval\/(report\/|lab-ext\/_data\/|engine-ext\/_data\/|engine-ext\/vendor\/(ort\/|transformers\.min\.js$|tjsso\.js$))/;
    assert.deepEqual(list.filter((n) => generated.test(n)), []);
    for (const keep of ['run.js', 'fetch-vendor.js', 'engine-ext/vendor/PATCHES.md', 'engine-ext/vendor/vendor-hashes.json', 'golden/cases.json']) assert.ok(list.includes('devforge/tools/ai-eval/' + keep), keep);
    if (fs.existsSync(path.join(root, '.git'))) {
      for (const p of probes) assert.equal(spawnSync('git', ['check-ignore', '-q', path.join(gate, p)], { cwd: root }).status, 0, p + ' is not git-ignored');
    }
  } finally {
    for (const f of made) fs.rmSync(f, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('what the AI release gate ignores in git is what the source ZIP leaves out', () => {
  const { SKIP_PATHS } = require('../scripts/package.js');
  const ignored = fs.readFileSync(path.join(root, 'tools/ai-eval/.gitignore'), 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => 'tools/ai-eval/' + l.trim().replace(/\/$/, ''));
  assert.deepEqual([...SKIP_PATHS].sort(), ignored.sort());
});

test('the local "0 Info" folder stays out of git and out of the source ZIP', { skip: !hasUnzip }, () => {
  const dir = path.join(root, '0 Info');
  const made = !fs.existsSync(dir);
  const probe = path.join(dir, 'package-test-probe.txt');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'local note\n');
    run(out);
    const list = names(path.join(out, `DevForge-${version}-source.zip`));
    assert.deepEqual(list.filter((n) => n.includes('0 Info')), []);
    // Only checkable in a git checkout; a restored backup has no .git.
    if (fs.existsSync(path.join(root, '.git'))) {
      const git = spawnSync('git', ['check-ignore', '-q', probe], { cwd: root });
      assert.equal(git.status, 0, '"0 Info" is not git-ignored');
    }
  } finally {
    fs.rmSync(probe, { force: true });
    if (made) fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the extension ZIP carries the bundled font and its licence', { skip: !hasUnzip }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-pkg-'));
  try {
    run(out);
    const list = names(path.join(out, `DevForge-${version}-extension.zip`));
    for (const f of ['fonts/source-serif-4-latin.woff2', 'fonts/source-serif-4-latin-ext.woff2', 'fonts/OFL.txt']) assert.ok(list.includes(f), f);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

// Windows writes desktop.ini into folders it shows, macOS writes .DS_Store. Seen on Windows:
// a desktop.ini appeared in icons/ of an unzipped source copy and went into the listing.
test('folder files Windows and macOS write are left out of both ZIPs', () => {
  const { walk } = require('../scripts/package.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-osfiles-'));
  try {
    const files = ['manifest.json', 'desktop.ini', 'icons/icon16.png', 'icons/desktop.ini', 'icons/Desktop.ini', 'icons/Thumbs.db', 'lib/.DS_Store', 'lib/zip.js'];
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), 'x');
    }
    assert.deepEqual(walk('.', '', [], dir).sort(), ['icons/icon16.png', 'lib/zip.js', 'manifest.json']);
    assert.deepEqual(walk('icons', 'icons', [], dir), ['icons/icon16.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every OS file .gitignore names is also left out of the ZIPs', () => {
  const { walk } = require('../scripts/package.js');
  const lines = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split('\n');
  const start = lines.findIndex((l) => /^#\s*OS files/i.test(l));
  assert.ok(start >= 0, '.gitignore has an "# OS files" section');
  const names = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.trim()) break;
    names.push(l.trim());
  }
  assert.ok(names.length >= 3, names.join(', '));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-osfiles-'));
  try {
    for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
    assert.deepEqual(walk('.', '', [], dir), [], 'kept: ' + walk('.', '', [], dir).join(', '));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
