const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../lib/tokens.js');

test('displayValue rounds float noise in computed colours and keeps short numbers as they are', () => {
  assert.equal(T.displayValue('oklab(0.999994 0.0000455678 0.0000200868 / 0.95)'), 'oklab(1 0 0 / 0.95)');
  assert.equal(T.displayValue('oklch(0.588 0.158 241.966)'), 'oklch(0.588 0.158 241.966)');
  assert.equal(T.displayValue('#0284c7'), '#0284c7');
  assert.equal(T.displayValue('rgba(0, 0, 0, 0.1)'), 'rgba(0, 0, 0, 0.1)');
});

test('displayValue names a pill radius instead of printing 3.35544e+07px', () => {
  assert.equal(T.displayValue('3.35544e+07px'), 'full (pill)');
  assert.equal(T.displayValue('9999px'), 'full (pill)');
  assert.equal(T.displayValue('16px'), '16px');
  assert.equal(T.displayValue('0.375rem'), '0.375rem');
});
