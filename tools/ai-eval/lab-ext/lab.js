// Browser side of the release gate. Builds test DOM with createElement and constructable style
// sheets only, so it runs under DevForge's Trusted Types policy unchanged.
const lab = (() => {
  const host = document.getElementById('lab');
  const NAMED = { 'rgb(255, 0, 0)': 'red', 'rgb(0, 0, 255)': 'blue', 'rgb(0, 128, 0)': 'green', 'rgb(128, 0, 128)': 'purple', 'rgb(255, 165, 0)': 'orange', 'rgb(0, 128, 128)': 'teal' };

  function mount(css, build) {
    const box = document.createElement('div');
    host.append(box);
    const root = box.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    const target = build(root);
    return { box, root, target };
  }
  function buildDom(spec, parent, found) {
    const el = document.createElement(spec.tag);
    for (const [k, v] of Object.entries(spec.attrs || {})) el.setAttribute(k, v);
    if (spec.text) el.textContent = spec.text;
    for (const child of spec.children || []) buildDom(child, el, found);
    if (spec.target) found.el = el;
    parent.append(el);
    return el;
  }

  // The colour the browser computes for each CSS case, read the way DevForge's CSS tab reads it.
  function truths(cases) {
    return cases.filter((c) => c.dom).map((c) => {
      const found = {};
      const m = mount(c.rules.join('\n'), (root) => { buildDom(c.dom, root, found); return found.el; });
      const color = NAMED[getComputedStyle(m.target).color] || getComputedStyle(m.target).color;
      m.box.remove();
      return { id: c.id, stored: c.truth.color, measured: color };
    });
  }

  // The preview checks are DevForge's own (lib/aipreview.js), run here on the lab page.
  const preview = (kind, decls) => DFAIPreview.check(kind, decls, host).pass;
  function snippets() {
    const out = [];
    for (const [kind, decls] of Object.entries(DFAISnippets.VETTED)) out.push({ kind, variant: 'vetted', pass: preview(kind, decls) });
    for (const [kind, list] of Object.entries(DFAISnippets.BROKEN)) list.forEach((decls, i) => out.push({ kind, variant: 'broken-' + (i + 1), pass: preview(kind, decls) }));
    return out;
  }
  const cssSupports = (p, v) => CSS.supports(p, v);

  // Runs the gate in the browser (where CSS.supports exists) and times it.
  function gate(cases, answers, tabNames) {
    const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
    const t0 = performance.now();
    const results = answers.map((a) => {
      // Gate against what the model was asked: the engine may have left optional parts out to fit.
      const c = a.task || byId[a.id];
      const ans = a.answer;
      const r = ans ? DFAIGate.check(ans, c, { tabNames, cssSupports }) : { verdict: 'blocked', reasons: ['no parsable answer'], claims: [] };
      return { id: a.id, verdict: r.verdict, reasons: r.reasons, correct: ans ? DFAIGate.grade(ans, c, { tabNames }) : false };
    });
    return { results, msPerAnswer: (performance.now() - t0) / Math.max(1, answers.length) };
  }
  function factsCards(cases, tabNames) {
    const t0 = performance.now();
    const cards = cases.map((c) => ({ id: c.id, answer: DFAIGate.factsCard(c) }));
    const ms = (performance.now() - t0) / cases.length;
    return { cards, ms };
  }
  // Chrome's model through DevForge's own engine. native says whether LanguageModel is the browser's
  // own: a stand-in injected into the page is a plain object and can never clear a release.
  async function chromeAI() {
    const s = await DFAIEngine.state();
    const LM = self.LanguageModel;
    const native = typeof LM === 'function' && /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(LM.availability));
    return { state: s.state === 'error' ? 'error: ' + s.message : s.state, native };
  }
  // firstMs: when the answer card would first show part of the answer, by the same mid-stream checks
  // and the default Strictness. 0 when nothing passed before the end.
  async function ask(c, tabNames = []) {
    const t0 = performance.now();
    let firstMs = 0;
    const onView = (view) => {
      if (firstMs) return;
      const p = DFAIReport.partial(view, c, { tabNames, cssSupports });
      if (p && DFAIReport.shown(p.verdict, 'balanced') === 'answer') firstMs = Math.round(performance.now() - t0);
    };
    const r = await DFAIEngine.ask(c, { onView });
    return { id: c.id, answer: r.answer || null, ms: r.ms || 0, firstMs, tokens: 0, raw: r.raw || '', error: r.error || null, detail: r.detail || null, ...(r.trimmed ? { task: r.task } : {}) };
  }
  // The first answer after Chrome starts also loads the model into memory (28.7 s against about 6 s
  // in the release run of 2026-12-24). One answer before the timed ones takes that out of the budget,
  // as Lite's model load is; the run reports how long it took.
  async function warm(c) {
    const t0 = performance.now();
    const r = await DFAIEngine.ask(c);
    return { ms: Math.round(performance.now() - t0), error: r.error || null };
  }

  // A download has to start from a click, so the page offers one when Chrome can fetch the model.
  async function showState() {
    const status = document.getElementById('status');
    const button = document.getElementById('download');
    const { state } = await chromeAI();
    status.textContent = 'Chrome built-in AI: ' + state;
    button.hidden = state !== 'downloadable' && state !== 'downloading';
    button.onclick = async () => {
      button.disabled = true;
      const r = await DFAIEngine.download((p) => (status.textContent = "Downloading Chrome's model: " + Math.round(100 * p) + '%'));
      button.disabled = false;
      if (r.error) status.textContent = 'Download stopped: ' + DFAIEngine.MESSAGES[r.error];
      else showState();
    };
  }
  showState();

  return { truths, snippets, gate, factsCards, chromeAI, ask, warm, run: self.LAB_RUN, ready: true };
})();
window.lab = lab;
