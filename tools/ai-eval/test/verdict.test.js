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
