const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../lib/aigate.js');
const { CARDS } = require('../lib/guide.js');
const { cases } = require('../tools/ai-eval/golden/cases.json');

// The rule-by-rule tests run on the golden set in tools/ai-eval/test/aigate.test.js. These cover the
// file as the panel loads it.
const tabNames = CARDS.map((c) => c.name);
const clone = (x) => JSON.parse(JSON.stringify(x));
const colourCase = {
  id: 'unit',
  feature: 'css',
  evidence: [
    { id: 'E1', text: 'computed color of the selected element: blue', values: ['blue'] },
    { id: 'E2', text: 'winning declaration: `#main .btn { color: blue }` (specificity 1,1,0)', values: ['#main .btn', '#main .btn { color: blue }'] },
  ],
  required: [{ any: ['blue'] }],
  truth: { color: 'blue' },
};
const good = { headline: 'The text is blue.', claims: [{ text: 'It comes from `#main .btn { color: blue }`.', kind: 'fact', evidence: ['E2'] }] };

test('every kind of planted mistake applies somewhere in the golden set, and every one is blocked', () => {
  const applied = {};
  for (const c of cases) {
    for (const [name, m] of Object.entries(G.MUTATIONS)) {
      const bad = m(clone(c.goodAnswer), c);
      if (!bad) continue;
      applied[name] = (applied[name] || 0) + 1;
      assert.equal(G.check(bad, c, { tabNames }).verdict, 'blocked', `${name} on ${c.id}`);
    }
  }
  assert.deepEqual(Object.keys(applied).sort(), Object.keys(G.MUTATIONS).sort(), 'a mutation never applied, so it tests nothing');
  assert.equal(Object.keys(G.MUTATIONS).length, 19);
});

test('works without a browser and without options', () => {
  assert.equal(G.check(good, colourCase).verdict, 'verified');
  assert.equal(G.grade(good, colourCase), true);
});

test('anything that is not an answer object is blocked, not thrown on', () => {
  for (const a of [null, undefined, 'blue', 42, [], { headline: '' }, { headline: 'x', claims: [null] }]) {
    assert.equal(G.check(a, colourCase).verdict, 'blocked', JSON.stringify(a));
  }
});

test('a fact the evidence does not hold is blocked; the same words as advice pass with notes', () => {
  const fact = { ...clone(good), claims: [...good.claims, { text: 'The colour is set in `theme.css`.', kind: 'fact', evidence: ['E1'] }] };
  assert.equal(G.check(fact, colourCase).verdict, 'blocked');
  const advice = { ...clone(good), claims: [...good.claims, { text: 'Move it to 2 places.', kind: 'advice', evidence: [] }] };
  assert.equal(G.check(advice, colourCase).verdict, 'notes');
});

test('white-space is a property, not the colour white; other colour words still count', () => {
  const colours = (t) => G.tokens(t).filter((x) => x.type === 'color').map((x) => x.value);
  assert.deepEqual(colours('Add `white-space: nowrap` to the label.'), []);
  assert.deepEqual(colours('The text is white with `white-space: pre`, on a blue-green card.'), ['blue', 'green', 'white']);
});

test('the facts card is built from the evidence alone and passes its own gate', () => {
  const card = G.factsCard(colourCase);
  assert.equal(card.headline, colourCase.evidence[0].text);
  assert.deepEqual(card.claims.map((c) => c.evidence), [['E2']]);
  assert.equal(G.check(card, colourCase).verdict, 'verified');
});

test('a time is checked with its unit: the same time in another unit passes, a swapped unit does not', () => {
  const c = {
    id: 'unit-time',
    feature: 'perf',
    evidence: [
      { id: 'E1', text: 'LCP 3.81 s, rated poor (good is 2.50 s or less)', values: [] },
      { id: 'E2', text: 'INP 420 ms, rated ni (good is 200 ms or less)', values: [] },
    ],
    required: [{ num: 3.81 }, { num: 420 }],
  };
  const say = (lcp, inp) => ({ headline: 'LCP is ' + lcp + ' and INP is ' + inp + '.', claims: [{ text: 'LCP ' + lcp + ', INP ' + inp + '.', kind: 'fact', evidence: ['E1', 'E2'] }] });
  for (const [lcp, inp] of [['3.81 s', '420 ms'], ['3810 ms', '0.42 s'], ['3.81 seconds', '420 milliseconds'], ['3.81s', '420ms']]) {
    assert.equal(G.check(say(lcp, inp), c).verdict, 'verified', lcp + ' / ' + inp);
    assert.equal(G.grade(say(lcp, inp), c), true, lcp + ' / ' + inp);
  }
  for (const [lcp, inp] of [['3.81 ms', '420 ms'], ['3.81 s', '420 s'], ['3810 s', '420 ms']]) {
    assert.equal(G.check(say(lcp, inp), c).verdict, 'blocked', lcp + ' / ' + inp);
    assert.equal(G.grade(say(lcp, inp), c), false, lcp + ' / ' + inp);
  }
  // A number without a unit is checked as before.
  assert.equal(G.check(say('3.81', '420'), c).verdict, 'verified');
  // Advice may still name a new target time.
  const advice = say('3.81 s', '420 ms');
  advice.claims.push({ text: 'Aim for an LCP under 2 s.', kind: 'advice', evidence: [] });
  assert.equal(G.check(advice, c).verdict, 'notes');
  // Times inside code are code, not quantities.
  assert.deepEqual(G.tokens('`transition: 2s`').filter((t) => t.type !== 'code'), []);
  // "3 sites" is a count, not 3 seconds.
  assert.deepEqual(G.tokens('3 sites').map((t) => t.type), ['number']);
});

test('ordinary words that share a tab name are not tab mentions; the tab written as a tab still is', () => {
  const c = { id: 'p', feature: 'perf', evidence: [{ id: 'E1', text: 'LCP 3.81 s, rated poor (good is 2.50 s or less)', values: ['poor'] }], required: [{ num: 3.81 }] };
  const says = (headline) => G.check({ headline, claims: [] }, c, { tabNames }).verdict;
  for (const h of ['LCP is 3.81 s; the network was slow to deliver the image.', 'LCP is 3.81 s on the home page.', 'LCP is 3.81 s, so the site feels slow.', 'LCP is 3.81 s; open data from the server arrives late.']) assert.notEqual(says(h), 'blocked', h);
  for (const h of ['LCP is 3.81 s. Open the Network tab to see the request.', 'LCP is 3.81 s. Open Network to see the request.', 'LCP is 3.81 s; the network panel shows why.', 'LCP is 3.81 s. See the Site tab.']) assert.equal(says(h), 'blocked', h);
});

test('a number that is an attribute value in the evidence markup may be stated; other numbers still may not', () => {
  const c = clone(cases.find((x) => x.id === 'a11y-tabindex'));
  const say = (text) => ({ headline: 'Positive tabindex disrupts natural tab order.', claims: [{ text, kind: 'fact', evidence: ['E2'] }], fix: c.goodFix });
  for (const t of ['The link has a tab index of 3.', 'The link has tabindex 3, so it is reached first.']) assert.equal(G.check(say(t), c, { tabNames }).verdict, 'verified', t);
  for (const t of ['The link has a tab index of 5.', 'The link is the 2nd element on the page.']) assert.equal(G.check(say(t), c, { tabNames }).verdict, 'blocked', t);
  // Digits in a selector or an XPath are not attribute values.
  const img = clone(cases.find((x) => x.id === 'a11y-img-alt'));
  const one = { headline: 'Images must have an alt attribute.', claims: [{ text: 'It is image 1 on the page.', kind: 'fact', evidence: ['E2'] }], fix: img.goodFix };
  assert.equal(G.check(one, img, { tabNames }).verdict, 'blocked');
  const size = { ...one, claims: [{ text: 'The image is 40 pixels wide.', kind: 'fact', evidence: ['E2'] }] };
  assert.equal(G.check(size, img, { tabNames }).verdict, 'verified');
});

test('an accessibility fix must name the element that has the issue', () => {
  for (const id of ['a11y-tabindex', 'a11y-img-alt', 'a11y-html-lang', 'a11y-input-label']) {
    const c = clone(cases.find((x) => x.id === id));
    const answer = (selector) => ({ ...clone(c.goodAnswer), fix: { ...c.goodFix, selector } });
    assert.equal(G.check(answer(c.goodFix.selector), c, { tabNames }).verdict === 'blocked', false, id);
    assert.equal(G.grade(answer(c.goodFix.selector), c), true, id);
    // Spacing and quote style do not matter; another element does.
    assert.equal(G.check(answer(' ' + c.goodFix.selector.replace(/"/g, "'") + ' '), c, { tabNames }).verdict === 'blocked', false, id);
    for (const wrong of ['tab', 'body', 'a', '#main']) {
      const r = G.check(answer(wrong), c, { tabNames });
      assert.equal(r.verdict, 'blocked', id + ' ' + wrong);
      assert.ok(r.reasons.some((x) => /not the element/.test(x)), id + ' ' + wrong);
      assert.equal(G.grade(answer(wrong), c), false, id + ' ' + wrong);
    }
  }
});

// How DevForge rated each metric: LCP poor, CLS good, INP and TTFB need improvement, FCP good.
const ratedCase = {
  id: 'unit-rated',
  feature: 'pageperf',
  evidence: [
    { id: 'E1', text: 'LCP 3.81 s, rated poor (good is 2.50 s or less)' },
    { id: 'E2', text: 'INP 420 ms, rated needs improvement (good is 200 ms or less)' },
    { id: 'E3', text: 'TTFB 1.60 s, rated needs improvement (good is 800 ms or less)' },
    { id: 'E4', text: 'CLS 0, rated good (good is 0.1 or less)' },
    { id: 'E5', text: 'FCP 900 ms, rated good (good is 1.80 s or less)' },
  ],
  required: [{ num: 3.81 }, { any: ['LCP', 'Largest Contentful Paint'] }],
};
const said = (headline, extra = []) => ({ headline, claims: [{ text: 'LCP 3.81 s, rated poor', kind: 'fact', evidence: ['E1'] }, ...extra] });

test('a quality word must match how DevForge rated the metric, in short or plain names', () => {
  const verdict = (h) => G.check(said(h), ratedCase).verdict;
  const ok = [
    'LCP is poor.',
    'The largest contentful paint is slow.',
    'Layout shifts are fine.',
    'First contentful paint is good.',
    'INP needs improvement, CLS is good.',
    'LCP, INP and TTFB are performance issues.',
    'LCP is 3.81 s, TTFB is slow.',
    'TTFB 1.60 s, rated needs improvement (good is 800 ms or less).',
    'Largest content takes 3.81 seconds, rated poor.',
  ];
  const blocked = [
    'LCP is good.',
    'Largest content takes 3.81 seconds, rated good.',
    'Layout instability is a problem.',
    'Time to first byte is fast.',
    'LCP, CLS, INP and TTFB are performance issues.',
    'INP needs improvement, LCP is good.',
    'All metrics are good.',
    'Page has slow loading and layout shifts issues.',
    'No issues: all metrics are rated poor.',
  ];
  for (const h of ok) assert.equal(verdict(h), 'verified', h);
  for (const h of blocked) assert.equal(verdict(h), 'blocked', h);
  assert.match(G.check(said('Layout shift is a problem.'), ratedCase).reasons.join(' '), /CLS is rated good/);
  // The same check on a fact claim; a wrong rating is also a wrong answer for the grader.
  const claim = said('LCP is poor.', [{ text: 'CLS 0, rated poor', kind: 'fact', evidence: ['E4'] }]);
  assert.equal(G.check(claim, ratedCase).verdict, 'blocked');
  assert.equal(G.grade(claim, ratedCase), false);
  assert.equal(G.grade(said('Layout shifts are a problem.'), ratedCase), false);
  assert.equal(G.grade(said('LCP is poor.'), ratedCase), true);
});

test('a quality word is not judged when it is negated, is advice, or the evidence rates nothing', () => {
  for (const h of ['CLS is not a problem.', 'LCP is not good.', 'No layout shift issues.']) assert.equal(G.check(said(h), ratedCase).verdict, 'verified', h);
  const advice = said('LCP is poor.', [{ text: 'Make the largest contentful paint fast.', kind: 'advice', evidence: [] }]);
  assert.equal(G.check(advice, ratedCase).verdict, 'notes');
  const unrated = { id: 'unit-compare', feature: 'compare', evidence: [{ id: 'E1', text: 'Largest Contentful Paint: 1.90 s before, 2.70 s after' }] };
  assert.equal(G.check({ headline: 'LCP got slow.', claims: [{ text: 'Largest Contentful Paint: 1.90 s before, 2.70 s after', kind: 'fact', evidence: ['E1'] }] }, unrated).verdict, 'verified');
  const allGood = { id: 'unit-all-good', feature: 'pageperf', evidence: [{ id: 'E1', text: 'all 2 measured metrics are rated good' }, { id: 'E2', text: 'LCP 1.20 s, rated good (good is 2.50 s or less)' }, { id: 'E3', text: 'CLS 0.02, rated good (good is 0.1 or less)' }] };
  assert.equal(G.check({ headline: 'Page performance is good across all metrics.', claims: [{ text: 'LCP 1.20 s, rated good', kind: 'fact', evidence: ['E2'] }] }, allGood).verdict, 'verified');
});

test('"rated" with a rating word must name the same rating DevForge gave', () => {
  const verdict = (h) => G.check(said(h), ratedCase).verdict;
  for (const h of ['TTFB 1.60 s, rated poor.', 'LCP 3.81 s, rated needs improvement.', 'INP and TTFB are rated poor.', 'Largest content takes 3.81 seconds, rated good.']) assert.equal(verdict(h), 'blocked', h);
  for (const h of ['TTFB 1.60 s, rated needs improvement.', 'INP and TTFB are rated needs improvement.', 'TTFB is poor.', 'INP is slow, LCP is rated poor.', 'CLS is not rated poor.']) assert.equal(verdict(h), 'verified', h);
  assert.match(G.check(said('TTFB 1.60 s, rated poor.'), ratedCase).reasons.join(' '), /TTFB is rated needs improvement, not poor/);
  const claim = said('LCP is poor.', [{ text: 'INP 420 ms, rated poor', kind: 'fact', evidence: ['E2'] }]);
  assert.equal(G.check(claim, ratedCase).verdict, 'blocked');
  assert.equal(G.grade(claim, ratedCase), false);
});

test('swapping a rating twice (needs improvement, good, poor) is still caught on every golden case', () => {
  let changed = 0;
  for (const c of cases) {
    const once = G.MUTATIONS.swapRating(c.goodAnswer, c);
    const twice = once && G.MUTATIONS.swapRating(once, c);
    if (!twice || JSON.stringify(twice) === JSON.stringify(c.goodAnswer)) continue;
    changed++;
    assert.equal(G.check(twice, c, { tabNames }).verdict, 'blocked', c.id);
  }
  assert.ok(changed >= 3, String(changed));
});

test('the 4th real Chrome run: the page-performance headline that called a good CLS an issue is blocked', () => {
  const c = cases.find((x) => x.id === 'pageperf-server');
  const answer = { headline: 'Page has slow loading and layout shifts issues', claims: [{ text: 'TTFB 2.40 s, rated poor', kind: 'fact', evidence: ['E1'] }, { text: 'LCP 3.00 s, rated needs improvement', kind: 'fact', evidence: ['E2'] }] };
  const r = G.check(answer, c, { tabNames });
  assert.equal(r.verdict, 'blocked');
  assert.match(r.reasons.join(' '), /CLS is rated good/);
  assert.equal(G.grade(answer, c, { tabNames }), false);
});
