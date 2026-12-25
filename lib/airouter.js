/*
 * Chooses who answers an AI task: Chrome's built-in model, a DevForge Engine pack, or nobody (the facts
 * card and Send to chat). Pure: the panel passes in what it knows about this computer and the user's
 * settings, and acts on the plan it gets back. Plan sections 2.1 (router), 4.3 (repair), 6.2 (the
 * ladder) and 6.3 (failures).
 */
const DFAIRouter = (() => {
  const Packs = typeof DFModelPacks !== 'undefined' ? DFModelPacks : require('./modelpacks.js');

  // Engines, smallest pack first.
  const ENGINES = ['chrome', 'lite', 'standard', 'pro', 'provision', 'max'];
  const PACK_IDS = ENGINES.slice(1);

  // Which features each engine may answer: the features that reached their pass mark in the release
  // gate's last run for that engine (stage 6). An engine without a release run answers nothing.
  // Chrome: run of 2026-12-25 on golden set v3, on a qualifying computer (CLEARED). CSS, a11y, security
  // and network (slowest requests) stayed under their pass marks. a11y reached 70% in the run before
  // (golden set v2) and 60% in this one, so it is off until a run clears it again (owner, 2026-12-25).
  // pageperf had 6 of 6 in the run and 5 of 6 when its recorded answers were checked again with the
  // rating-word check added afterwards; both are over its pass mark.
  // Lite: run of 2026-12-16, CSS only, and only when the user opts in (owner, 2026-12-16).
  const ENABLED = { chrome: ['perf', 'compare', 'guide', 'ask', 'pageperf'], lite: ['css'], standard: [], pro: [], provision: [], max: [] };

  // Task class per feature (plan 2.1).
  const CLASS = { css: 'short', security: 'short', perf: 'short', guide: 'short', a11y: 'structured', compare: 'summary', ask: 'short', pageperf: 'summary', network: 'summary' };

  // Below this many tokens a second an engine is too slow to offer (plan 6.2, rung D; 6.3).
  const MIN_SPEED = 3;
  // No new repair round starts after this long (plan 4.4). Chrome does not say whether it runs on the
  // GPU or the CPU, so it gets the CPU figure. Lite never repairs: one round is about 9 s on a CPU.
  const REPAIR_BUDGET_MS = { chrome: 15000, lite: 0, standard: 8000, pro: 8000, provision: 8000, max: 8000 };
  const MAX_REPAIRS = 2;
  // One answer that takes longer than this is stopped, and the next engine or chat takes over. Not
  // measured: several times the first-answer times in plan 4.4 (Lite about 40 s, Chrome on a CPU about 9 s).
  const ANSWER_LIMIT_MS = { chrome: 60000, lite: 180000, standard: 60000, pro: 60000, provision: 60000, max: 60000 };
  // Packs that run on the GPU. Only these write several candidates for a fix (plan 4.3, best-of-N);
  // the CPU paths are too slow for it.
  const GPU = ['standard', 'pro', 'provision', 'max'];
  const BEST_OF = 3;

  // Features only some engines may answer, whatever a release run switched on. ask is the free question
  // about the selected element in the AI tab: the golden set checks only a few such questions, so the
  // smaller packs never get it.
  const ONLY = { ask: ['chrome', 'pro', 'max'] };

  const enabledFor = (engine, feature, enabled = ENABLED) => (enabled[engine] || []).includes(feature) && (!ONLY[feature] || ONLY[feature].includes(engine));

  // The pack to suggest for this GPU (plan section 3). Max is never suggested; the user asks for it.
  function suggestPack(gpu) {
    if (!gpu || !gpu.webgpu) return null;
    return fits(Packs.byId('pro'), gpu) ? 'pro' : 'standard';
  }
  // Whether a pack's needs are met. Unknown memory does not count as enough.
  function fits(pack, gpu = {}, deviceMemory) {
    const n = pack.needs;
    if (!n.webgpu) return true;
    if (!gpu.webgpu) return false;
    if (n.shaderF16 && !gpu.shaderF16) return false;
    if (n.maxBufferSize && !(gpu.maxBufferSize >= n.maxBufferSize)) return false;
    if (n.deviceMemory && !(deviceMemory >= n.deviceMemory)) return false;
    return true;
  }

  // A pack this computer can use now: installed, its needs met, and not measured too slow.
  function usablePack(id, env) {
    const p = (env.packs || {})[id];
    if (!p || !p.installed) return false;
    if (p.speed !== undefined && p.speed < MIN_SPEED) return false;
    if (id === 'lite') return !!env.liteOptIn;
    // Max may be installed against the warning; it runs if WebGPU works at all.
    return id === 'max' ? !!(env.gpu && env.gpu.webgpu) : fits(Packs.byId(id), env.gpu, env.deviceMemory);
  }

  /*
   * The decision ladder (plan 6.2) for this computer, before any task. env is
   * { chrome: 'available' | 'downloadable' | 'downloading' | 'unavailable' | undefined,
   *   gpu: { webgpu, shaderF16, maxBufferSize } | null, deviceMemory, saveData,
   *   packs: { <id>: { installed, speed } }, liteOptIn, setting: 'auto' | 'chrome' | 'engine' | 'off' }.
   * Returns { rung, reason, offer } where offer is what the Home card and Settings may suggest.
   */
  function ladder(env = {}) {
    if (env.setting === 'off') return { rung: 'E', reason: 'off', offer: null };
    const chrome = env.chrome || 'unavailable';
    if (chrome === 'available') return { rung: 'A', reason: 'chrome', offer: null };
    if (chrome === 'downloadable' || chrome === 'downloading') return { rung: 'B', reason: chrome, offer: chrome === 'downloadable' ? { enableChrome: true } : null };
    const suggest = suggestPack(env.gpu);
    if (suggest) {
      const offer = env.saveData ? null : { pack: suggest };
      return { rung: 'C', reason: 'webgpu', offer };
    }
    // No usable GPU. The facts card and Send to chat are the default; Lite is opt-in, CSS only, and only
    // while it reaches MIN_SPEED on this computer (owner, 2026-12-16).
    const lite = (env.packs || {}).lite;
    if (lite && lite.speed !== undefined && lite.speed < MIN_SPEED) return { rung: 'E', reason: 'too-slow', offer: null };
    if (env.liteOptIn) return { rung: 'D', reason: 'no-webgpu', offer: lite && lite.installed ? null : env.saveData ? null : { pack: 'lite' } };
    return { rung: 'E', reason: 'no-webgpu', offer: null };
  }

  /*
   * Who answers one task. Returns { engines, factsFirst, chat } where engines is the order to try
   * (the first that is ready answers; the rest are for escalation), and chat says Send to chat is offered.
   * The facts card always comes first and needs no engine.
   */
  function route(feature, env = {}, enabled = ENABLED) {
    const out = { engines: [], factsFirst: true, chat: true, cls: CLASS[feature] || 'short' };
    if (env.setting === 'off' || !CLASS[feature]) return out;
    const chromeReady = env.chrome === 'available' && enabledFor('chrome', feature, enabled);
    const packs = PACK_IDS.filter((id) => usablePack(id, env) && enabledFor(id, feature, enabled));
    const chrome = chromeReady ? ['chrome'] : [];
    out.engines = env.setting === 'engine' ? packs.concat(chrome) : chrome.concat(packs);
    return out;
  }

  // After the gate blocked an answer: one more targeted repair, or move on (plan 4.3).
  // state is { engine, round, elapsedMs, reasons, lastReasons }; reasons name the checks that failed in
  // this round and the one before, so the same check failing twice stops the repairs.
  function afterBlocked(state) {
    const { engine, round = 0, elapsedMs = 0, reasons = [], lastReasons = [] } = state;
    if (round >= MAX_REPAIRS) return 'escalate';
    if (!(elapsedMs < (REPAIR_BUDGET_MS[engine] || 0))) return 'escalate';
    if (reasons.some((r) => lastReasons.includes(r))) return 'escalate';
    return 'repair';
  }

  // How many candidates an engine writes before the gate picks the first that passes.
  const bestOf = (engine, task = {}) => (GPU.includes(engine) && task.accept ? BEST_OF : 1);

  // The next engine to try after one failed, from a route's list. null means the facts card and chat.
  function next(engines, failed) {
    const i = engines.indexOf(failed);
    return i >= 0 && i + 1 < engines.length ? engines[i + 1] : null;
  }

  /*
   * What to do when something goes wrong while in use (plan 6.3). kind is one of 'model-removed',
   * 'gpu-lost', 'out-of-memory', 'slow', 'invalid-twice', 'download-interrupted'. Returns an action.
   */
  function onFailure(kind, ctx = {}) {
    // GPU packs smaller than the one that failed, largest first.
    const size = { standard: 1, pro: 2, provision: 3, max: 4 };
    const smaller = (id) => Object.keys(size).filter((p) => size[p] < (size[id] || 0)).sort((a, b) => size[b] - size[a]);
    switch (kind) {
      case 'model-removed':
        return { action: 'recheck' };
      case 'gpu-lost':
      case 'out-of-memory': {
        const down = smaller(ctx.engine).find((p) => usablePack(p, ctx.env || {}));
        if (down) return { action: 'use', engine: down };
        // The CPU path is Lite, and Lite answers CSS only, by the user's choice.
        if (kind === 'gpu-lost' && usablePack('lite', ctx.env || {}) && enabledFor('lite', ctx.feature)) return { action: 'use', engine: 'lite' };
        return { action: 'chat' };
      }
      case 'slow': {
        const down = smaller(ctx.engine).find((p) => usablePack(p, ctx.env || {}));
        return down ? { action: 'suggest', engine: down } : { action: 'chat' };
      }
      case 'invalid-twice':
        return { action: 'chat', message: 'could not produce a checked answer' };
      case 'download-interrupted':
        // Packs have files over 2 GB, so no 32-bit integer tricks here.
        return { action: 'resume', from: Math.max(0, Math.floor(Number(ctx.verifiedBytes)) || 0) };
      default:
        return { action: 'chat' };
    }
  }

  return { ENGINES, ENABLED, CLASS, MIN_SPEED, REPAIR_BUDGET_MS, MAX_REPAIRS, ANSWER_LIMIT_MS, GPU, BEST_OF, ladder, route, afterBlocked, bestOf, next, onFailure, suggestPack, fits };
})();
if (typeof module !== 'undefined') module.exports = DFAIRouter;
