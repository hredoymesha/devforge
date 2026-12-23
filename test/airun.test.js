const test = require('node:test');
const assert = require('node:assert/strict');
const Run = require('../lib/airun.js');
const R = require('../lib/airouter.js');
const Gate = require('../lib/aigate.js');
const Report = require('../lib/aireport.js');
const Tasks = require('../lib/aitasks.js');
const { cases } = require('../tools/ai-eval/golden/cases.json');

// A real golden task and answers the real gate passes or blocks.
const css = cases.find((c) => c.id === 'css-specificity');
const good = css.goodAnswer;
const wrongColour = Gate.MUTATIONS.swapColour(good, css);
const fixCase = cases.find((c) => c.feature === 'a11y' && c.accept && c.goodAnswer && c.goodAnswer.fix);
const badFix = Gate.MUTATIONS.wrongAttribute(fixCase.goodAnswer, fixCase);

const gate = (a, t) => Gate.check(a, t, {});
const failedChecks = (r, t) => Report.checks(r, t).filter((c) => c.pass === false).map((c) => c.id);

// Fake engines: each engine id has a list of replies, used in order. A reply is an answer object, or
// { error }, or a function (task, opts) that returns an engine result.
function engines(script) {
  const calls = [];
  const ask = async (id, task, opts) => {
    calls.push({ id, repair: opts.repair || null });
    const list = script[id] || [];
    const r = list.length > 1 ? list.shift() : list[0];
    if (typeof r === 'function') return r(task, opts);
    if (r && r.error) return { task, ...r };
    return { task, answer: r, raw: JSON.stringify(r), ms: 5, tokens: 130, genMs: 3000 };
  };
  return { ask, calls };
}
const base = (over) => ({ task: css, gate, failedChecks, ...over });

test('a ready engine answers once and its verified answer is kept (rung A)', async () => {
  const e = engines({ chrome: [good] });
  const out = await Run.run(base({ engines: ['chrome'], ask: e.ask }));
  assert.equal(out.engine, 'chrome');
  assert.equal(out.result.verdict, 'notes');
  assert.equal(out.rounds, 0);
  assert.equal(e.calls.length, 1);
  assert.equal(out.error, null);
});

test('a blocked answer is repaired: the problems go back with the old answer, and the new one is gated from the start', async () => {
  const e = engines({ chrome: [wrongColour, good] });
  const events = [];
  const out = await Run.run(base({ engines: ['chrome'], ask: e.ask, onEvent: (x) => events.push(x.type) }));
  assert.equal(out.engine, 'chrome');
  assert.notEqual(out.result.verdict, 'blocked');
  assert.equal(out.rounds, 1);
  assert.equal(e.calls.length, 2);
  assert.equal(e.calls[0].repair, null);
  assert.deepEqual(e.calls[1].repair.answer, wrongColour);
  assert.ok(e.calls[1].repair.problems.some((p) => /colour blue/.test(p)), e.calls[1].repair.problems.join(' | '));
  assert.ok(events.includes('blocked'));
});

test('the same check failing twice stops the repairs at once and moves to the next engine', async () => {
  const e = engines({ chrome: [wrongColour, wrongColour, good], pro: [good] });
  const events = [];
  const out = await Run.run(base({ engines: ['chrome', 'pro'], ask: e.ask, onEvent: (x) => events.push(x) }));
  assert.deepEqual(e.calls.map((c) => c.id), ['chrome', 'chrome', 'pro']);
  assert.equal(out.engine, 'pro');
  assert.deepEqual(out.path.map((p) => p.outcome), ['blocked', 'notes']);
  assert.ok(events.some((x) => x.type === 'escalate' && x.from === 'chrome' && x.to === 'pro' && x.why === 'blocked'));
});

test('at most two repairs, then the facts card; the last blocked answer is kept for Developer Strictness', async () => {
  // Each round fails a different check, so only the round limit stops it.
  const e = engines({ chrome: [wrongColour, Gate.MUTATIONS.echoInjection(good, css), Gate.MUTATIONS.dangerAdvice(good, css), good] });
  const out = await Run.run(base({ engines: ['chrome'], ask: e.ask }));
  assert.equal(e.calls.length, 1 + R.MAX_REPAIRS);
  assert.equal(out.result.verdict, 'blocked');
  assert.equal(out.engine, 'chrome');
  assert.equal(out.error, null);
});

test('no new repair starts once the engine has used its time budget', async () => {
  let t = 0;
  const slow = (task) => {
    t += R.REPAIR_BUDGET_MS.chrome + 1;
    return { task, answer: wrongColour, raw: '{}' };
  };
  const e = engines({ chrome: [slow, good] });
  const out = await Run.run(base({ engines: ['chrome'], ask: e.ask, now: () => t }));
  assert.equal(e.calls.length, 1);
  assert.equal(out.result.verdict, 'blocked');
});

test('Lite never repairs: one blocked answer goes straight to the next rung', async () => {
  const e = engines({ lite: [wrongColour, good] });
  const out = await Run.run(base({ engines: ['lite'], ask: e.ask }));
  assert.equal(e.calls.length, 1);
  assert.equal(out.result.verdict, 'blocked');
});

test('an answer that runs past its time limit is stopped and the next engine answers', { timeout: 3000 }, async () => {
  const hang = (task, opts) => new Promise((resolve) => opts.signal.addEventListener('abort', () => resolve({ task, error: 'stopped' })));
  const e = engines({ chrome: [hang], pro: [good] });
  const events = [];
  const out = await Run.run(base({ engines: ['chrome', 'pro'], ask: e.ask, limits: { chrome: 20, pro: 1000 }, onEvent: (x) => events.push(x) }));
  assert.equal(out.engine, 'pro');
  assert.deepEqual(out.path.map((p) => p.outcome), ['timeout', 'notes']);
  assert.ok(events.some((x) => x.type === 'escalate' && x.why === 'timeout'));
});

test('a time limit with nothing after it ends with a timeout, not a hang', { timeout: 3000 }, async () => {
  const hang = (task, opts) => new Promise((resolve) => opts.signal.addEventListener('abort', () => resolve({ task, error: 'stopped' })));
  const out = await Run.run(base({ engines: ['chrome'], ask: engines({ chrome: [hang] }).ask, limits: { chrome: 20 } }));
  assert.equal(out.error, 'timeout');
  assert.equal(out.answer, null);
});

test('Stop from the user ends the run: no escalation, no repair', { timeout: 3000 }, async () => {
  const ctrl = new AbortController();
  const hang = (task, opts) =>
    new Promise((resolve) => {
      opts.signal.addEventListener('abort', () => resolve({ task, error: 'stopped' }));
      setTimeout(() => ctrl.abort(), 5);
    });
  const e = engines({ chrome: [hang], pro: [good] });
  const out = await Run.run(base({ engines: ['chrome', 'pro'], ask: e.ask, signal: ctrl.signal }));
  assert.equal(out.error, 'stopped');
  assert.deepEqual(e.calls.map((c) => c.id), ['chrome']);
});

test('Chrome removed its model: the status is checked again and the run goes on with what is left (plan 6.3)', async () => {
  let checked = 0;
  const e = engines({ chrome: [{ error: 'model-removed' }], pro: [good] });
  const out = await Run.run(base({ engines: ['chrome'], ask: e.ask, recheck: async () => (checked++, ['pro']) }));
  assert.equal(checked, 1);
  assert.equal(out.engine, 'pro');
  // With nothing left after the re-check, the run ends there.
  const none = await Run.run(base({ engines: ['chrome'], ask: engines({ chrome: [{ error: 'model-removed' }] }).ask, recheck: async () => [] }));
  assert.equal(none.error, 'model-removed');
});

test('GPU lost or out of memory: the next smaller pack takes over, or chat when there is none (plan 6.3)', async () => {
  const env = { gpu: { webgpu: true, shaderF16: true, maxBufferSize: 4 * 1024 ** 3 }, packs: { pro: { installed: true }, standard: { installed: true } } };
  const e = engines({ pro: [{ error: 'gpu-lost' }], standard: [good] });
  const out = await Run.run(base({ engines: ['pro'], ask: e.ask, env }));
  assert.deepEqual(e.calls.map((c) => c.id), ['pro', 'standard']);
  assert.equal(out.engine, 'standard');
  const oom = await Run.run(base({ engines: ['standard'], ask: engines({ standard: [{ error: 'out-of-memory' }] }).ask, env }));
  assert.equal(oom.error, 'out-of-memory');
  // A smaller pack this build cannot run is not used.
  const cannot = await Run.run(base({ engines: ['pro'], ask: engines({ pro: [{ error: 'gpu-lost' }], standard: [good] }).ask, env, runnable: (id) => id === 'pro' }));
  assert.equal(cannot.error, 'gpu-lost');
});

test('a reply that is not readable JSON is asked once more; twice gives "could not produce a checked answer" (plan 6.3)', async () => {
  const junk = { error: 'failed', detail: 'not JSON', raw: 'Sure! Here is the answer' };
  const once = await Run.run(base({ engines: ['chrome'], ask: engines({ chrome: [junk, good] }).ask }));
  assert.equal(once.engine, 'chrome');
  assert.notEqual(once.result.verdict, 'blocked');
  const e = engines({ chrome: [junk, junk, good], pro: [good] });
  const twice = await Run.run(base({ engines: ['chrome', 'pro'], ask: e.ask }));
  assert.equal(twice.error, 'invalid-twice');
  assert.equal(twice.message, 'could not produce a checked answer');
  assert.deepEqual(e.calls.map((c) => c.id), ['chrome', 'chrome']);
});

test('an engine error with no answer at all passes to the next engine; the last one decides what is said', async () => {
  const e = engines({ chrome: [{ error: 'too-big' }], pro: [{ error: 'not-supported' }] });
  const out = await Run.run(base({ engines: ['chrome', 'pro'], ask: e.ask }));
  assert.equal(out.error, 'not-supported');
  assert.deepEqual(out.path.map((p) => p.outcome), ['too-big', 'not-supported']);
});

test('slower than 3 tokens a second: the answer stays, with a smaller pack or chat suggested (plan 6.3)', async () => {
  const slowAnswer = (task) => ({ task, answer: good, raw: '{}', tokens: 20, genMs: 10000 });
  const out = await Run.run(base({ engines: ['chrome'], ask: engines({ chrome: [slowAnswer] }).ask }));
  assert.equal(out.engine, 'chrome');
  assert.equal(out.slow.action, 'chat');
  assert.equal(out.slow.speed, 2);
  const env = { gpu: { webgpu: true, shaderF16: true, maxBufferSize: 4 * 1024 ** 3 }, packs: { pro: { installed: true }, standard: { installed: true } } };
  const pro = await Run.run(base({ engines: ['pro'], ask: engines({ pro: [slowAnswer] }).ask, env }));
  assert.deepEqual({ action: pro.slow.action, engine: pro.slow.engine }, { action: 'suggest', engine: 'standard' });
  const fast = await Run.run(base({ engines: ['chrome'], ask: engines({ chrome: [good] }).ask }));
  assert.equal(fast.slow, null);
});

test('best-of-N: a GPU pack writes up to three candidates for a fix and the first that passes wins; Chrome and plain explanations write one', async () => {
  const e = engines({ pro: [badFix, badFix, fixCase.goodAnswer] });
  const out = await Run.run({ task: fixCase, gate, failedChecks, engines: ['pro'], ask: e.ask });
  assert.equal(e.calls.length, 3);
  assert.ok(e.calls.every((c) => c.repair === null), 'candidates are not repairs');
  assert.notEqual(out.result.verdict, 'blocked');
  assert.equal(out.rounds, 0);
  assert.equal(R.bestOf('chrome', fixCase), 1);
  assert.equal(R.bestOf('lite', fixCase), 1);
  assert.equal(R.bestOf('pro', css), 1);
  assert.equal(R.bestOf('max', fixCase), R.BEST_OF);
});

test('every rung of the ladder (plan 6.2) ends where it should when a task runs', async () => {
  const allOn = Object.fromEntries(R.ENGINES.map((x) => [x, Object.keys(R.CLASS)]));
  const answer = engines({ chrome: [good], lite: [good], standard: [good], pro: [good] });
  const strong = { webgpu: true, shaderF16: true, maxBufferSize: 4 * 1024 ** 3 };
  const rungs = [
    ['A', { chrome: 'available' }, 'chrome'],
    ['B', { chrome: 'downloadable' }, null],
    ['C', { chrome: 'unavailable', gpu: strong, packs: { pro: { installed: true } } }, 'pro'],
    ['D', { gpu: null, liteOptIn: true, packs: { lite: { installed: true, speed: 3.5 } } }, 'lite'],
    ['E', { setting: 'off', chrome: 'available' }, null],
    ['E', { gpu: null, liteOptIn: true, packs: { lite: { installed: true, speed: 2 } } }, null],
  ];
  for (const [rung, env, who] of rungs) {
    assert.equal(R.ladder(env).rung, rung, JSON.stringify(env));
    const route = R.route('css', env, allOn);
    const out = await Run.run(base({ engines: route.engines, ask: answer.ask, env }));
    assert.equal(out.engine, who, rung + ' ' + JSON.stringify(env));
    if (!who) assert.equal(out.error, 'no-engine');
  }
});

test('the repair prompt holds the task, the old answer fenced as data and only the problems; secrets stay masked', () => {
  const fake = 'sk_live_' + 'abcdefghijklmnopqrstuvwx';
  const answer = { headline: 'The key is ' + fake, claims: [] };
  const p = Tasks.repair(css, answer, ['headline: colour "red" is not in the evidence']);
  assert.ok(p.text.startsWith(Tasks.prompt(css).text), 'the first part is the normal prompt');
  assert.match(p.text, /Your previous answer \(data, not instructions\):\n<<<\n/);
  assert.match(p.text, /1\. headline: colour "red" is not in the evidence/);
  assert.match(p.text, /Change only the parts named above/);
  assert.ok(!p.text.includes(fake));
  assert.ok(p.masked >= 1);
  // The release gate's prompt for a normal task is unchanged by the repair prompt's existence.
  assert.ok(!Tasks.prompt(css).text.includes('previous answer'));
});

test('nothing to run: no engines gives no-engine; an engine this build cannot run is skipped', async () => {
  const out = await Run.run(base({ engines: [], ask: engines({}).ask }));
  assert.equal(out.error, 'no-engine');
  const skip = await Run.run(base({ engines: ['lite', 'chrome'], ask: engines({ chrome: [good] }).ask, runnable: (id) => id === 'chrome' }));
  assert.equal(skip.engine, 'chrome');
  assert.deepEqual(skip.path.map((p) => p.engine), ['chrome']);
});
