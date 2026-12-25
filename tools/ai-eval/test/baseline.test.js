const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = process.env.DEVFORGE_ROOT || path.resolve(__dirname, '../../..');
const Tasks = require(path.join(root, 'lib/aitasks.js'));
const B = require('../baseline.js');
const { built, cases } = require('../golden/cases.json');

const result = (id, verdict, correct) => ({ id, verdict, correct });
const runOf = (golden, inputs, results) => ({ golden, inputs, results });

test('the input of a case is the prompt and the schema the model gets', () => {
  const inputs = B.inputsOf(cases, Tasks);
  assert.equal(Object.keys(inputs).length, cases.length);
  const c = JSON.parse(JSON.stringify(cases.find((x) => x.feature === 'perf')));
  const before = B.inputOf(c, Tasks);
  assert.equal(before, inputs[c.id]);
  c.evidence[0].text += ' (changed)';
  assert.notEqual(B.inputOf(c, Tasks), before);
  // Fields the model never sees do not count.
  const d = JSON.parse(JSON.stringify(cases.find((x) => x.feature === 'perf')));
  d.goodAnswer = { headline: 'other', claims: [] };
  assert.equal(B.inputOf(d, Tasks), before);
});

test('a case is compared with the baseline only when the model was asked the same thing', () => {
  const base = runOf('golden set v2', { a: 'h1', b: 'h2', c: 'h3' }, [result('a', 'verified', true), result('b', 'verified', true), result('c', 'notes', true)]);
  const now = runOf('golden set v2', { a: 'h1', b: 'h2-new', c: 'h3' }, [result('a', 'blocked', false), result('b', 'blocked', false), result('c', 'notes', true)]);
  const r = B.compare(base, now);
  assert.equal(r.comparable, true);
  assert.deepEqual(r.regressions, ['a']);
  assert.deepEqual(r.changed, ['b']);
});

test('a baseline from another golden set, or one without inputs, is not compared', () => {
  const now = runOf('golden set v2', { a: 'h1' }, [result('a', 'blocked', false)]);
  const old = B.compare(runOf('golden set v1', { a: 'h1' }, [result('a', 'verified', true)]), now);
  assert.equal(old.comparable, false);
  assert.match(old.reason, /golden set v1.*golden set v2.*--save-baseline/);
  assert.deepEqual(old.regressions, []);
  const bare = B.compare({ results: [result('a', 'verified', true)] }, now);
  assert.equal(bare.comparable, false);
  assert.match(bare.reason, /no golden version/);
});

test('the golden set says which version it is', () => {
  // v3 added the free-question cases, so v2 baselines are not compared with it.
  assert.equal(built, 'golden set v3');
});

test('the input of a case is what this engine was asked: Chrome AI gets the brief form', () => {
  const c = cases.find((x) => x.feature === 'guide');
  assert.equal(B.inputOf(c, Tasks, { engine: 'lite' }), B.inputOf(c, Tasks));
  assert.notEqual(B.inputOf(c, Tasks, { engine: 'chrome' }), B.inputOf(c, Tasks));
  assert.equal(B.inputsOf(cases, Tasks, { engine: 'chrome' })[c.id], B.inputOf(c, Tasks, { engine: 'chrome' }));
});
