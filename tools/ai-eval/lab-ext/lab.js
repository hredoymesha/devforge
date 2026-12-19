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
      const c = byId[a.id];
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
  async function chromeAI() {
    if (!('LanguageModel' in self)) return 'absent';
    try { return await LanguageModel.availability({ expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }); } catch (e) { return 'error: ' + e.message; }
  }
  return { truths, snippets, gate, factsCards, chromeAI, ready: true };
})();
window.lab = lab;
