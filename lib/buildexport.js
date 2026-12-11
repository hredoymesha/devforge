// Builder's download: the sections on the page as they are now (builderSnapshot), as a plain HTML
// page with one CSS file, and as React, Vue and Web Component code written by lib/gen.js. The CSS
// file is also what "Copy CSS patch" copies. Each section gets its own class (dfb-s1, dfb-s2, ...), so
// two copies of the same section keep their own colours, style values and extra CSS.
const DFBuildExport = (() => {
  const T = typeof DFBuildTree !== 'undefined' ? DFBuildTree : require('./buildtree.js');
  const S = typeof DFSections !== 'undefined' ? DFSections : require('./sections.js');
  const G = typeof DFGen !== 'undefined' ? DFGen : require('./gen.js');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const decls = (o) =>
    Object.entries(o)
      .map(([k, v]) => k + ':' + v)
      .join(';');

  // The rule that sets one section's colours (as placed) and its style panel values.
  function ownRule(snap, n) {
    const style = T.cleanStyle(snap.style);
    for (const k of Object.keys(style)) if (!style[k]) delete style[k];
    return '.dfb.dfb-' + snap.kind + '.dfb-s' + n + '{' + decls({ ...S.VARS, ...S.safeVars(snap.vars), ...style }) + '}';
  }
  const extraCss = (snap, n) => (snap.extraCss ? T.scopeCss(snap.extraCss, snap.kind, null, { copy: true, scope: '.dfb-s' + n }).css : '');
  const kindCss = (kind) => (S.byId(kind) || {}).css || '';
  // The CSS one section needs on its own, for a component file.
  const sectionCss = (snap, n) => [S.BASE, kindCss(snap.kind), ownRule(snap, n), extraCss(snap, n)].filter(Boolean).join('\n') + '\n';

  // Only sections that can be read back and are kinds this version knows.
  function usable(snaps) {
    return (snaps || []).filter((s) => s && typeof s === 'object' && S.byId(s.kind) && (s.mode === 'css' || s.mode === 'tw') && T.toGen(s.tree, s.kind, s.mode));
  }

  // All the CSS the sections on the page need: the shared rules and each kind's rules once, then
  // each section's own rule and extra CSS.
  function cssPatch(snaps, meta = {}) {
    const list = usable(snaps).map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => s.mode === 'css');
    const head = '/* Sections made with DevForge Builder' + (meta.host ? ' on ' + String(meta.host).replace(/\*\//g, '') : '') + '. Add this to the site\'s CSS. */\n';
    if (!list.length) return head + '/* No section with its own CSS: Tailwind sections take their look from the site\'s Tailwind classes. */\n';
    const kinds = [...new Set(list.map(({ s }) => s.kind))];
    const parts = [S.BASE, ...kinds.map(kindCss)];
    for (const { s, n } of list) parts.push(ownRule(s, n), extraCss(s, n));
    return head + parts.filter(Boolean).join('\n') + '\n';
  }

  // Component names from the section names, made unique: Hero, Hero2, CardList.
  function names(list) {
    const seen = new Map();
    return list.map(({ s }) => {
      const base = G.compName(s.name || s.kind);
      const k = (seen.get(base) || 0) + 1;
      seen.set(base, k);
      return k === 1 ? base : base + k;
    });
  }

  function files(snaps, meta = {}) {
    const all = usable(snaps);
    const list = all.map((s, i) => ({ s, n: i + 1, gen: T.toGen(s.tree, s.kind, s.mode, s.mode === 'css' ? 'dfb-s' + (i + 1) : '') }));
    const host = String(meta.host || 'the page');
    const out = [];
    const body = list.map(({ gen }) => G.html(gen, 1)).join('\n');
    const css = cssPatch(all, meta);
    out.push({
      path: 'index.html',
      data: `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${esc('Sections from ' + host)}</title>\n  <link rel="stylesheet" href="styles.css">\n  <style>html,body{margin:0}</style>\n</head>\n<body>\n${body}</body>\n</html>\n`,
    });
    out.push({ path: 'styles.css', data: css });
    const comp = names(list);
    list.forEach(({ s, n, gen }, i) => {
      const rec = { tree: gen, css: s.mode === 'css' ? sectionCss(s, n) : '' };
      // A Tailwind section has no CSS of its own, so it gets no empty CSS file or style block.
      const bare = !rec.css;
      for (const f of G.generate(rec, 'react', comp[i]).files) {
        if (f.path === 'README.md' || (bare && f.path.endsWith('.css'))) continue;
        out.push({ path: 'react/' + f.path, data: bare ? f.data.replace(/^import '\.\/[\w-]+\.css';\n\n?/m, '') : f.data });
      }
      for (const f of G.generate(rec, 'vue', comp[i]).files) out.push({ path: 'vue/' + f.path, data: bare ? f.data.replace(/\n*<style scoped>\s*<\/style>\n?/, '\n') : f.data });
      if (s.mode === 'css') for (const f of G.generate(rec, 'webcomponent', 'dfb-' + s.kind + '-' + n).files) out.push({ path: 'web-components/' + f.path, data: f.data });
    });
    const tw = list.some(({ s }) => s.mode === 'tw');
    const lines = [
      '# Sections from ' + host,
      '',
      'Made with DevForge Builder' + (meta.date ? ' on ' + String(meta.date) : '') + '. ' + list.length + (list.length === 1 ? ' section' : ' sections') + ', in the order they are on the page, with the text, colours and CSS they have there now.',
      '',
      '- `index.html` and `styles.css`: the sections as a plain page. Open `index.html` to see them.',
      "- `styles.css` is also what \"Copy CSS patch\" copies. Add it to the site's CSS, then put a section's HTML (from `index.html`) where it goes.",
      '- `react/`: one component per section, a `.jsx` file with its `.css` file.',
      '- `vue/`: one single-file component (`.vue`) per section, for Vue 3.',
      '- `web-components/`: one custom element per section, with its CSS inside. Add `<script type="module" src="web-components/<name>.js"></script>` to a page, then use the tag named at the end of that file.',
      '',
      'Links and buttons point where they did on the page, and forms send nothing: there are no scripts.',
    ];
    if (tw) lines.push('', "Sections made with Tailwind classes have no CSS of their own: they need the site's Tailwind build. They have no web component, because the classes would not reach inside it.");
    if (meta.left) lines.push('', meta.left + (meta.left === 1 ? ' section was' : ' sections were') + ' left out, because hidden or off the page.');
    out.push({ path: 'README.md', data: lines.join('\n') + '\n' });
    return out;
  }

  return { files, cssPatch, sectionCss };
})();
if (typeof module !== 'undefined') module.exports = DFBuildExport;
