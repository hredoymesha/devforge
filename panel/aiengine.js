/*
 * Engine A: Chrome's built-in model, through the Prompt API (LanguageModel) and the Summarizer API.
 * Feature detection only; nothing here runs unless the browser has the API. A download starts only from
 * a click (download()). One session is primed with the standing instructions and cloned for each task,
 * so every task starts from the same place and its tokens are given back when the clone is destroyed.
 * The answer streams through DFAIStream; the caller gates it against the task returned with it, which
 * may have been trimmed to fit the model's context.
 */
const DFAIEngine = (() => {
  // The same options go to availability() and create(), as the API asks.
  const OPTS = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };
  const SUMMARY = { type: 'key-points', format: 'plain-text', length: 'short', expectedInputLanguages: ['en'], outputLanguage: 'en' };

  // What the panel can say for each way a task ends without an answer.
  const MESSAGES = {
    absent: 'This browser has no built-in AI.',
    unavailable: "Chrome's built-in AI is not available on this computer.",
    'not-ready': "Chrome's built-in AI is not downloaded yet.",
    'needs-click': 'The model download has to start from a click.',
    network: 'The model download stopped: no network connection.',
    'not-supported': "Chrome's built-in AI does not support this request.",
    'too-big': 'The page data is too large for the model, even with the optional parts left out.',
    stopped: 'Stopped.',
    'model-removed': 'Chrome removed its model. Check the AI status again.',
    failed: 'The model stopped with an error.',
    timeout: 'The model took too long, so DevForge stopped it.',
    'invalid-twice': 'The model could not produce a checked answer.',
    'gpu-lost': 'The graphics card stopped working for the model.',
    'out-of-memory': 'The model ran out of memory.',
  };

  // The prompt form for this engine (DFAITasks.prompt): Chrome AI gets the brief one.
  const FORM = { engine: 'chrome' };
  const api = () => (typeof self !== 'undefined' && self.LanguageModel) || null;
  const summarizerApi = () => (typeof self !== 'undefined' && self.Summarizer) || null;
  let primed = null;

  function kindOf(e) {
    switch (e && e.name) {
      case 'AbortError':
        return 'stopped';
      case 'QuotaExceededError':
        return 'too-big';
      case 'NotAllowedError':
        return 'needs-click';
      case 'NetworkError':
        return 'network';
      case 'NotSupportedError':
        return 'not-supported';
      default:
        return 'failed';
    }
  }

  // 'absent', 'unavailable', 'downloadable', 'downloading' or 'available'; 'error' with a message.
  async function state() {
    const LM = api();
    if (!LM) return { state: 'absent' };
    try {
      return { state: await LM.availability(OPTS) };
    } catch (e) {
      return { state: 'error', message: e.message };
    }
  }

  const createOpts = (monitor) => ({ ...OPTS, initialPrompts: [{ role: 'system', content: DFAITasks.system() }], ...(monitor ? { monitor } : {}) });

  /*
   * Starts or finishes the model download. Call it only from a click handler: Chrome refuses a download
   * without one. onProgress gets a number from 0 to 1. Returns { ok } or { error }.
   */
  async function download(onProgress) {
    const LM = api();
    if (!LM) return { error: 'absent' };
    try {
      const session = await LM.create(
        createOpts((m) => {
          m.addEventListener('downloadprogress', (e) => onProgress && onProgress(Math.max(0, Math.min(1, Number(e.loaded) || 0))));
        })
      );
      reset();
      primed = Promise.resolve(session);
      return { ok: true };
    } catch (e) {
      return { error: kindOf(e) };
    }
  }

  // The primed session; created only when the model is already there, so a task never starts a download.
  async function session() {
    if (primed) return primed;
    const LM = api();
    if (!LM) throw Object.assign(new Error('absent'), { kind: 'absent' });
    const s = await LM.availability(OPTS);
    if (s !== 'available') throw Object.assign(new Error(s), { kind: s === 'unavailable' ? 'unavailable' : 'not-ready' });
    primed = LM.create(createOpts());
    primed.catch(() => (primed = null));
    return primed;
  }

  function reset() {
    const p = primed;
    primed = null;
    if (p) p.then((s) => s.destroy(), () => {});
  }

  // Context size and use. Newer Chrome says contextWindow/contextUsage/measureContextUsage(); extensions on
  // older versions have inputQuota/inputUsage/measureInputUsage().
  const room = (s) => (s.contextWindow ?? s.inputQuota ?? Infinity) - (s.contextUsage ?? s.inputUsage ?? 0);
  async function measure(s, text) {
    if (typeof s.measureContextUsage === 'function') return s.measureContextUsage(text);
    if (typeof s.measureInputUsage === 'function') return s.measureInputUsage(text);
    return 0;
  }
  // Leaves out optional parts of the task until its prompt fits; never cuts text.
  async function fit(s, task, promptOf) {
    for (let t = task; t; t = DFAITasks.trim(t)) {
      if ((await measure(s, promptOf(t).text)) <= room(s)) return t;
    }
    return null;
  }

  // The chunks of a ReadableStream. Chrome before 124 cannot for-await one, so read it directly.
  async function* chunks(stream) {
    if (typeof stream.getReader !== 'function') return yield* stream;
    const rd = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await rd.read();
        if (done) return;
        yield value;
      }
    } finally {
      rd.cancel().catch(() => {});
    }
  }

  /*
   * Answers one task. opts.onView(view) gets the headline and finished claims as they stream in;
   * opts.signal stops it; opts.repair ({ answer, problems }) asks for a targeted repair of an answer
   * the gate blocked. Resolves to { task, answer, raw, ms, masked, trimmed, tokens, genMs } or
   * { task, error }, where task is what the model was asked (gate the answer against it). tokens and
   * genMs (first chunk to last) give the writing speed. Never throws.
   */
  async function ask(task, opts = {}) {
    const t0 = Date.now();
    let clone = null;
    try {
      const base = await session();
      clone = await base.clone({ signal: opts.signal });
      const promptOf = opts.repair ? (t) => DFAITasks.repair(t, opts.repair.answer, opts.repair.problems, FORM) : (t) => DFAITasks.prompt(t, FORM);
      const sent = await fit(clone, task, promptOf);
      if (!sent) return { task, error: 'too-big' };
      const p = promptOf(sent);
      const reader = DFAIStream.reader();
      const stream = clone.promptStreaming(p.text, { responseConstraint: DFAITasks.schema(sent, FORM), signal: opts.signal });
      let first = null;
      for await (const chunk of chunks(stream)) {
        if (first === null) first = Date.now();
        const view = reader.push(chunk);
        if (opts.onView) opts.onView(view);
        if (view.tooLong) break;
      }
      const end = reader.end();
      const genMs = first === null ? 0 : Date.now() - first;
      const tokens = await measure(clone, reader.text()).catch(() => 0);
      return { task: sent, answer: end.answer, error: end.error ? 'failed' : null, detail: end.error, raw: reader.text(), ms: Date.now() - t0, masked: p.masked, trimmed: sent !== task, tokens, genMs };
    } catch (e) {
      if (e && e.kind) return { task, error: e.kind };
      let kind = kindOf(e);
      // An error mid-task with the model gone means Chrome removed it: start again from the status.
      if (kind === 'failed') {
        const now = await state();
        if (now.state !== 'available') {
          reset();
          kind = 'model-removed';
        }
      }
      return { task, error: kind, detail: e && e.message };
    } finally {
      if (clone) clone.destroy();
    }
  }

  // Key points of a longer text, for the Compare summary. null when the Summarizer is not there or not
  // downloaded; this never starts a download either.
  async function summarize(text, opts = {}) {
    const S = summarizerApi();
    if (!S) return null;
    try {
      if ((await S.availability(SUMMARY)) !== 'available') return null;
      const s = await S.create(SUMMARY);
      try {
        return await s.summarize(String(text), { signal: opts.signal });
      } finally {
        s.destroy();
      }
    } catch (_) {
      return null;
    }
  }

  return { OPTS, FORM, SUMMARY, MESSAGES, state, download, ask, summarize, reset };
})();
