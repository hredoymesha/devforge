const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/aipreview.js');
const S = require('../lib/aisnippets.js');

// A host that fails the test if anything is mounted in it.
const untouchable = {
  get ownerDocument() {
    throw new Error('the preview touched the host');
  },
  append() {
    throw new Error('the preview touched the host');
  },
};

test('there is a preview check for every vetted snippet, and only for those', () => {
  assert.deepEqual(P.KINDS.slice().sort(), Object.keys(S.VETTED).sort());
  for (const kind of Object.keys(S.BROKEN)) assert.ok(P.KINDS.includes(kind), kind);
});

test('a job without a check gets no verdict, not a pass', () => {
  assert.deepEqual(P.check('rainbow', [['color', 'red']], untouchable), { kind: 'rainbow', pass: null, reason: 'DevForge has no preview check for this job' });
});

test('CSS that could load something or break out of its value is refused before anything is mounted', () => {
  const bad = [
    [['background', 'url(https://evil.example/x.png)']],
    [['background', 'URL( "x" )']],
    [['background-image', 'image-set("a.png" 1x)']],
    [['content', '"x"; } * { color: red']],
    [['display', 'flex'], ['color', 'red; background: blue']],
    [['background', 'u\\72l(x)']],
    [['display <b>', 'flex']],
    [['display', '']],
    [['display']],
    [],
    'display: flex',
    [['width', 'x'.repeat(201)]],
  ];
  for (const decls of bad) {
    const r = P.check('center', decls, untouchable);
    assert.equal(r.pass, false, JSON.stringify(decls));
    // Refused up front: the host was never reached (reaching it throws, which reads "the preview failed").
    assert.match(r.reason, /not allowed|not a property name|not a \[property, value\] pair|no declarations/, JSON.stringify(decls));
  }
});

test('ordinary values, including !important, are not refused', () => {
  assert.equal(P.refused(S.VETTED.srOnly), null);
  assert.equal(P.refused([['display', 'flex !important'], ['gap', 'calc(1rem + 2px)'], ['grid-template-columns', 'repeat(3, minmax(0, 1fr))']]), null);
});

test('without a page to measure in there is no verdict', () => {
  assert.equal(P.check('center', S.VETTED.center).pass, null);
});
