// A stand-in for Chrome's built-in model (LanguageModel and Summarizer), for the e2e harness only: it is
// injected into the panel page with addInitScript and is never part of the extension. Tests steer it
// through window.__lm and read what the panel asked from window.__lm.log. It behaves the way Chrome's
// documentation describes: a download needs a click (NotAllowedError otherwise), progress comes as
// downloadprogress events with loaded from 0 to 1, and promptStreaming() yields separate chunks.
function installFakeLM() {
  const lm = (window.__lm = {
    state: 'available',
    reply: [],
    replies: [],
    chunkMs: 5,
    contextWindow: 4000,
    oldNames: false,
    failAfter: null, // { chunks, name, removeModel }
    createError: null,
    summary: 'Two headings changed.',
    summaryState: 'available',
    log: { availability: [], create: [], prompts: [], clones: 0, destroyed: 0, pulled: 0, cancelled: 0, summarize: [] },
  });
  const fail = (name, msg) => new DOMException(msg || name, name);
  // tokenScale: fewer tokens per character, to make the panel measure slow writing in a short test.
  const usage = (text) => Math.ceil((String(text).length / 4) * (lm.tokenScale || 1));

  function session(opts) {
    const s = {
      destroyed: false,
      clone: async (o = {}) => {
        if (o.signal && o.signal.aborted) throw fail('AbortError');
        lm.log.clones++;
        return session(opts);
      },
      destroy: () => {
        if (!s.destroyed) lm.log.destroyed++;
        s.destroyed = true;
      },
      promptStreaming: (text, o = {}) => {
        if (usage(text) > lm.contextWindow) throw fail('QuotaExceededError', 'The input is too large.');
        lm.log.prompts.push({ text, constraint: o.responseConstraint, constraintIsObject: typeof o.responseConstraint === 'object' });
        // replies: one reply per prompt, in order (a first answer, then its repair); reply after that.
        const chunks = (lm.replies && lm.replies.length ? lm.replies.shift() : lm.reply).slice();
        const f = lm.failAfter;
        let i = 0;
        return new ReadableStream({
          async pull(ctl) {
            await new Promise((r) => setTimeout(r, lm.chunkMs));
            if (o.signal && o.signal.aborted) return ctl.error(fail('AbortError'));
            if (f && i === f.chunks) {
              if (f.removeModel) lm.state = 'unavailable';
              return ctl.error(fail(f.name || 'UnknownError', 'The model stopped.'));
            }
            if (i >= chunks.length) return ctl.close();
            lm.log.pulled++;
            ctl.enqueue(chunks[i++]);
          },
          cancel: () => {
            lm.log.cancelled++;
          },
        });
      },
    };
    if (lm.oldNames) {
      s.inputQuota = lm.contextWindow;
      s.inputUsage = 0;
      s.measureInputUsage = async (t) => usage(t);
    } else {
      s.contextWindow = lm.contextWindow;
      s.contextUsage = 0;
      s.measureContextUsage = async (t) => usage(t);
    }
    return s;
  }

  window.LanguageModel = {
    availability: async (opts) => {
      lm.log.availability.push(JSON.stringify(opts));
      // availabilityMs: answer late, as a busy Chrome can.
      const state = lm.state;
      if (lm.availabilityMs) await new Promise((r) => setTimeout(r, lm.availabilityMs));
      return state;
    },
    create: async (opts = {}) => {
      lm.log.create.push(JSON.stringify({ ...opts, monitor: !!opts.monitor }));
      if (lm.createError) throw fail(lm.createError);
      if (lm.state === 'unavailable') throw fail('NotSupportedError');
      if (lm.state === 'downloadable' || lm.state === 'downloading') {
        if (!navigator.userActivation.isActive) throw fail('NotAllowedError', 'Requires a user gesture when availability is "downloadable" or "downloading".');
        const m = new EventTarget();
        if (opts.monitor) opts.monitor(m);
        for (const loaded of [0, 0.5, 1]) {
          await new Promise((r) => setTimeout(r, 5));
          m.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
        }
        lm.state = 'available';
      }
      return session(opts);
    },
  };
  window.Summarizer = {
    availability: async (opts) => {
      lm.log.summarize.push('availability ' + JSON.stringify(opts));
      return lm.summaryState;
    },
    create: async (opts) => {
      lm.log.summarize.push('create ' + JSON.stringify(opts));
      return { summarize: async (text) => (lm.log.summarize.push('text ' + text), lm.summary), destroy: () => lm.log.summarize.push('destroy') };
    },
  };
}

module.exports = { installFakeLM };
