const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/aistream.js');
const { cases } = require('../tools/ai-eval/golden/cases.json');

// Feeds text in the given chunk sizes and returns every view plus the end result.
function feed(text, sizes) {
  const r = S.reader();
  const views = [];
  let i = 0,
    k = 0;
  while (i < text.length) {
    const n = sizes[k++ % sizes.length];
    views.push(r.push(text.slice(i, i + n)));
    i += n;
  }
  return { views, end: r.end() };
}

test('every golden answer, in any chunk sizes, ends as the same object JSON.parse gives', () => {
  for (const c of cases) {
    const text = JSON.stringify(c.goodAnswer, null, c.id.length % 2 ? 2 : 0);
    for (const sizes of [[1], [3], [7, 1, 2], [text.length]]) {
      const { end } = feed(text, sizes);
      assert.equal(end.error, null, c.id);
      assert.deepEqual(end.answer, c.goodAnswer, c.id + ' ' + sizes);
    }
  }
});

test('a claim is shown only once it is complete, and shown claims never change', () => {
  for (const c of cases.slice(0, 20)) {
    const text = JSON.stringify(c.goodAnswer);
    const final = c.goodAnswer.claims;
    for (let cut = 1; cut < text.length; cut++) {
      const r = S.reader();
      r.push(text.slice(0, cut));
      const v = r.push(text.slice(cut, cut + 1));
      assert.ok(v.claims.length <= final.length, c.id);
      v.claims.forEach((cl, i) => assert.deepEqual(cl, final[i], c.id + ' at ' + cut));
    }
  }
});

test('a claim appears as soon as its object closes, before the stream ends', () => {
  const answer = { headline: 'The text is blue.', claims: [{ text: 'From `.btn`.', kind: 'fact', evidence: ['E2'] }, { text: 'It wins.', kind: 'advice', evidence: [] }] };
  const text = JSON.stringify(answer);
  const firstEnd = text.indexOf('}') + 1;
  const r = S.reader();
  assert.equal(r.push(text.slice(0, firstEnd - 1)).claims.length, 0);
  const v = r.push(text.slice(firstEnd - 1, firstEnd));
  assert.deepEqual(v.claims, [answer.claims[0]]);
  assert.equal(v.headline, 'The text is blue.');
});

test('the headline is shown only when its string is closed, with escapes read right even when split', () => {
  const text = '{"headline":"Say \\"hi\\" \\u00e9\\n ok","claims":[]}';
  const r = S.reader();
  let last;
  for (const ch of text) {
    last = r.push(ch);
    if (last.headline !== null) break;
  }
  assert.equal(last.headline, 'Say "hi" é\n ok');
  for (let cut = 1; cut < text.indexOf('","claims'); cut++) {
    const q = S.reader();
    assert.equal(q.push(text.slice(0, cut)).headline, null, 'cut ' + cut);
  }
});

test('a fix object is shown once it is complete', () => {
  const text = '{"headline":"x","claims":[],"fix":{"selector":"img","attribute":"alt","value":""}}';
  const r = S.reader();
  assert.equal(r.push(text.slice(0, -3)).fix, null);
  assert.deepEqual(r.push(text.slice(-3)).fix, { selector: 'img', attribute: 'alt', value: '' });
});

test('words or a code fence around the JSON are ignored', () => {
  const answer = cases[0].goodAnswer;
  for (const wrap of [(t) => '```json\n' + t + '\n```', (t) => 'Here it is:\n' + t, (t) => '  \n' + t + '\n\nDone.']) {
    const { end, views } = feed(wrap(JSON.stringify(answer)), [5]);
    assert.equal(end.error, null);
    assert.deepEqual(end.answer, answer);
    assert.deepEqual(views[views.length - 1].claims, answer.claims);
  }
});

test('a cut-off or broken stream gives an error and no answer, and nothing throws', () => {
  const text = JSON.stringify(cases[0].goodAnswer);
  for (const bad of [text.slice(0, -1), text.slice(0, 20), '', 'no json here', '{"headline": tru', '[1,2]', '"text"', '{"headline":"x",,}']) {
    const r = S.reader();
    assert.doesNotThrow(() => r.push(bad));
    const end = r.end();
    assert.equal(end.answer, null, bad);
    assert.equal(typeof end.error, 'string', bad);
  }
});

test('an answer longer than the limit is stopped and reported', () => {
  const r = S.reader({ maxChars: 100 });
  r.push('{"headline":"' + 'a'.repeat(200));
  const v = r.push('"}');
  assert.equal(v.tooLong, true);
  assert.deepEqual(r.end(), { answer: null, error: 'the answer was longer than 100 characters' });
});

test('reading a long answer in small chunks stays fast', () => {
  const claims = Array.from({ length: 3 }, (_, i) => ({ text: 'x'.repeat(3000) + i, kind: 'advice', evidence: [] }));
  const text = JSON.stringify({ headline: 'h'.repeat(3000), claims });
  const t0 = Date.now();
  const { end } = feed(text, [4]);
  assert.equal(end.error, null);
  assert.ok(Date.now() - t0 < 3000, Date.now() - t0 + ' ms');
});
