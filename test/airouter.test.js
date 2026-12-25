const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/airouter.js');
const M = require('../lib/modelpacks.js');

const GiB = 1024 ** 3;
const strongGpu = { webgpu: true, shaderF16: true, maxBufferSize: 4 * GiB };
const weakGpu = { webgpu: true, shaderF16: false, maxBufferSize: 1 * GiB };
// What the router would allow once a release run switches Chrome AI and the GPU packs on.
const allOn = Object.fromEntries(R.ENGINES.map((e) => [e, Object.keys(R.CLASS)]));

test('ladder A: Chrome AI is ready', () => {
  assert.equal(R.ladder({ chrome: 'available', gpu: null }).rung, 'A');
});

test('ladder B: Chrome can download its model; the button is offered only when it has not started', () => {
  const b = R.ladder({ chrome: 'downloadable', gpu: strongGpu });
  assert.equal(b.rung, 'B');
  assert.deepEqual(b.offer, { enableChrome: true });
  assert.deepEqual(R.ladder({ chrome: 'downloading' }), { rung: 'B', reason: 'downloading', offer: null });
});

test('ladder C: no Chrome AI but WebGPU; Pro for a strong GPU, Standard otherwise, nothing on Save-Data', () => {
  assert.deepEqual(R.ladder({ chrome: 'unavailable', gpu: strongGpu }).offer, { pack: 'pro' });
  assert.deepEqual(R.ladder({ gpu: weakGpu }).offer, { pack: 'standard' });
  assert.deepEqual(R.ladder({ gpu: { webgpu: true, shaderF16: true, maxBufferSize: 2 * GiB - 1 } }).offer, { pack: 'standard' });
  assert.deepEqual(R.ladder({ gpu: { webgpu: true, shaderF16: false, maxBufferSize: 4 * GiB } }).offer, { pack: 'standard' });
  const save = R.ladder({ gpu: strongGpu, saveData: true });
  assert.equal(save.rung, 'C');
  assert.equal(save.offer, null);
  // Max is never suggested, however strong the computer.
  assert.notEqual(R.ladder({ gpu: { ...strongGpu, maxBufferSize: 64 * GiB }, deviceMemory: 32 }).offer.pack, 'max');
});

test('ladder D: no GPU; Lite only when the user turned it on and it is fast enough', () => {
  // The owner's default: no Lite offer, facts card and Send to chat.
  assert.deepEqual(R.ladder({ gpu: null }), { rung: 'E', reason: 'no-webgpu', offer: null });
  assert.deepEqual(R.ladder({ gpu: { webgpu: false }, liteOptIn: true }), { rung: 'D', reason: 'no-webgpu', offer: { pack: 'lite' } });
  assert.equal(R.ladder({ liteOptIn: true, packs: { lite: { installed: true, speed: 3.25 } } }).offer, null);
  assert.equal(R.ladder({ liteOptIn: true, saveData: true }).offer, null);
});

test('ladder E: AI off, or Lite measured too slow', () => {
  assert.equal(R.ladder({ chrome: 'available', setting: 'off' }).rung, 'E');
  assert.deepEqual(R.ladder({ liteOptIn: true, packs: { lite: { installed: true, speed: 2.9 } } }), { rung: 'E', reason: 'too-slow', offer: null });
  assert.equal(R.ladder({}).rung, 'E');
});

test('route: only engines switched on by a release run answer; the facts card always comes first', () => {
  // Today Chrome AI has no release run, so even when it is ready the user gets the facts card.
  const r = R.route('css', { chrome: 'available' });
  assert.deepEqual(r.engines, []);
  assert.equal(r.factsFirst, true);
  assert.equal(r.chat, true);
  // Lite answers CSS, and only CSS, once the user opted in.
  const lite = { liteOptIn: true, packs: { lite: { installed: true, speed: 4.6 } } };
  assert.deepEqual(R.route('css', lite).engines, ['lite']);
  for (const f of ['a11y', 'security', 'perf', 'compare', 'guide']) assert.deepEqual(R.route(f, lite).engines, [], f);
  assert.deepEqual(R.route('css', { ...lite, liteOptIn: false }).engines, []);
  assert.deepEqual(R.route('css', { ...lite, packs: { lite: { installed: true, speed: 2 } } }).engines, []);
});

test('route: Chrome first, then installed packs smallest first; "prefer DevForge Engine" flips it', () => {
  const env = { chrome: 'available', gpu: strongGpu, packs: { pro: { installed: true }, standard: { installed: true } } };
  assert.deepEqual(R.route('perf', env, allOn).engines, ['chrome', 'standard', 'pro']);
  assert.deepEqual(R.route('perf', { ...env, setting: 'engine' }, allOn).engines, ['standard', 'pro', 'chrome']);
  assert.deepEqual(R.route('perf', { ...env, setting: 'off' }, allOn).engines, []);
  // A pack whose needs this GPU does not meet is skipped.
  assert.deepEqual(R.route('perf', { ...env, gpu: weakGpu }, allOn).engines, ['chrome', 'standard']);
  // Max runs once installed, warning or not, but needs WebGPU.
  assert.deepEqual(R.route('perf', { gpu: weakGpu, packs: { max: { installed: true } } }, allOn).engines, ['max']);
  assert.deepEqual(R.route('perf', { gpu: null, packs: { max: { installed: true } } }, allOn).engines, []);
  assert.equal(R.route('compare', env, allOn).cls, 'summary');
  assert.deepEqual(R.route('nope', env, allOn).engines, []);
});

test('repair: at most two rounds, within the time budget, never on Lite, and not the same check twice', () => {
  assert.equal(R.afterBlocked({ engine: 'chrome', round: 0, elapsedMs: 3000, reasons: ['headline'] }), 'repair');
  assert.equal(R.afterBlocked({ engine: 'chrome', round: 1, elapsedMs: 5000, reasons: ['fix'], lastReasons: ['headline'] }), 'repair');
  assert.equal(R.afterBlocked({ engine: 'chrome', round: 2, elapsedMs: 5000, reasons: ['fix'] }), 'escalate');
  assert.equal(R.afterBlocked({ engine: 'chrome', round: 1, elapsedMs: 5000, reasons: ['headline'], lastReasons: ['headline'] }), 'escalate');
  assert.equal(R.afterBlocked({ engine: 'chrome', round: 0, elapsedMs: 15000, reasons: ['headline'] }), 'escalate');
  assert.equal(R.afterBlocked({ engine: 'pro', round: 0, elapsedMs: 8000, reasons: ['headline'] }), 'escalate');
  assert.equal(R.afterBlocked({ engine: 'pro', round: 0, elapsedMs: 7999, reasons: ['headline'] }), 'repair');
  assert.equal(R.afterBlocked({ engine: 'lite', round: 0, elapsedMs: 0, reasons: ['headline'] }), 'escalate');
  assert.equal(R.afterBlocked({ engine: 'unknown', round: 0, elapsedMs: 0 }), 'escalate');
});

test('escalation walks the route, then ends at the facts card and chat', () => {
  assert.equal(R.next(['chrome', 'standard', 'pro'], 'chrome'), 'standard');
  assert.equal(R.next(['chrome', 'standard', 'pro'], 'pro'), null);
  assert.equal(R.next([], 'chrome'), null);
});

test('failures while in use (plan 6.3)', () => {
  const env = { gpu: strongGpu, liteOptIn: true, packs: { standard: { installed: true }, pro: { installed: true }, lite: { installed: true, speed: 4 } } };
  assert.deepEqual(R.onFailure('model-removed'), { action: 'recheck' });
  assert.deepEqual(R.onFailure('out-of-memory', { engine: 'max', env }), { action: 'use', engine: 'pro' });
  assert.deepEqual(R.onFailure('out-of-memory', { engine: 'pro', env }), { action: 'use', engine: 'standard' });
  // Standard is the smallest GPU pack; out of memory there leaves chat.
  assert.deepEqual(R.onFailure('out-of-memory', { engine: 'standard', env, feature: 'css' }), { action: 'chat' });
  // Losing the GPU can fall back to the CPU (Lite), but only for CSS and only if the user opted in.
  assert.deepEqual(R.onFailure('gpu-lost', { engine: 'standard', env, feature: 'css' }), { action: 'use', engine: 'lite' });
  assert.deepEqual(R.onFailure('gpu-lost', { engine: 'standard', env, feature: 'perf' }), { action: 'chat' });
  assert.deepEqual(R.onFailure('gpu-lost', { engine: 'standard', env: { ...env, liteOptIn: false }, feature: 'css' }), { action: 'chat' });
  assert.deepEqual(R.onFailure('slow', { engine: 'pro', env }), { action: 'suggest', engine: 'standard' });
  assert.deepEqual(R.onFailure('slow', { engine: 'lite', env }), { action: 'chat' });
  assert.deepEqual(R.onFailure('invalid-twice'), { action: 'chat', message: 'could not produce a checked answer' });
  // Resume from the last verified byte, also past 2 GB (one pack file is 2.5 GB).
  assert.deepEqual(R.onFailure('download-interrupted', { verifiedBytes: 2542796800 }), { action: 'resume', from: 2542796800 });
  assert.deepEqual(R.onFailure('download-interrupted', {}), { action: 'resume', from: 0 });
  assert.deepEqual(R.onFailure('something-else'), { action: 'chat' });
});

test('the switched-on table matches the release gate: Chrome AI for perf, compare, guide, ask and pageperf; Lite CSS only', () => {
  // Chrome: owner's release run of 2026-12-25 on golden set v3 (CLEARED). CSS 50%, a11y 60%, security 63%
  // and network 67% stayed under their pass marks. pageperf: 5 of 6 once the recorded answers were checked
  // again with the rating-word check.
  assert.deepEqual(R.ENABLED, { chrome: ['perf', 'compare', 'guide', 'ask', 'pageperf'], lite: ['css'], standard: [], pro: [], provision: [], max: [] });
  assert.deepEqual(Object.keys(R.ENABLED), R.ENGINES);
  assert.deepEqual(R.ENGINES.slice(1), M.PACKS.map((p) => p.id));
  assert.deepEqual(Object.keys(R.CLASS).sort(), require('../lib/aitasks.js').KINDS.slice().sort());
});

test('route: the free question (ask) goes only to Chrome AI, Pro and Max, even if a table switched it on elsewhere', () => {
  const every = Object.fromEntries(R.ENGINES.map((e) => [e, ['ask']]));
  const env = { chrome: 'available', gpu: strongGpu, deviceMemory: 32, liteOptIn: true, packs: Object.fromEntries(R.ENGINES.slice(1).map((p) => [p, { installed: true }])) };
  assert.deepEqual(R.route('ask', env, every).engines, ['chrome', 'pro', 'max']);
  // The release table switches it on for Chrome AI only.
  assert.deepEqual(R.route('ask', env).engines, ['chrome']);
});

test('route with the release table: Chrome AI answers what its run switched on, and nothing else', () => {
  const env = { chrome: 'available', gpu: null, deviceMemory: 8, liteOptIn: false, packs: {} };
  for (const f of ['perf', 'compare', 'guide', 'ask', 'pageperf']) assert.deepEqual(R.route(f, env).engines, ['chrome'], f);
  for (const f of ['css', 'a11y', 'security', 'network']) assert.deepEqual(R.route(f, env).engines, [], f);
  // Without Chrome's model nothing answers; the facts card still comes first.
  assert.deepEqual(R.route('perf', { ...env, chrome: 'downloadable' }).engines, []);
});
