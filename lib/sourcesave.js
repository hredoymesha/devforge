// Files saved from the Sources tab: their names, their folders in a ZIP, and its README. Pure, so a Node test
// can check it.
const DFSave = (() => {
  const Site = typeof DFSite !== 'undefined' ? DFSite : require('./site.js');
  const Mirror = typeof DFMirror !== 'undefined' ? DFMirror : require('./mirror.js');
  const Safe = typeof DFSafe !== 'undefined' ? DFSafe : require('./safe.js');
  const ORIGINALS = 'original-sources';
  const LISTED = 500; // files named in the README

  // The address with the ending its type calls for. A page often has none.
  const typed = (f, type) => (/^(page|frame|html)$/.test(f.kind) && /^text\/html\b/i.test(type || '') && !new URL(f.url).pathname.endsWith('/') ? Mirror.pageFileUrl(f.url) : Mirror.fileUrlFor(f.url, type));
  const inlineName = (f) => f.name.replace(/ \(.*$/, '').toLowerCase().replace(/ /g, '-') + ({ js: '.js', css: '.css', json: '.json' }[f.kind] || '.txt');
  // The last part of the name in the map, which can be longer than the one on screen, and its query.
  function original(f) {
    const [way] = f.path.split('?');
    const last = way.split(/[\\/]/).pop();
    return { file: Site.safeSeg(/^\.*$/.test(last) ? f.name.split('?')[0] : last), query: f.path.slice(way.length) };
  }

  // The name of a file saved by itself. type is what the server says it is.
  function nameOf(f, type, pretty) {
    let name;
    if (f.kind === 'source') name = original(f).file;
    else if (f.inline) name = inlineName(f);
    else {
      const u = new URL(typed(f, type));
      u.search = '';
      name = Site.urlToPath(u.href, new Map()).split('/').pop();
    }
    if (!pretty) return name;
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(0, i) + '.pretty' + name.slice(i) : name + '.pretty';
  }

  // The files in one row of the tree, also the ones that are not drawn.
  const inside = (node) => (node.file ? [node.file] : (node.kids || []).flatMap(inside));
  // How many folders of the full path to leave out, so that the ZIP of a folder starts with that folder.
  const cutOf = (node) => (node.type === 'folder' ? 1 + node.depth : node.type === 'site' || node.type === 'map' ? 1 : 0);

  // got: [{ file, type, data }] -> [{ path, data }], in the same order.
  function pack(got, cut) {
    const used = new Map();
    const tops = new Map(); // the folder of each source map
    const frames = [];
    const place = (f, type) => {
      if (f.kind === 'source') {
        const map = f.id.split(':')[1];
        if (!tops.has(map)) {
          const names = new Set([...tops.values()].map((t) => t.toLowerCase()));
          const own = Site.safeSeg(f.by);
          let top = own;
          for (let n = 2; names.has(top.toLowerCase()); n++) top = own + '~' + n;
          tops.set(map, top);
        }
        const { file, query } = original(f);
        return Site.placeIn([ORIGINALS, tops.get(map), ...f.dirs.map(Site.safeSeg)].join('/'), Site.withQuery(file, query), used, f.id);
      }
      if (!f.inline) return Site.urlToPath(typed(f, type), used);
      if (f.frame !== 'f' && !frames.includes(f.frame)) frames.push(f.frame);
      return Site.placeIn(f.frame === 'f' ? 'inline' : 'inline/frame-' + (frames.indexOf(f.frame) + 1), inlineName(f), used, f.id);
    };
    return got.map(({ file, type, data }) => ({ path: place(file, type).split('/').slice(cut).join('/'), data }));
  }

  // what: the folder that was saved, or '' for everything. missed: [{ name, url, why }]. textless: original files
  // that are not in their map. bare: names of files of the site itself that were read without its cookies. cut:
  // names of inline code that came without its end. paths: what is in the ZIP.
  function readme({ page, at, what, missed, bare, textless, cut, paths }) {
    const line = (s) => String(s).replace(/\s+/g, ' ');
    const has = (top) => paths.some((p) => p.startsWith(top + '/'));
    const rows = [
      '# Files from ' + new URL(page).host,
      '',
      'Saved with DevForge' + (at ? ' on ' + at.slice(0, 16).replace('T', ' at ') + ' UTC' : '') + ' from ' + Safe.redactUrl(page) + (what ? ', folder `' + line(what) + '`' : '') + '.',
      '',
      'Each file is what the server sent at that moment. Nothing in it was changed, so links between the files still point to the site.',
    ];
    if (has('site')) rows.push('', '- `site/`: the files, laid out like their addresses.');
    if (has('inline')) rows.push('', '- `inline/`: code that is in the page itself. `frame-1` and so on are the frames that have some, in the order of the list.');
    if (has(ORIGINALS)) rows.push('', '- `' + ORIGINALS + '/`: the original files that were read from source maps, by script or stylesheet. The page does not load these.');
    if (textless) rows.push('', textless + (textless === 1 ? ' original file is' : ' original files are') + ' not here: the source map names ' + (textless === 1 ? 'it' : 'them') + ' without the text.');
    if (bare.length) rows.push('', 'Read without your cookies, so they can differ from what the page got: ' + bare.map(line).join(', ') + '.');
    if (cut.length) rows.push('', 'Only the first 2 MB of these are here: ' + cut.map(line).join(', ') + '.');
    if (missed.length) {
      rows.push('', '## Not saved', '', ...missed.slice(0, LISTED).map((m) => '- ' + line(m.url ? Safe.redactUrl(m.url) : m.name) + ': ' + line(m.why)));
      if (missed.length > LISTED) rows.push('- and ' + (missed.length - LISTED) + ' more');
    }
    return rows.join('\n') + '\n';
  }

  return { nameOf, inside, cutOf, pack, readme };
})();
if (typeof module !== 'undefined') module.exports = DFSave;
