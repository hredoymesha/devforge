// The classes of the selected element in the CSS files of the page: where the Sources tab looks, and what it says and
// lists. Pure, so a Node test can check it. lib/classfind.mjs finds the places, panel/sourceclasses.js asks for them.
const DFClasses = (() => {
  const Search = typeof DFSearch !== 'undefined' ? DFSearch : require('./search.js');
  const MAX = 100; // places listed of one class in one file
  const OPEN = 200; // places drawn before the classes after them start closed
  const num = (n) => n.toLocaleString('en-US');
  const many = (n, what) => num(n) + ' ' + what + (n === 1 ? '' : 's');

  const typeOf = (f) => (f.kind === 'source' ? (/\.(css|scss|less|sass|styl)$/i.exec(f.path.split('?')[0]) || [])[1] : f.kind === 'css' && 'css');
  // The stylesheets, each address once, style blocks, and the original ones whose text came with their source map.
  function files(list) {
    const own = list.filter(typeOf);
    return { files: Search.files(own), bare: own.filter((f) => f.kind === 'source' && f.text === undefined).length };
  }
  const isScss = (f) => f.kind === 'source' && /^(scss|less)$/i.test(typeOf(f));
  const unfit = (f) => (/^(sass|styl)$/i.test(typeOf(f)) ? 'its rules have no braces' : '');

  // What was found, by class: [{ name, count, files: [{ id, name, title, count, open, hits }] }].
  const start = (names) => names.map((name) => ({ name, count: 0, files: [] }));
  const listed = (c) => c.files.reduce((n, f) => n + f.hits.length, 0);
  const all = (classes, of) => classes.reduce((n, c) => n + of(c), 0);
  function add(classes, f, { hits, counts }) {
    for (const c of classes) {
      if (!counts[c.name]) continue;
      c.count += counts[c.name];
      c.files.push({ id: f.id, name: Search.nameOf(f), title: Search.titleOf(f), count: counts[c.name], open: true, hits: hits.filter((x) => x.name === c.name) });
    }
  }
  const room = (classes) => ({ most: MAX, room: Search.MAX.hits - all(classes, listed) });

  // As rows for DFSources.rows: each class, in it the files, in them the places.
  function tree({ classes, state }) {
    let n = 0;
    return classes.map((c) => {
      const key = 'class ' + c.name;
      const node = { key, type: 'class', label: '.' + c.name, title: 'Class ' + c.name, open: n < OPEN, said: c.count ? many(c.count, 'place') : state === 'done' ? 'not found' : 'not found yet' };
      n += listed(c);
      return c.count ? { ...node, kids: Search.tree(c.files, key + ' ') } : node;
    });
  }

  function say({ state, done, all: of, classes }) {
    const count = all(classes, (c) => c.count);
    const more = count - all(classes, listed);
    const far = many(count, 'place') + ' so far.';
    if (state === 'busy') return 'Looking in ' + num(done) + ' of ' + many(of, 'file') + '.';
    if (state === 'stopped') return 'Stopped after ' + num(done) + ' of ' + many(of, 'file') + '. ' + far;
    if (state === 'full') return 'At most ' + Search.MAX.bytes / 1024 / 1024 + ' MB are read in one go, so it paused after ' + num(done) + ' of ' + many(of, 'file') + '. ' + far;
    if (!of) return 'This page has no CSS files to look in.';
    if (!count) return 'None of these classes is in a selector in the ' + (of === 1 ? 'one CSS file' : num(of) + ' CSS files') + ' of this page.';
    const some = new Set(classes.flatMap((c) => c.files.map((f) => f.id))).size;
    return many(count, 'place') + ' in ' + num(some) + ' of ' + many(of, 'file') + '.' + (more ? ' Of each class at most ' + MAX + ' a file are listed, and ' + num(Search.MAX.hits) + ' in all. ' + num(more) + ' more are not.' : '');
  }
  // scss: SCSS or Less was looked in.
  const notes = ({ scss, inShadow }) =>
    [
      scss && 'Names put together in SCSS or Less, such as &-name, cannot be found there, only names that are written out.',
      inShadow && 'This element is in a shadow root. Style blocks in there are not in this list.',
    ].filter(Boolean);

  // info: what the page agent says about the selected element, or nothing.
  const who = ({ tag, id }) => '<' + tag + (id ? ' id="' + (id.length > 40 ? id.slice(0, 39) + '…' : id) + '"' : '') + '>';
  const cannot = (info) => (!info ? 'No element is selected. Click Pick, then an element on the page.' : !info.classes.length ? 'The selected element, ' + who(info) + ', has no classes.' : '');

  return { MAX, files, isScss, unfit, start, add, room, tree, say, notes, who, cannot };
})();
if (typeof module !== 'undefined') module.exports = DFClasses;
