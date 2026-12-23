/*
 * Runs one AI task down the router's list: ask an engine, gate the answer, repair it when the gate
 * blocks it, move to the next engine when that fails, and stop at the facts card and chat when nothing
 * is left (plan 4.3 repair, 4.4 time, 6.3 failures). Pure: the panel passes in how to ask an engine and
 * how to gate an answer, so every step can be forced with fake engines in the tests.
 */
const DFAIRun = (() => {
  const Router = typeof DFAIRouter !== 'undefined' ? DFAIRouter : require('./airouter.js');

  // Engine errors the next engine may get past. The rest stop the run: the user stopped it, or the
  // router has its own answer for them (model removed, GPU lost, out of memory, unreadable twice).
  const PASS_ON = ['timeout', 'too-big', 'not-supported', 'failed', 'absent', 'unavailable', 'not-ready', 'network', 'needs-click'];

  // Tokens a second from what an engine reports, or null when it cannot be told.
  function speedOf(res) {
    if (res.speed > 0) return res.speed;
    return res.tokens > 0 && res.genMs > 0 ? res.tokens / (res.genMs / 1000) : null;
  }

  /*
   * o: {
   *   task, engines: router order, ask(engine, task, { signal, onView, repair }) -> engine result,
   *   gate(answer, task) -> gate result, failedChecks(result, task) -> check ids that failed,
   *   recheck() -> engine order after Chrome removed its model, runnable(engine) -> boolean,
   *   env (for the router's failure rules), signal, now, onEvent(event), limits (ms per engine)
   * }
   * An engine result is { task, answer, error, detail, raw, ms, masked, trimmed, tokens, genMs } as
   * DFAIEngine.ask returns it. Resolves to { engine, answer, result, res, rounds, path, slow, error,
   * message }; never throws for an engine's sake.
   */
  async function run(o) {
    const now = o.now || Date.now;
    const onEvent = o.onEvent || (() => {});
    const limits = o.limits || Router.ANSWER_LIMIT_MS;
    const runnable = o.runnable || (() => true);
    const env = o.env || {};
    const t0 = now();
    const tried = [];
    const path = [];
    let order = (o.engines || []).filter(runnable);
    let engine = order[0] || null;
    let blocked = null; // the last blocked answer, for Developer Strictness
    let lastError = null;

    const done = (x) => ({ engine: null, answer: null, result: null, res: null, rounds: 0, path, slow: null, error: null, message: null, ms: now() - t0, ...x });

    // One ask with the engine's time limit. A stop from the user wins over the limit.
    async function askOnce(id, task, repair) {
      const ctrl = new AbortController();
      let late = false;
      const stop = () => ctrl.abort();
      if (o.signal) {
        if (o.signal.aborted) return { task, error: 'stopped' };
        o.signal.addEventListener('abort', stop, { once: true });
      }
      const timer = setTimeout(() => {
        late = true;
        ctrl.abort();
      }, limits[id] || 60000);
      try {
        const res = await o.ask(id, task, { signal: ctrl.signal, repair, onView: (view) => onEvent({ type: 'view', engine: id, view }) });
        // The engine's own words for these are only the abort ("AbortError"); the card says it plainly.
        if (o.signal && o.signal.aborted) return { ...res, error: 'stopped', detail: null };
        if (late) return { ...res, error: 'timeout', answer: null, detail: null };
        return res;
      } catch (e) {
        return { task, error: o.signal && o.signal.aborted ? 'stopped' : late ? 'timeout' : 'failed', detail: e && e.message };
      } finally {
        clearTimeout(timer);
        if (o.signal) o.signal.removeEventListener('abort', stop);
      }
    }

    // Everything one engine does for this task: candidates, repairs, and the retry of an unreadable
    // reply. Returns { ok }, { blocked }, or { fail, res }.
    async function tryEngine(id) {
      const start = now();
      let round = 0;
      let lastIds = [];
      let unreadable = 0;
      let current = null;
      for (;;) {
        const n = round === 0 ? Router.bestOf(id, o.task) : 1;
        for (let k = 0; k < n; k++) {
          onEvent({ type: 'asking', engine: id, round, candidate: k + 1, of: n });
          const repair = round > 0 ? { answer: current.res.answer, problems: current.result.reasons } : null;
          const res = await askOnce(id, o.task, repair);
          if (res.error === 'failed' && !res.answer && res.raw != null) {
            // The engine answered, but not in the JSON shape: once more, then the router's rule.
            if (++unreadable >= 2) return { fail: 'invalid-twice', res };
            k--;
            continue;
          }
          if (res.error || !res.answer) return { fail: res.error || 'failed', res };
          const result = o.gate(res.answer, res.task);
          current = { res, result };
          if (result.verdict !== 'blocked') return { ok: current, rounds: round };
        }
        const ids = o.failedChecks(current.result, current.res.task);
        const next = Router.afterBlocked({ engine: id, round, elapsedMs: now() - start, reasons: ids, lastReasons: lastIds });
        onEvent({ type: 'blocked', engine: id, round, checks: ids, next });
        if (next !== 'repair') return { blocked: current, rounds: round };
        lastIds = ids;
        round++;
      }
    }

    while (engine) {
      tried.push(engine);
      const r = await tryEngine(engine);
      if (r.ok) {
        path.push({ engine, outcome: r.ok.result.verdict, rounds: r.rounds });
        const speed = speedOf(r.ok.res);
        const slow = speed != null && speed < Router.MIN_SPEED ? { speed, ...Router.onFailure('slow', { engine, env, feature: o.task.feature }) } : null;
        return done({ engine, answer: r.ok.res.answer, result: r.ok.result, res: r.ok.res, rounds: r.rounds, slow });
      }
      let to;
      let why;
      if (r.blocked) {
        blocked = { engine, ...r.blocked };
        path.push({ engine, outcome: 'blocked', rounds: r.rounds });
        why = 'blocked';
        to = Router.next(order, engine);
      } else {
        const kind = r.fail;
        lastError = { kind, detail: r.res && r.res.detail };
        path.push({ engine, outcome: kind });
        if (kind === 'stopped') return done({ error: 'stopped', ...(blocked ? keep(blocked) : {}) });
        if (kind === 'model-removed') {
          // Re-check what is there now, and go on with what has not been tried yet.
          order = ((o.recheck ? await o.recheck() : null) || []).filter(runnable);
          onEvent({ type: 'recheck', engines: order });
          to = order.find((x) => !tried.includes(x)) || null;
          why = kind;
        } else if (kind === 'gpu-lost' || kind === 'out-of-memory' || kind === 'invalid-twice') {
          const a = Router.onFailure(kind, { engine, env, feature: o.task.feature });
          if (a.action === 'use' && runnable(a.engine) && !tried.includes(a.engine)) to = a.engine;
          else return done({ error: kind, message: a.message || null, ...(blocked ? keep(blocked) : {}) });
          why = kind;
        } else if (PASS_ON.includes(kind)) {
          to = Router.next(order, engine);
          why = kind;
        } else return done({ error: kind, ...(blocked ? keep(blocked) : {}) });
      }
      while (to && tried.includes(to)) to = Router.next(order, to);
      if (to) onEvent({ type: 'escalate', from: engine, to, why });
      engine = to;
    }
    // Nothing answered: the blocked answer (if any) for Developer Strictness, else the last error.
    if (blocked) return done(keep(blocked));
    return done(lastError ? { error: lastError.kind, detail: lastError.detail } : { error: 'no-engine' });
  }

  const keep = (b) => ({ engine: b.engine, answer: b.res.answer, result: b.result, res: b.res, rounds: b.rounds || 0 });

  return { run, speedOf, PASS_ON };
})();
if (typeof module !== 'undefined') module.exports = DFAIRun;
