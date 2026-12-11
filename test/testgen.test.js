const test = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('../lib/acorn.js');
const G = require('../lib/testgen.js');

const parse = (code) => acorn.parse(code, { ecmaVersion: 2022, sourceType: 'script', allowAwaitOutsideFunction: false });

// The shape of the program with every string and regex value blanked out. Two outputs with the same
// shape differ only inside string literals.
function shape(node) {
  if (Array.isArray(node)) return node.map(shape);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'start' || k === 'end' || k === 'raw') continue;
    if (k === 'value' && node.type === 'Literal' && typeof v === 'string') continue;
    if (k === 'value' && node.type === 'TemplateElement') continue;
    out[k] = shape(v);
  }
  return out;
}

function strings(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => strings(n, out));
  else if (node && typeof node === 'object') {
    if (node.type === 'Literal' && typeof node.value === 'string') out.push(node.value);
    for (const v of Object.values(node)) if (v && typeof v === 'object') strings(v, out);
  }
  return out;
}

const steps = (value, sel = '#q') => [
  { action: 'click', selector: sel, alt: ['//button[1]', '.go'] },
  { action: 'type', selector: sel, value },
  { action: 'extract', selector: 'h1', name: value },
  { action: 'extract', selector: 'a', name: 'link', attr: 'href' },
  { action: 'waitFor', selector: '.done', timeout: 2000 },
  { action: 'wait', ms: 300 },
  { action: 'navigate', url: 'https://example.com/next' },
  { action: 'click', selector: '.maybe', continueOnError: true, delay: 50 },
];
const meta = { url: 'https://example.com/start', date: '2026-12-05' };

for (const kind of ['playwright', 'cypress']) {
  test(kind + ': every action gives a file that parses', () => {
    const code = G[kind](steps('hello'), meta);
    parse(code);
    assert.ok(code.includes('example.com, 2026-12-05'));
    assert.ok(strings(parse(code)).includes('https://example.com/start'));
  });

  test(kind + ': selectors, typed text and names stay inside string literals', () => {
    const hostile = [
      "'); require('child_process').exec('x'); ('",
      '"); process.exit(1); ("',
      '`${process.exit(1)}`',
      '\n// */ process.exit(1) /*',
      '</script><script>alert(1)</script>',
      '  ',
      '\\',
    ];
    const plain = shape(parse(G[kind](steps('plain', '#q'), meta)));
    for (const bad of hostile) {
      const ast = parse(G[kind](steps(bad, bad), meta));
      assert.deepEqual(shape(ast), plain, 'shape changed for ' + JSON.stringify(bad));
      assert.ok(strings(ast).includes(bad));
    }
  });

  test(kind + ': secrets in addresses are not written to the file', () => {
    const code = G[kind]([{ action: 'navigate', url: 'https://u:pw1@example.com/x?token=abc123&page=2' }], {
      url: 'https://example.com/?api_key=zzz999',
    });
    assert.ok(!code.includes('abc123') && !code.includes('zzz999') && !code.includes('pw1'));
    assert.ok(code.includes('page=2'));
  });

  test(kind + ': waits are numbers between 0 and 30 seconds', () => {
    const code = G[kind](
      [
        { action: 'wait', ms: 999999 },
        { action: 'wait', ms: '1); process.exit(1); (' },
        { action: 'waitFor', selector: 'p', timeout: -5 },
      ],
      meta
    );
    parse(code);
    assert.ok(code.includes('30000'));
    assert.ok(!code.includes('process.exit'));
  });

  test(kind + ': a broken workflow is refused', () => {
    assert.throws(() => G[kind]([], meta), /no steps/);
    assert.throws(() => G[kind]([{ action: 'eval' }], meta), /unknown action/);
    assert.throws(() => G[kind]([{ action: 'navigate', url: 'javascript:alert(1)' }], meta), /http and https/);
  });

  test(kind + ': only a plain date and a parsed host reach the comments', () => {
    const code = G[kind]([{ action: 'wait', ms: 1 }], { url: 'javascript:alert(1)', date: '2026-12-05\nprocess.exit(1)' });
    parse(code);
    assert.ok(!code.includes('process.exit') && !code.includes('javascript:'));
    assert.ok(code.includes('on this page.'));
  });
}

test('cypress: a step on another site gets a note about cy.origin()', () => {
  const code = G.cypress([{ action: 'navigate', url: 'https://other.example/' }], meta);
  assert.ok(code.includes('cy.origin()'));
  assert.ok(!G.cypress([{ action: 'navigate', url: 'https://example.com/b' }], meta).includes('cy.origin()'));
});
