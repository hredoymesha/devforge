/*
 * Tries CSS on test elements and measures whether it does the job: is the child centred, does the
 * header stay at the top while its box scrolls, is the screen-reader text still there but invisible.
 * Runs in the panel (and in the release check's lab page) inside a shadow root that is removed right
 * after, never in the page. Only the jobs DevForge has a vetted snippet for can be checked; any other
 * CSS gets no preview verdict.
 */
const DFAIPreview = (() => {
  // A declaration that could load something or break out of its value is refused before it is applied.
  const PROP_OK = /^-?[a-z][a-z0-9-]*$/;
  const VALUE_BAD = /url\s*\(|image-set\s*\(|-webkit-image-set\s*\(|image\s*\(|cross-fade\s*\(|element\s*\(|src\s*\(|@import|expression\s*\(|[;{}<>\\]/i;
  function refused(decls) {
    if (!Array.isArray(decls) || !decls.length) return 'no declarations';
    for (const d of decls) {
      if (!Array.isArray(d) || d.length !== 2) return 'a declaration is not a [property, value] pair';
      const [p, v] = d.map((x) => String(x == null ? '' : x).trim());
      if (!PROP_OK.test(p)) return `"${p.slice(0, 40)}" is not a property name`;
      if (!v || v.length > 200 || VALUE_BAD.test(v)) return `the value of ${p} is not allowed in a preview`;
    }
    return null;
  }

  function mount(host, css, build) {
    const box = host.ownerDocument.createElement('div');
    // Off screen, out of the reading order, and not visibility:hidden (the screen-reader check needs
    // visible text).
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;height:1000px;overflow:hidden;pointer-events:none';
    host.append(box);
    const root = box.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    const el = (tag, cls, parent) => {
      const e = host.ownerDocument.createElement(tag);
      if (cls) e.className = cls;
      (parent || root).append(e);
      return e;
    };
    try {
      return build(el);
    } finally {
      box.remove();
    }
  }
  // The declarations go through setProperty on the test element, so nothing in them can become a rule.
  const apply = (e, decls) => {
    for (const [p, v] of decls) {
      const value = String(v).trim();
      const important = /!\s*important$/i.test(value);
      e.style.setProperty(String(p).trim(), value.replace(/!\s*important$/i, '').trim(), important ? 'important' : '');
    }
  };
  const near = (a, b) => Math.abs(a - b) < 1;

  const CHECKS = {
    center: (host, decls) =>
      mount(host, '.box { width: 300px; height: 200px; } .child { width: 50px; height: 40px; }', (el) => {
        const b = el('div', 'box');
        const c = el('div', 'child', b);
        apply(b, decls);
        const [rb, rc] = [b, c].map((x) => x.getBoundingClientRect());
        const dx = rc.left + rc.width / 2 - (rb.left + rb.width / 2);
        const dy = rc.top + rc.height / 2 - (rb.top + rb.height / 2);
        return { pass: near(dx, 0) && near(dy, 0), measured: `child centre is ${Math.round(dx)} px across and ${Math.round(dy)} px down from the box centre` };
      }),
    sticky: (host, decls) =>
      mount(host, '.scroller { height: 100px; overflow: auto; } .header { height: 20px; } .filler { height: 1000px; }', (el) => {
        const s = el('div', 'scroller');
        const h = el('div', 'header', s);
        el('div', 'filler', s);
        apply(h, decls);
        s.scrollTop = 300;
        const gap = h.getBoundingClientRect().top - s.getBoundingClientRect().top;
        const pos = getComputedStyle(h).position;
        return { pass: pos === 'sticky' && near(gap, 0), measured: `after scrolling 300 px the header is ${Math.round(gap)} px from the top of its box (position: ${pos})` };
      }),
    srOnly: (host, decls) =>
      mount(host, '', (el) => {
        const e = el('span', '');
        e.textContent = 'Close';
        apply(e, decls);
        const cs = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        const pass = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width <= 1 && r.height <= 1;
        return { pass, measured: `display ${cs.display}, visibility ${cs.visibility}, ${Math.round(r.width)}×${Math.round(r.height)} px` };
      }),
    ellipsis: (host, decls) =>
      mount(host, '.title { width: 120px; font: 16px monospace; }', (el) => {
        const e = el('div', 'title');
        e.textContent = 'A very long product title that cannot fit';
        apply(e, decls);
        const cs = getComputedStyle(e);
        const oneLine = e.getBoundingClientRect().height < 30;
        const pass = cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap' && cs.overflowX === 'hidden' && e.scrollWidth > e.clientWidth && oneLine;
        return { pass, measured: `text-overflow ${cs.textOverflow}, white-space ${cs.whiteSpace}, overflow ${cs.overflowX}, ${oneLine ? 'one line' : 'wraps'}` };
      }),
    grid3: (host, decls) =>
      mount(host, '.grid { width: 332px; } .grid > div { height: 10px; }', (el) => {
        const g = el('div', 'grid');
        for (let i = 0; i < 6; i++) el('div', '', g);
        apply(g, decls);
        const kids = [...g.children].map((e) => e.getBoundingClientRect());
        const xs = kids.map((r) => Math.round(r.left));
        const widths = kids.map((r) => Math.round(r.width));
        const cols = new Set(xs).size;
        const pass = cols === 3 && widths.every((w) => w === 100) && xs[1] - xs[0] === 116;
        return { pass, measured: `${cols} columns, item widths ${[...new Set(widths)].join('/')} px` };
      }),
  };
  const KINDS = Object.keys(CHECKS);

  // { kind, pass: true | false | null, measured?, reason? }. null means there is no check for this kind.
  function check(kind, decls, host) {
    if (!CHECKS[kind]) return { kind, pass: null, reason: 'DevForge has no preview check for this job' };
    const why = refused(decls);
    if (why) return { kind, pass: false, reason: why };
    const target = host || (typeof document !== 'undefined' && document.body);
    if (!target) return { kind, pass: null, reason: 'no page to measure in' };
    try {
      return { kind, ...CHECKS[kind](target, decls) };
    } catch (e) {
      return { kind, pass: false, reason: 'the preview failed: ' + e.message };
    }
  }
  return { KINDS, check, refused };
})();
if (typeof module !== 'undefined') module.exports = DFAIPreview;
