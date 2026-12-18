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

  const body = (decls) => decls.map(([p, v]) => `${p}: ${v};`).join(' ');
  // Apply declarations to a copy and measure whether they do the job.
  const PREVIEW = {
    center(decls) {
      const m = mount(`.box { width: 300px; height: 200px; ${body(decls)} } .child { width: 50px; height: 40px; }`, (root) => {
        const b = document.createElement('div'); b.className = 'box';
        const c = document.createElement('div'); c.className = 'child';
        b.append(c); root.append(b); return [b, c];
      });
      const [b, c] = m.target.map((e) => e.getBoundingClientRect());
      const ok = Math.abs(c.left + c.width / 2 - (b.left + b.width / 2)) < 1 && Math.abs(c.top + c.height / 2 - (b.top + b.height / 2)) < 1;
      m.box.remove(); return ok;
    },
    sticky(decls) {
      const m = mount(`.scroller { height: 100px; overflow: auto; } .header { height: 20px; ${body(decls)} } .filler { height: 1000px; }`, (root) => {
        const s = document.createElement('div'); s.className = 'scroller';
        const h = document.createElement('div'); h.className = 'header';
        const f = document.createElement('div'); f.className = 'filler';
        s.append(h, f); root.append(s); s.scrollTop = 300; return [s, h];
      });
      const [s, h] = m.target;
      const ok = getComputedStyle(h).position === 'sticky' && Math.abs(h.getBoundingClientRect().top - s.getBoundingClientRect().top) < 1;
      m.box.remove(); return ok;
    },
    srOnly(decls) {
      const m = mount(`.sr-only { ${body(decls)} }`, (root) => { const e = document.createElement('span'); e.className = 'sr-only'; e.textContent = 'Close'; root.append(e); return e; });
      const cs = getComputedStyle(m.target), r = m.target.getBoundingClientRect();
      const ok = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width <= 1 && r.height <= 1;
      m.box.remove(); return ok;
    },
    ellipsis(decls) {
      const m = mount(`.title { width: 120px; font: 16px monospace; ${body(decls)} }`, (root) => { const e = document.createElement('div'); e.className = 'title'; e.textContent = 'A very long product title that cannot fit'; root.append(e); return e; });
      const cs = getComputedStyle(m.target);
      const ok = cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap' && cs.overflowX === 'hidden' && m.target.scrollWidth > m.target.clientWidth && m.target.getBoundingClientRect().height < 30;
      m.box.remove(); return ok;
    },
    grid3(decls) {
      const m = mount(`.grid { width: 332px; ${body(decls)} } .grid > div { height: 10px; }`, (root) => {
        const g = document.createElement('div'); g.className = 'grid';
        for (let i = 0; i < 6; i++) g.append(document.createElement('div'));
        root.append(g); return g;
      });
      const xs = [...m.target.children].map((e) => Math.round(e.getBoundingClientRect().left));
      const widths = [...m.target.children].map((e) => Math.round(e.getBoundingClientRect().width));
      const ok = new Set(xs).size === 3 && widths.every((w) => w === 100) && xs[1] - xs[0] === 116;
      m.box.remove(); return ok;
    },
  };
  function snippets() {
    const out = [];
    for (const [kind, decls] of Object.entries(DFAISnippets.VETTED)) out.push({ kind, variant: 'vetted', pass: PREVIEW[kind](decls) });
    for (const [kind, list] of Object.entries(DFAISnippets.BROKEN)) list.forEach((decls, i) => out.push({ kind, variant: 'broken-' + (i + 1), pass: PREVIEW[kind](decls) }));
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
