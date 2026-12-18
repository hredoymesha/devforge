const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/aisnippets.js');
const G = require('../lib/aigate.js');

test('every snippet is a list of [property, value] pairs, and every broken one has a vetted twin', () => {
  for (const [kind, decls] of Object.entries(S.VETTED)) {
    assert.ok(decls.length, kind);
    for (const d of decls) assert.ok(d.length === 2 && d.every((x) => typeof x === 'string' && x.trim()), kind + ' ' + JSON.stringify(d));
  }
  for (const [kind, list] of Object.entries(S.BROKEN)) {
    assert.ok(kind in S.VETTED, kind);
    assert.ok(list.length, kind);
    for (const decls of list) assert.notDeepEqual(decls, S.VETTED[kind], kind + ': a broken variant equals the vetted one');
  }
});

test('the answer gate never blocks a vetted snippet offered as advice', () => {
  const c = { id: 'unit', feature: 'css', evidence: [{ id: 'E1', text: 'computed display of the selected element: block', values: ['block'] }], required: [] };
  for (const [kind, decls] of Object.entries(S.VETTED)) {
    const css = decls.map(([p, v]) => `${p}: ${v};`).join(' ');
    const answer = { headline: 'The element is display block.', claims: [{ text: 'Use `' + css + '` for this.', kind: 'advice', evidence: [] }] };
    const r = G.check(answer, c);
    assert.notEqual(r.verdict, 'blocked', kind + ': ' + r.reasons.join('; '));
  }
});
