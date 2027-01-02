// What the Sources tab says about one open file: possible secrets, its source map, and packages that are on the page
// in more than one copy. Pure, so a Node test can check it. panel/sourcenotes.js puts it on the screen.
const DFNotes = (() => {
  const Guard = typeof DFExportGuard !== 'undefined' ? DFExportGuard : require('./exportguard.js');
  const Maps = typeof DFSourceMap !== 'undefined' ? DFSourceMap : require('./sourcemap.js');
  const plural = (n, one, many) => n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many || one + 's');

  // The start that all keys of a kind share says nothing about the one that was found. Any other value has no such
  // start, so nothing of it is kept.
  const START = /^(?:AKIA|ASIA|sk_live_|gh[pousr]_|xox[baprs]-|SG\.|AIza|eyJ)/;
  function secrets(text) {
    const nl = /\r\n|\n|\r/g;
    let line = 1;
    let next = nl.exec(text);
    return Guard.spansOf(text).map(({ type, label, start, end }) => {
      for (; next && next.index < start; next = nl.exec(text)) line++;
      const known = type === 'generic-secret' ? null : START.exec(text.slice(start, start + 10));
      return { label, line, start, end, prefix: known ? known[0] : '' };
    });
  }
  const saySecret = (s) => s.label + ', line ' + s.line.toLocaleString('en-US') + (s.prefix ? ': ' + s.prefix + '…' : '');

  // The source map of a file. named: whether the file or its server names one. maps: what the search for original
  // files left, or nothing (scan.maps in panel/sources.js). null for a file that never has one.
  function mapOf(file, named, maps) {
    if (!['js', 'css', 'sw'].includes(file.kind)) return null;
    const m = maps && maps.list.find((x) => x.from.includes(file.url || file.id));
    if (m && m.state === 'read') return { state: 'read', id: m.id, files: m.files.length };
    if (m && m.state === 'failed') return { state: 'failed', why: m.why };
    if (file.truncated) return { state: 'unknown' };
    if (!m && !named) return { state: 'missing' };
    return { state: maps && (maps.busy || (m && m.state === 'busy')) ? 'busy' : 'there' };
  }
  const sayMap = (m) =>
    'Source map: ' +
    {
      read: 'there, with ' + plural(m.files || 0, 'original file') + '.',
      there: 'there, not read yet. Read it under Original sources in the list.',
      busy: 'there, being read.',
      failed: 'could not be read (' + m.why + ').',
      missing: 'missing. Neither the file nor its server names one.',
      unknown: 'not known. Only the first 2 MB of this code are read.',
    }[m.state];

  // One way to write the place of an original file: without the scheme, the loaders webpack puts before it and the
  // mark bundlers put on files they made.
  function wayOf(path) {
    const [, app = '', full] = /^(?:[a-z][a-z\d+.-]+:\/\/([^/]*))?(.*)$/is.exec(path.replace(/\ufffd/g, ''));
    const [, way, query] = /^([^?]*)(.*)$/s.exec(full.split('!').pop());
    const segs = [];
    for (const s of (app + '/' + way).split(/[\\/]/)) {
      if (s === '..' && segs.length && segs[segs.length - 1] !== '..') segs.pop();
      else if (s && s !== '.') segs.push(s);
    }
    return segs.join('/') + query;
  }
  const packageOf = (path) => Maps.packageOf(wayOf(path));

  // pnpm and Bun have the version in the folder: .pnpm/@scope+name@1.2.3_react@18.0.0/node_modules/@scope/name.
  // What follows it are the packages it was installed with.
  function versionOf({ name, folder }) {
    const around = folder.slice(0, -('/node_modules/' + name).length).split('/').pop();
    const front = name.replace('/', '+') + '@';
    const v = around.startsWith(front) && /^\d[^_(+]*/.exec(around.slice(front.length));
    return v ? v[0] : '';
  }

  const meet = (a, b) => a.at.some((x) => b.at.some((y) => x.id === y.id)); // in one map
  const shared = (a, b) => [...a.files.keys()].filter((f) => b.files.has(f));
  const compared = (a, b) => shared(a, b).filter((f) => a.files.get(f) !== undefined && b.files.get(f) !== undefined);
  // Whether two copies are one version: true, false, or null when the maps do not show it. Two builds can turn one
  // source into different text, so different text says something only inside one map.
  function alike(a, b) {
    if (a.version && b.version) return a.version === b.version;
    const both = compared(a, b);
    if (both.length && both.every((f) => a.files.get(f) === b.files.get(f))) return true;
    return both.length && meet(a, b) ? false : null;
  }

  // Packages with more than one copy. maps: [{ id, kind, state, files: [{ path, text }] }]. In one map each folder is
  // a copy. Two maps can hold parts of one copy, so there it takes the same file in both, or two versions.
  // Returns [{ name, copies: [{ version, at: [{ id, folder }] }], known, groups, versions, both }], id of a map.
  function packages(maps) {
    const all = new Map();
    for (const m of maps.filter((x) => x.state === 'read')) {
      const here = new Map();
      for (const f of m.files) {
        // A big page has tens of thousands of these, most of them not in a package.
        if (!f.path.includes('node_modules')) continue;
        const way = wayOf(f.path);
        const p = Maps.packageOf(way);
        if (!p) continue;
        if (!here.has(p.folder)) here.set(p.folder, { name: p.name, version: versionOf(p), at: [{ id: m.id, folder: p.folder }], files: new Map() });
        here.get(p.folder).files.set(way.slice(p.folder.length), f.text);
      }
      for (const c of here.values()) {
        // A service worker is a program of its own, so what it holds is not there for the page.
        const key = m.kind + ' ' + c.name;
        all.set(key, [...(all.get(key) || []), c]);
      }
    }
    // Parts in the same folder belong together first. Then those whose maps differ in what comes before node_modules:
    // one of two files of a page can write ../node_modules and the other ../../node_modules.
    const below = (folder) => folder.slice(folder.indexOf('node_modules/'));
    return [...all.values()]
      .map((list) => join(join(list, (folder) => folder), below))
      .filter((list) => list.length > 1)
      .map(verdict)
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }
  function join(parts, by) {
    const near = (a, b) => a.at.some((x) => b.at.some((y) => by(x.folder) === by(y.folder)));
    const out = [];
    for (const c of parts) {
      const own = out.find((x) => near(x, c) && !meet(x, c) && !(x.version && c.version && x.version !== c.version) && !shared(x, c).length);
      if (!own) out.push(c);
      else {
        own.at.push(...c.at);
        c.files.forEach((text, f) => own.files.set(f, text));
      }
    }
    return out;
  }
  function verdict(copies) {
    let groups = [];
    for (const c of copies) {
      // A copy can look like two others that differ from each other, when it holds only files they share.
      let own = [c];
      const rest = [];
      for (const g of groups) {
        const told = g.flatMap((x) => own.map((y) => alike(x, y)));
        if (told.includes(true) && !told.includes(false)) own = [...g, ...own];
        else rest.push(g);
      }
      groups = [...rest, own];
    }
    const known = groups.every((a, i) => groups.slice(i + 1).every((b) => a.some((x) => b.some((y) => alike(x, y) === false))));
    const numbers = new Intl.Collator('en', { numeric: true });
    return {
      name: copies[0].name,
      copies: copies.map(({ version, at }) => ({ version, at })),
      known,
      groups: groups.length,
      versions: copies.every((c) => c.version) ? [...new Set(copies.map((c) => c.version))].sort(numbers.compare) : [],
      both: copies.length === 2 ? compared(...copies).length : 0,
    };
  }
  function sayPackage({ name, copies: { length: n }, known, groups, versions, both }) {
    const count = (x) => (x === 2 ? 'two' : x);
    const list = versions.length > 1 ? versions.slice(0, -1).join(', ') + ' and ' + versions[versions.length - 1] : versions[0];
    if (!known) return name + ': ' + n + ' copies. The source maps do not show whether the versions differ.';
    if (groups === 1)
      return name + ': the same version ' + (n === 2 ? 'twice' : n + ' times') + ', ' + (list || 'as far as ' + (both ? 'the ' + plural(both, 'file') + ' in both copies show' + (both === 1 ? 's' : '') : 'the files they share show')) + '.';
    return name + ': ' + (groups === n ? count(n) + ' versions' : n + ' copies in ' + count(groups) + ' versions') + (list ? ', ' + list + '.' : '. Their code differs.');
  }

  // The one line over the code. found: the list of secrets, or nothing while they are looked for. packs: a number.
  function sum({ found, failed, map, packs }) {
    return (
      'Notes: ' +
      [
        failed ? 'secrets not checked' : !found ? 'looking for secrets…' : found.length ? plural(found.length, 'possible secret') : 'no secrets found',
        map && { missing: 'source map missing', failed: 'source map could not be read', unknown: 'source map not known' }[map.state],
        map && ['read', 'there', 'busy'].includes(map.state) && 'source map there',
        packs && plural(packs, 'package') + ' in more than one copy',
      ]
        .filter(Boolean)
        .join(' · ')
    );
  }

  return { secrets, saySecret, mapOf, sayMap, packageOf, packages, sayPackage, sum };
})();
if (typeof module !== 'undefined') module.exports = DFNotes;
