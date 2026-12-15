/*
 * Page Compare: two snapshots of a page (the same page at two moments, or two addresses), and what
 * differs between them. A snapshot is what agent/pagesnap.js reads, plus the page's tokens and its
 * load timings; compare() turns two of them into plain data with a Markdown and a JSON form.
 *
 * Pure functions, no extension APIs, testable in Node.
 */
const DFPageCompare = (() => {
  const LIST_LIMIT = 30;
  const TOKEN_KINDS = [
    ['colors', 'Colours'],
    ['families', 'Font families'],
    ['sizes', 'Font sizes'],
    ['weights', 'Font weights'],
    ['lineHeights', 'Line heights'],
    ['spacing', 'Spacing'],
    ['radii', 'Corner radii'],
    ['shadows', 'Shadows'],
  ];
  // [key, label, unit]. Lower is better for all of them, except the last two, which only say what
  // changed: a longer page or more elements is neither better nor worse.
  const METRICS = [
    ['ttfb', 'Server response (TTFB)', 'ms'],
    ['fcp', 'First Contentful Paint', 'ms'],
    ['lcp', 'Largest Contentful Paint', 'ms'],
    ['cls', 'Layout shift (CLS)', ''],
    ['domContentLoaded', 'DOM ready', 'ms'],
    ['load', 'Load event', 'ms'],
    ['tbt', 'Blocking time from long tasks', 'ms'],
    ['requests', 'Requests', ''],
    ['transfer', 'Data over the network', 'bytes'],
    ['elements', 'Elements', ''],
    ['pageHeight', 'Page height', 'px'],
  ];

  /* ---------- building a snapshot ---------- */

  const values = (list) => (Array.isArray(list) ? list.map((x) => String(x.value)) : []);

  // The tokens the Tokens tab reads, as plain lists of values.
  function tokensOf(t) {
    if (!t) return null;
    const ty = t.typography || {};
    const vars = {};
    for (const v of t.variables || []) vars[v.name] = v.resolved;
    return {
      colors: values(t.colors),
      families: values(ty.families),
      sizes: values(ty.sizes),
      weights: values(ty.weights),
      lineHeights: values(ty.lineHeights),
      spacing: values(t.spacing),
      radii: values(t.radii),
      shadows: values(t.shadows),
      variables: vars,
    };
  }

  // The numbers Page Compare shows from the Perf tab's readings and the page snapshot.
  function perfOf(v, page) {
    const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
    const nav = (v && v.nav) || {};
    const res = (page && page.resources) || {};
    return {
      ttfb: num(v && v.ttfb && v.ttfb.value),
      fcp: num(v && v.fcp && v.fcp.value),
      lcp: num(v && v.lcp && v.lcp.value),
      cls: num(v && v.cls && v.cls.value),
      domContentLoaded: num(nav.domContentLoaded) || null,
      load: num(nav.load) || null,
      tbt: num(v && v.longTasks && v.longTasks.tbt),
      requests: num(res.count) == null ? null : res.count + 1,
      transfer: num(res.transfer) == null ? null : res.transfer + (num(nav.transferSize) || 0),
      elements: num(page && page.dom && page.dom.elements),
      pageHeight: num(page && page.pageHeight),
    };
  }

  /* ---------- comparing ---------- */

  // Items in b that are not in a, and the other way round. Repeats count: two equal paragraphs
  // where there was one is one added.
  function listDiff(a, b) {
    const count = (list) => {
      const m = new Map();
      for (const x of list || []) m.set(x, (m.get(x) || 0) + 1);
      return m;
    };
    const ca = count(a);
    const cb = count(b);
    const added = [];
    const removed = [];
    for (const [k, n] of cb) for (let i = ca.get(k) || 0; i < n; i++) added.push(k);
    for (const [k, n] of ca) for (let i = cb.get(k) || 0; i < n; i++) removed.push(k);
    return { added, removed };
  }

  const changed = (field, a, b) => (a === b ? null : { field, a, b });

  // The same address, apart from the #part.
  function samePage(a, b) {
    try {
      const ua = new URL(a);
      const ub = new URL(b);
      ua.hash = '';
      ub.hash = '';
      return ua.href === ub.href;
    } catch (_) {
      return a === b;
    }
  }

  function comparePage(a, b) {
    const out = [
      changed('Address', a.url, b.url),
      changed('Title', a.title, b.title),
      changed('Language', a.lang, b.lang),
      changed('Window size', a.viewport && a.viewport.width + '×' + a.viewport.height, b.viewport && b.viewport.width + '×' + b.viewport.height),
    ];
    const ma = a.meta || {};
    const mb = b.meta || {};
    const META = { description: 'Meta description', robots: 'Meta robots', viewport: 'Meta viewport', canonical: 'Canonical address', ogTitle: 'og:title', ogImage: 'og:image', charset: 'Character set' };
    for (const [k, name] of Object.entries(META)) out.push(changed(name, ma[k] || '', mb[k] || ''));
    return out.filter(Boolean);
  }

  function compareDom(a, b) {
    const da = a.dom || {};
    const db = b.dom || {};
    const tags = [];
    const names = new Set([...Object.keys(da.tags || {}), ...Object.keys(db.tags || {})]);
    for (const t of [...names].sort()) {
      const x = (da.tags || {})[t] || 0;
      const y = (db.tags || {})[t] || 0;
      if (x !== y) tags.push({ tag: t, a: x, b: y });
    }
    const h = (list) => (list || []).map((x) => 'h' + x.level + ' ' + x.text);
    const items = (l) => (l && l.list) || [];
    const counts = [
      changed('Elements', da.elements, db.elements),
      changed('Forms', da.forms, db.forms),
      changed('Form fields', da.fields, db.fields),
      changed('Inline scripts', da.inlineScripts, db.inlineScripts),
    ].filter(Boolean);
    return {
      counts,
      tags,
      headings: listDiff(h(da.headings), h(db.headings)),
      text: listDiff(da.text, db.text),
      links: listDiff(items(da.links), items(db.links)),
      images: listDiff(items(da.images), items(db.images)),
      scripts: listDiff(items(da.scripts), items(db.scripts)),
      stylesheets: listDiff(items(da.stylesheets), items(db.stylesheets)),
    };
  }

  function compareStyles(a, b) {
    const ma = new Map((a.styles || []).map((s) => [s.key, s.style || {}]));
    const mb = new Map((b.styles || []).map((s) => [s.key, s.style || {}]));
    const changedList = [];
    for (const [key, sa] of ma) {
      const sb = mb.get(key);
      if (!sb) continue;
      const props = [];
      for (const p of new Set([...Object.keys(sa), ...Object.keys(sb)])) if (sa[p] !== sb[p]) props.push({ prop: p, a: sa[p] == null ? '' : sa[p], b: sb[p] == null ? '' : sb[p] });
      if (props.length) changedList.push({ key, props });
    }
    return {
      compared: [...ma.keys()].filter((k) => mb.has(k)).length,
      changed: changedList,
      onlyA: [...ma.keys()].filter((k) => !mb.has(k)),
      onlyB: [...mb.keys()].filter((k) => !ma.has(k)),
    };
  }

  function compareTokens(ta, tb) {
    if (!ta || !tb) return null;
    const out = {};
    for (const [k] of TOKEN_KINDS) out[k] = listDiff([...new Set(ta[k] || [])], [...new Set(tb[k] || [])]);
    const va = ta.variables || {};
    const vb = tb.variables || {};
    out.variables = {
      added: Object.keys(vb).filter((n) => !(n in va)),
      removed: Object.keys(va).filter((n) => !(n in vb)),
      changed: Object.keys(va)
        .filter((n) => n in vb && va[n] !== vb[n])
        .map((n) => ({ name: n, a: va[n], b: vb[n] })),
    };
    return out;
  }

  function comparePerf(pa, pb) {
    if (!pa || !pb) return [];
    return METRICS.map(([key, label, unit]) => {
      const a = pa[key];
      const b = pb[key];
      const delta = a != null && b != null ? Math.round((b - a) * 1000) / 1000 : null;
      // A change of at least 10 % (and more than a rounding step) is worth pointing out.
      const judged = key !== 'elements' && key !== 'pageHeight';
      const notable = judged && delta != null && delta !== 0 && Math.abs(delta) >= Math.abs(a) * 0.1 && Math.abs(delta) >= (unit === 'ms' ? 20 : unit === 'bytes' ? 1024 : key === 'cls' ? 0.01 : 1);
      return { key, label, unit, a: a == null ? null : a, b: b == null ? null : b, delta, notable, worse: notable ? delta > 0 : null };
    });
  }

  const n2 = (d) => d.added.length + d.removed.length;

  function compare(a, b) {
    if (!a || !b) throw new Error('Two snapshots are needed.');
    const page = comparePage(a, b);
    const dom = compareDom(a, b);
    const styles = compareStyles(a, b);
    const tokens = compareTokens(a.tokens, b.tokens);
    const perf = comparePerf(a.perf, b.perf);
    const tokenChanges = tokens ? TOKEN_KINDS.reduce((s, [k]) => s + n2(tokens[k]), 0) + n2(tokens.variables) + tokens.variables.changed.length : 0;
    const summary = {
      page: page.length,
      dom: dom.counts.length + dom.tags.length + n2(dom.headings) + n2(dom.text) + n2(dom.links) + n2(dom.images) + n2(dom.scripts) + n2(dom.stylesheets),
      styles: styles.changed.length + styles.onlyA.length + styles.onlyB.length,
      tokens: tokenChanges,
      perf: perf.filter((m) => m.notable).length,
    };
    summary.total = summary.page + summary.dom + summary.styles + summary.tokens;
    const side = (s) => ({ url: s.url, title: s.title, takenAt: s.takenAt || null, viewport: s.viewport || null, stopped: !!s.stopped });
    return { a: side(a), b: side(b), samePage: samePage(a.url, b.url), summary, page, dom, styles, tokens, perf };
  }

  /* ---------- screenshots ---------- */

  // Two images of the same size as {width, height, data} (RGBA bytes, as canvas ImageData). A pixel
  // counts as changed when its red, green and blue together moved by more than `threshold`.
  // With `mask`, the changed pixels are marked in it (an RGBA array of the same size).
  function pixelDiff(a, b, { threshold = 24, mask = null } = {}) {
    if (!a || !b || a.width !== b.width || a.height !== b.height) return { comparable: false, changed: 0, total: 0, ratio: 0 };
    let n = 0;
    const da = a.data;
    const db = b.data;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
      if (d > threshold) {
        n++;
        if (mask) {
          mask[i] = 255;
          mask[i + 1] = 40;
          mask[i + 2] = 80;
          mask[i + 3] = 255;
        }
      } else if (mask) {
        const g = (da[i] + da[i + 1] + da[i + 2]) / 3;
        mask[i] = mask[i + 1] = mask[i + 2] = g;
        mask[i + 3] = 70;
      }
    }
    const total = a.width * a.height;
    return { comparable: true, changed: n, total, ratio: total ? n / total : 0 };
  }

  /* ---------- Markdown ---------- */

  const code = (s) => '`' + String(s).replace(/`/g, "'").replace(/\s+/g, ' ') + '`';
  // The backslash is escaped first, so text such as a\|b or \d+\. reads the same in the table.
  const cell = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  // Inside a code span a backslash shows as it is, so only the pipe is escaped there.
  const codeCell = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

  function bullets(title, list, fmt = code) {
    if (!list.length) return '';
    const shown = list.slice(0, LIST_LIMIT).map((x) => '- ' + fmt(x));
    if (list.length > LIST_LIMIT) shown.push('- and ' + (list.length - LIST_LIMIT) + ' more');
    return '\n' + title + ' (' + list.length + '):\n\n' + shown.join('\n') + '\n';
  }
  const both = (name, d, fmt) => bullets('Added ' + name, d.added, fmt) + bullets('Removed ' + name, d.removed, fmt);

  function fmtValue(v, unit) {
    if (v == null) return 'not measured';
    if (unit === 'bytes') return v < 1024 ? v + ' B' : (v / 1024).toFixed(1) + ' KB';
    return v + (unit ? ' ' + unit : '');
  }

  function toMarkdown(r, extra = {}) {
    const L = [];
    L.push('# Page Compare', '');
    L.push('- A: ' + code(r.a.url) + (r.a.takenAt ? ', ' + r.a.takenAt : ''));
    L.push('- B: ' + code(r.b.url) + (r.b.takenAt ? ', ' + r.b.takenAt : ''));
    L.push('- ' + (r.samePage ? 'The same page at two moments.' : 'Two different addresses.'));
    L.push('');
    const s = r.summary;
    L.push(
      s.total === 0
        ? 'No differences in the page, its content, styles or tokens.'
        : plural(s.total, 'difference') + ': ' + [plural(s.page, 'in the page details', 'in the page details'), s.dom + ' in the content', s.styles + ' in styles', s.tokens + ' in tokens'].join(', ') + '.'
    );
    if (r.a.stopped || r.b.stopped) L.push('', 'One snapshot stopped early on a very large page, so the content lists are not complete.');
    L.push('');

    if (r.page.length) {
      L.push('## Page', '', '| | A | B |', '|---|---|---|');
      for (const p of r.page) L.push('| ' + cell(p.field) + ' | ' + cell(p.a) + ' | ' + cell(p.b) + ' |');
      L.push('');
    }

    const d = r.dom;
    if (s.dom) {
      L.push('## Content', '');
      if (d.counts.length || d.tags.length) {
        L.push('| | A | B |', '|---|---|---|');
        for (const c of d.counts) L.push('| ' + cell(c.field) + ' | ' + c.a + ' | ' + c.b + ' |');
        for (const t of d.tags.slice(0, LIST_LIMIT)) L.push('| `<' + codeCell(t.tag) + '>` | ' + t.a + ' | ' + t.b + ' |');
        if (d.tags.length > LIST_LIMIT) L.push('| and ' + (d.tags.length - LIST_LIMIT) + ' more tags | | |');
      }
      L.push(both('headings', d.headings) + both('text', d.text, (t) => '"' + String(t).replace(/\s+/g, ' ') + '"') + both('links', d.links) + both('images', d.images) + both('scripts', d.scripts) + both('stylesheets', d.stylesheets));
    }

    const st = r.styles;
    if (s.styles) {
      L.push('## Styles', '', 'Computed styles of ' + plural(st.compared, 'element') + ' found on both sides; ' + st.changed.length + ' changed.', '');
      for (const c of st.changed.slice(0, LIST_LIMIT)) {
        L.push('### ' + code(c.key), '', '| Property | A | B |', '|---|---|---|');
        for (const p of c.props) L.push('| ' + cell(p.prop) + ' | ' + cell(p.a) + ' | ' + cell(p.b) + ' |');
        L.push('');
      }
      if (st.changed.length > LIST_LIMIT) L.push('And ' + plural(st.changed.length - LIST_LIMIT, 'more element') + '.', '');
      L.push(bullets('Only in A', st.onlyA) + bullets('Only in B', st.onlyB));
    }

    if (r.tokens && s.tokens) {
      L.push('## Tokens', '');
      for (const [k, name] of TOKEN_KINDS) L.push(both(name.toLowerCase(), r.tokens[k]));
      const v = r.tokens.variables;
      L.push(bullets('Added CSS variables', v.added) + bullets('Removed CSS variables', v.removed));
      if (v.changed.length) {
        L.push('', '| CSS variable | A | B |', '|---|---|---|');
        for (const c of v.changed.slice(0, LIST_LIMIT)) L.push('| ' + cell(c.name) + ' | ' + cell(c.a) + ' | ' + cell(c.b) + ' |');
        L.push('');
      }
    }

    if (r.perf.length) {
      L.push('## Load and speed', '', 'Timings change a little on every load. A change of 10 % or more is marked.', '', '| | A | B | Change |', '|---|---|---|---|');
      for (const m of r.perf) {
        const ch = m.delta == null ? '' : (m.delta > 0 ? '+' : '') + fmtValue(m.delta, m.unit) + (m.notable ? (m.worse ? ' (worse)' : ' (better)') : '');
        L.push('| ' + m.label + ' | ' + fmtValue(m.a, m.unit) + ' | ' + fmtValue(m.b, m.unit) + ' | ' + ch + ' |');
      }
      L.push('');
    }

    if (extra.screenshot) {
      const sh = extra.screenshot;
      L.push('## Screenshot', '');
      L.push(sh.comparable ? (sh.ratio * 100).toFixed(2) + ' % of the pixels in the visible area changed (' + sh.changed + ' of ' + sh.total + ').' : sh.reason || 'The screenshots were not compared.');
      L.push('');
    }
    return L.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  // A snapshot saved to a file, to compare with a later one. The screenshot is added by the panel
  // after the secrets check has read the text, so a match in the picture data cannot be masked into it.
  const FILE_FORMAT = 'devforge-page-snapshot';
  function snapshotFile(snap) {
    return { format: FILE_FORMAT, version: 1, snapshot: snap };
  }

  // The address for "Open and take B": web addresses only. A bare host gets https:// in front.
  function checkAddress(input) {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) return { error: 'Type the address to open first.' };
    // "localhost:3000" is a host and port, not a scheme; "javascript:" and the like are schemes.
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /^(javascript|data|file|about|blob|mailto|view-source|chrome|chrome-extension|edge|vbscript):/i.test(raw);
    const withScheme = hasScheme ? raw : 'https://' + raw;
    let u;
    try {
      u = new URL(withScheme);
    } catch (_) {
      return { error: 'That is not a web address.' };
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'Only http and https addresses can be opened here.' };
    if (!u.hostname) return { error: 'That is not a web address.' };
    return { url: u.href };
  }

  return { compare, toMarkdown, tokensOf, perfOf, pixelDiff, listDiff, samePage, snapshotFile, checkAddress, FILE_FORMAT, METRICS, TOKEN_KINDS };
})();
if (typeof module !== 'undefined') module.exports = DFPageCompare;
