const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../verdict.js');

const answers = [{ id: 'a', answer: {} }];

test('only a real engine with answers counts as real', () => {
  assert.equal(V.realEngine({ engine: 'fake', answers }), false);
  assert.equal(V.realEngine({ engine: 'lite', answers: [] }), false);
  assert.equal(V.realEngine({ engine: 'lite', answers }), true);
  assert.equal(V.realEngine({ engine: 'chrome', answers, native: true }), true);
});

test('a stand-in model or a LanguageModel that is not Chrome\'s own is never real', () => {
  assert.equal(V.realEngine({ engine: 'chrome', answers, standIn: true, native: true }), false);
  assert.equal(V.realEngine({ engine: 'chrome', answers, native: false }), false);
  assert.equal(V.realEngine({ engine: 'chrome', answers }), false);
  assert.equal(V.realEngine({ engine: 'lite', answers, standIn: true }), false);
});

test('the verdict clears only a full, fresh run with a real engine and nothing skipped', () => {
  assert.match(V.verdictOf({ real: true }), /^CLEARED/);
  assert.match(V.verdictOf({ real: false }), /^HARNESS OK/);
  assert.match(V.verdictOf({ real: true, failed: 1 }), /^NOT CLEARED: 1 stage/);
  assert.match(V.verdictOf({ real: true, skipped: 2 }), /^NOT CLEARED: 2 stage/);
  assert.match(V.verdictOf({ real: true, subset: 3 }), /^SUBSET RUN: 3 cases/);
  assert.match(V.verdictOf({ real: true, replay: true }), /^REPLAY PASSED/);
  // A failed stage outranks everything else.
  assert.match(V.verdictOf({ real: false, failed: 1, subset: 3, replay: true }), /^NOT CLEARED/);
});

test('the lab extension has a fixed id, the one Chrome gives it', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../lab-ext/manifest.json'), 'utf8'));
  assert.ok(manifest.key, 'the lab manifest needs a key so --connect can find it');
  // Read from chrome-extension:// in Chrome for Testing 116 and 158 with this key loaded.
  assert.equal(V.extensionId(manifest.key), 'gigbckbdobhakikegbammoipleefccch');
});

// Chrome reloads an unpacked extension (Load unpacked, the reload arrow, switching it off and on)
// only if no file or folder in it starts with "_"; it loads one at start-up all the same, so the
// lab card looked fine until it was switched. Seen in Chrome 158 and 159.
test('the lab and engine extensions hold no file or folder whose name starts with "_"', () => {
  const html = fs.readFileSync(path.join(__dirname, '../lab-ext/lab.html'), 'utf8');
  const srcs = [...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(srcs.length > 10, 'lab.html loads its scripts');
  assert.deepEqual(srcs.filter((s) => s.split('/').some((p) => p.startsWith('_'))), []);
  const engine = fs.readFileSync(path.join(__dirname, '../engine-ext/engine.mjs'), 'utf8');
  assert.doesNotMatch(engine, /['"/]_\w/, 'engine.mjs reads its jobs from a folder Chrome accepts');
  const run = fs.readFileSync(path.join(__dirname, '../run.js'), 'utf8');
  const made = [...run.matchAll(/(?:mkdirSync|writeFileSync|copyFileSync)\((?:[^;]*?, )?path\.join\((?:labDir|engDir), '([^']+)'/g)].map((m) => m[1]);
  assert.ok(made.length >= 4, 'run.js writes the run files into the extensions');
  assert.deepEqual(made.filter((p) => p.startsWith('_')), []);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => [e.name, ...(e.isDirectory() ? walk(path.join(dir, e.name)) : [])]);
  for (const ext of ['lab-ext', 'engine-ext']) assert.deepEqual(walk(path.join(__dirname, '..', ext)).filter((n) => n.startsWith('_')), [], ext);
});

test('a run removes the _data folder an older kit left in the lab and engine extensions', () => {
  const run = fs.readFileSync(path.join(__dirname, '../run.js'), 'utf8');
  for (const dir of ['labDir', 'engDir']) assert.match(run, new RegExp(`rmSync\\(path\\.join\\(${dir}, '_data'\\)`), dir);
});
