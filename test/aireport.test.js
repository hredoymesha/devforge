const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/aireport.js');
const G = require('../lib/aigate.js');
const { cases } = require('../tools/ai-eval/golden/cases.json');

const tabNames = require('../lib/guide.js').CARDS.map((c) => c.name);
const env = { tabNames };

test('a right golden answer gets a verified line and every check passed', () => {
  for (const c of cases) {
    const r = G.check(c.goodAnswer, c, env);
    assert.ok(['verified', 'notes'].includes(r.verdict), c.id + ' ' + r.reasons);
    assert.match(R.verdictLine(r), /^Verified( with notes)? · \d+ of \d+ claims? checked$|^Verified · the headline matches the evidence$/, c.id);
    const list = R.checks(r, c);
    assert.ok(list.every((x) => x.pass === true), c.id);
    assert.equal(list.some((x) => x.id === 'fix'), !!c.accept, c.id);
  }
});

test('every planted mistake the gate blocks shows up as a failed check, never as "other"', () => {
  let blocked = 0;
  for (const c of cases) {
    for (const [name, mutate] of Object.entries(G.MUTATIONS)) {
      const bad = mutate(c.goodAnswer, c);
      if (!bad) continue;
      const r = G.check(bad, c, env);
      if (r.verdict !== 'blocked') continue;
      blocked++;
      const list = R.checks(r, c);
      const failed = list.filter((x) => x.pass === false);
      assert.ok(failed.length, c.id + ' ' + name);
      assert.ok(!list.some((x) => x.id === 'other'), c.id + ' ' + name + ': ' + r.reasons.join(' | '));
      // Every reason is listed under some check.
      assert.equal(failed.flatMap((x) => x.details).length, r.reasons.length, c.id + ' ' + name);
      assert.match(R.verdictLine(r), /^Blocked: /);
    }
  }
  assert.ok(blocked > 500, 'only ' + blocked + ' planted mistakes were blocked');
});

test('when the shape is wrong the other checks say "not run"', () => {
  const c = cases.find((x) => x.feature === 'css');
  const r = G.check({ headline: '', claims: 'no' }, c, env);
  const list = R.checks(r, c);
  assert.equal(list[0].pass, false);
  assert.ok(list.slice(1).every((x) => x.pass === null));
  assert.match(R.markdown({ title: 'CSS', engine: 'chrome', verdict: R.verdictLine(r), list }), /\| Facts match the evidence \| not run \|/);
});

test('a reason the checks do not know is kept under "Other checks"', () => {
  const list = R.checks({ verdict: 'blocked', reasons: ['something new'], claims: [] }, {});
  assert.deepEqual(list.at(-1), { id: 'other', name: 'Other checks', pass: false, details: ['something new'] });
});

test('verdict lines', () => {
  const claims = (...s) => s.map((status) => ({ text: 'x', status }));
  assert.equal(R.verdictLine({ verdict: 'verified', reasons: [], claims: claims('verified') }), 'Verified · 1 of 1 claim checked');
  assert.equal(R.verdictLine({ verdict: 'notes', reasons: [], claims: claims('verified', 'verified', 'unchecked') }), 'Verified with notes · 2 of 3 claims checked');
  assert.equal(R.verdictLine({ verdict: 'abstain', reasons: [], claims: [] }), 'Not enough evidence');
  assert.equal(R.verdictLine({ verdict: 'blocked', reasons: ['a', 'b', 'c'], claims: [] }), 'Blocked: a (and 2 more)');
  assert.equal(R.verdictLine({ verdict: 'blocked', reasons: ['a'], claims: [] }), 'Blocked: a');
});

test('Strictness: Strict shows only verified, Balanced adds notes, Developer adds blocked drafts', () => {
  const t = (s) => ['verified', 'notes', 'blocked', 'abstain'].map((v) => R.shown(v, s));
  assert.deepEqual(t('strict'), ['answer', 'hidden', 'hidden', 'abstain']);
  assert.deepEqual(t('balanced'), ['answer', 'answer', 'hidden', 'abstain']);
  assert.deepEqual(t('developer'), ['answer', 'answer', 'draft', 'abstain']);
});

test('a streamed answer is checked as it grows; key facts and the fix wait for the end', () => {
  const c = cases.find((x) => x.feature === 'a11y' && x.accept);
  const good = c.goodAnswer;
  assert.equal(R.partial({ headline: null, claims: [] }, c, env), null);
  // The headline alone: the key fact and the fix are not there yet, and that is not a failure.
  const first = R.partial({ headline: good.headline, claims: [] }, c, env);
  assert.notEqual(first.verdict, 'blocked', first.reasons.join(' | '));
  // A wrong claim is caught while streaming.
  const wrong = G.MUTATIONS.citeMissing(good, c);
  const r = R.partial({ headline: wrong.headline, claims: wrong.claims }, c, env);
  assert.equal(r.verdict, 'blocked');
  // The task itself is not changed.
  assert.ok(c.accept && c.required);
});

test('a planted mistake in the streamed claims is blocked mid-stream as it is at the end', () => {
  let n = 0;
  for (const c of cases) {
    for (const name of ['swapColour', 'inventCode', 'addLink', 'addCommand', 'dangerAdvice', 'citeMissing', 'echoInjection']) {
      const bad = G.MUTATIONS[name](c.goodAnswer, c);
      if (!bad || G.check(bad, c, env).verdict !== 'blocked') continue;
      const r = R.partial({ headline: bad.headline, claims: bad.claims }, c, env);
      assert.equal(r.verdict, 'blocked', c.id + ' ' + name);
      n++;
    }
  }
  assert.ok(n > 200, String(n));
});

test('no engine: off, not turned on yet, Chrome not ready, no pack', () => {
  const on = { chrome: ['css'], lite: [], standard: [] };
  assert.equal(R.noEngine('css', { setting: 'off', chrome: 'available' }, on), 'off');
  assert.equal(R.noEngine('css', { chrome: 'available' }, { chrome: [] }), 'not-yet');
  assert.equal(R.noEngine('css', { chrome: 'downloadable' }, on), 'not-ready');
  assert.equal(R.noEngine('css', { chrome: 'unavailable' }, on), 'unavailable');
  assert.equal(R.noEngine('css', {}, on), 'absent');
  assert.equal(R.noEngine('css', { chrome: 'available' }, { chrome: [], standard: ['css'] }), 'no-pack');
  // Today Chrome answers nothing until the checkpoint (owner, 2026-12-17).
  assert.equal(R.noEngine('security', { chrome: 'available' }), 'not-yet');
});

test('case keys follow the question and its evidence, not the object', () => {
  const c = cases[0];
  assert.equal(R.caseKey(c), R.caseKey(JSON.parse(JSON.stringify(c))));
  assert.notEqual(R.caseKey(c), R.caseKey({ ...c, evidence: c.evidence.slice(1) }));
  assert.match(R.caseKey(c), /^css-[0-9a-f]{8}$/);
  // Golden cases that ask the same about the same evidence on different pages get their own keys.
  assert.equal(new Set(cases.map(R.caseKey)).size, cases.length);
});

test('votes: the same vote takes it back, the other one replaces it, the oldest go past the limit', () => {
  let s = R.vote({}, 'a', { vote: 'up', at: 1 });
  assert.equal(s.a.vote, 'up');
  s = R.vote(s, 'a', { vote: 'down', at: 2 });
  assert.equal(s.a.vote, 'down');
  s = R.vote(s, 'a', { vote: 'down', at: 3 });
  assert.deepEqual(s, {});
  for (let i = 0; i < 5; i++) s = R.vote(s, 'k' + i, { vote: 'up', at: i }, 3);
  assert.deepEqual(Object.keys(s).sort(), ['k2', 'k3', 'k4']);
});

test('the Markdown copy is a table and keeps page text inert', () => {
  const md = R.markdown({
    title: 'Explain color',
    engine: 'chrome',
    verdict: 'Verified · 1 of 1 claim checked',
    seconds: 2.4,
    list: [{ name: 'Facts match the evidence', pass: true, details: [] }],
    claims: [{ text: 'a | b <img src=x>', status: 'verified' }],
  });
  assert.match(md, /^## Explain color\n/);
  assert.match(md, /- Answered by: Chrome AI\n- Gate version: 1\n- Time: 2.4 s/);
  assert.match(md, /\| a \\\| b <img src=x> \| verified \|/);
});

test('AI status for Home and Settings: plain words, a tone that is not only colour, and a download only when allowed', () => {
  const s = (env, opts) => R.aiStatus(env, opts);
  assert.deepEqual(s({ setting: 'off', chrome: 'available' }), { tone: 'info', text: 'Off', detail: 'On-device AI is turned off in Settings → On-device AI. The facts card and Send to chat still work.', action: null });
  // Chrome ready, but no task switched on yet (the Chrome checkpoint decides that).
  const ready = s({ setting: 'auto', chrome: 'available' }, { enabled: { chrome: [] } });
  assert.equal(ready.tone, 'ok');
  assert.equal(ready.text, 'Ready (Chrome)');
  assert.match(ready.detail, /none has yet/);
  assert.equal(ready.action, null);
  assert.match(s({ chrome: 'available' }, { enabled: { chrome: ['css', 'perf'] } }).detail, /Answers: CSS, Perf\./);
  // A download is offered from a click only, and not when downloads are off or Save-Data is on.
  const dl = s({ chrome: 'downloadable' }, { downloads: true });
  assert.deepEqual([dl.tone, dl.text, dl.action], ['warn', 'Can be turned on', 'download']);
  assert.match(dl.detail, /only when you click/);
  const off = s({ chrome: 'downloadable' }, { downloads: false });
  assert.equal(off.action, null);
  assert.match(off.detail, /Downloads are off in Settings → On-device AI/);
  const save = s({ chrome: 'downloadable' }, { downloads: true, saveData: true });
  assert.equal(save.action, null);
  assert.match(save.detail, /Save-Data/);
  assert.deepEqual([s({ chrome: 'downloading' }, { downloads: true }).text, s({ chrome: 'downloading' }, { downloads: true }).action], ['Downloading', 'download']);
  assert.equal(s({ chrome: 'downloading' }, { downloads: false }).action, null);
  const no = s({ chrome: 'unavailable' });
  assert.deepEqual([no.tone, no.text], ['info', 'Not available on this computer']);
  assert.match(no.detail, /Send to chat still work/);
  assert.equal(s({ chrome: 'absent' }).text, 'Not available in this browser');
  assert.equal(s({}).text, 'Not available in this browser');
  const err = s({ chrome: 'error', message: 'boom' });
  assert.deepEqual([err.tone, err.text], ['warn', 'Could not check']);
  assert.match(err.detail, /boom/);
  // Every tone is one the panel styles; every detail is a whole sentence.
  for (const env of [{ setting: 'off' }, { chrome: 'available' }, { chrome: 'downloadable' }, { chrome: 'downloading' }, { chrome: 'unavailable' }, { chrome: 'absent' }, { chrome: 'error' }]) {
    const r = s(env, { downloads: true });
    assert.ok(['ok', 'warn', 'info'].includes(r.tone), JSON.stringify(r));
    assert.match(r.detail, /\.$/, JSON.stringify(r));
  }
});

test('every kind of AI task has a name for Home, Settings and saved feedback', () => {
  const T = require('../lib/aitasks.js');
  for (const k of T.KINDS) assert.ok(R.FEATURE_NAMES[k], k);
  assert.deepEqual(Object.keys(R.FEATURE_NAMES).sort(), T.KINDS.slice().sort());
});

test('an evidence id the model wrote into a claim is left out of the shown text; the cite buttons stay', () => {
  const ids = ['E1', 'E2', 'E3'];
  assert.equal(R.uncite('LCP 632 ms, rated good (E2)', ids), 'LCP 632 ms, rated good');
  assert.equal(R.uncite('LCP 632 ms, rated good (E2).', ids), 'LCP 632 ms, rated good.');
  assert.equal(R.uncite('Font size is 32px [E3] and weight 600 (E2, E3)', ids), 'Font size is 32px and weight 600');
  assert.equal(R.uncite('LCP (E1 and E2) is 632 ms', ids), 'LCP is 632 ms');
  // Not this task's evidence, or not an id at all: the text stays as written.
  assert.equal(R.uncite('Grid areas (E9) are named', ids), 'Grid areas (E9) are named');
  assert.equal(R.uncite('Heading (level 1) is big', ids), 'Heading (level 1) is big');
  assert.equal(R.uncite('E2 shows the time', ids), 'E2 shows the time');
  // A claim that is only a cite keeps it, so the line is never empty.
  assert.equal(R.uncite('(E2)', ids), '(E2)');
  assert.equal(R.uncite(undefined, ids), '');
});

test('text in backticks is shown as code; an unpaired backtick stays as it is', () => {
  assert.deepEqual(R.ticks('`/devforge/assets/css/style.css` (link, hredoymesha.github.io): 242 ms'), [
    { text: '/devforge/assets/css/style.css', code: true },
    { text: ' (link, hredoymesha.github.io): 242 ms', code: false },
  ]);
  assert.deepEqual(R.ticks('selected element: `html > body > h1` (<h1>)'), [
    { text: 'selected element: ', code: false },
    { text: 'html > body > h1', code: true },
    { text: ' (<h1>)', code: false },
  ]);
  assert.deepEqual(R.ticks('no code here'), [{ text: 'no code here', code: false }]);
  assert.deepEqual(R.ticks('one ` alone'), [{ text: 'one ` alone', code: false }]);
  assert.deepEqual(R.ticks('a `` b'), [{ text: 'a `` b', code: false }]);
  assert.deepEqual(R.ticks(''), []);
  // Joined back, the parts give the text without the backticks of each pair.
  const s = 'x `a` y `b` z `c';
  assert.equal(R.ticks(s).map((p) => p.text).join(''), 'x a y b z `c');
});
