// Sources tab: the files the page in front is made of. The list is read from the page and from the
// browser's own load records; nothing is downloaded for it.
// open and found: what the user opened or closed in the tree, and in the list a filter leaves. at: the row
// the keyboard is on.
const srcS = { scan: null, text: '', kind: '', open: new Map(), found: new Map(), at: '' };
const SRC_ROWS = 200; // drawn at once in one folder
const SRC_OPEN = 500; // files a filter may find and still open every folder

// Runs in the page and in each frame of it, so it needs all it uses inside. only: the sites Settings
// allows, or null. In a frame of another site it stops before it reads anything.
async function readFrame(only) {
  const path = [];
  for (let w = window; w !== w.parent; w = w.parent) {
    let i = w.parent.length - 1;
    // A frame inside a shadow root is not in its parent's list: -1.
    while (i >= 0 && w.parent[i] !== w) i--;
    path.unshift(i);
  }
  const top = window === window.top;
  if (!top && only && !only.includes(self.origin)) return { path, denied: true };
  const nav = performance.getEntriesByType('navigation')[0];
  const got = {
    path,
    url: location.href,
    kids: window.length,
    nav: nav && { size: nav.decodedBodySize, status: nav.responseStatus },
    timing: performance.getEntriesByType('resource').map((e) => ({ url: e.name, by: e.initiatorType, size: e.decodedBodySize, status: e.responseStatus })),
  };
  if (top) {
    got.workers = [];
    try {
      got.workers = (await navigator.serviceWorker.getRegistrations()).map((r) => (r.active || r.waiting || r.installing || {}).scriptURL).filter(Boolean);
    } catch (_) {
      /* no service workers on this page (http, or a sandboxed document) */
    }
    return got;
  }
  // What the page agent finds in the page itself, for a frame: files its elements name, and inline code.
  const all = (sel) => [...document.querySelectorAll(sel)];
  const refs = [];
  const add = (url, kind, via) => url && refs.length < 5000 && refs.push({ url, kind, via: [via] });
  for (const l of all('link[href]')) {
    const rel = String(l.rel).toLowerCase();
    const kind = /stylesheet/.test(rel) ? 'css' : /icon/.test(rel) ? 'image' : /modulepreload/.test(rel) ? 'js' : null;
    if (kind || /manifest/.test(rel)) add(l.href, kind, 'link[' + rel + ']');
  }
  for (const x of all('script[src]')) add(x.src, 'js', 'script');
  for (const x of all('img')) add(x.currentSrc || x.src, 'image', 'img');
  for (const x of all('video,audio')) add(x.currentSrc || x.src, 'media', 'media');
  for (const x of all('iframe[src],frame[src]')) add(x.src, 'html', 'iframe[src]');
  const bytes = (t) => new TextEncoder().encode(t).length;
  got.refs = refs;
  got.inlineScripts = all('script:not([src])').slice(0, 500).map((x) => ({ type: x.type, size: bytes(x.textContent) }));
  got.inlineStyles = all('style').map((x) => ({ size: bytes(x.textContent) }));
  return got;
}

async function scanSources() {
  const found = await call('siteResources');
  const of = pageKey();
  const s = DF.state.settings;
  const answers = await exec(readFrame, [s.allowAllSites === false ? s.siteAllowlist || [] : null], 'ISOLATED', null, true);
  const frames = answers.filter(([, r]) => r).map(([id, r]) => ({ ...r, id }));
  const { nav, timing, workers } = frames.find((f) => f.id === 0) || {};
  // What the page loaded after its first render, when the user watched for it (agent/late.js).
  const late = await call('lateList').catch(() => null);
  if (of !== pageKey()) throw new Error('The page changed while it was being read. Click "Read again".');
  return { of, tab: DF.state.tabId, ...DFSources.join({ ...found, nav, timing, workers, late: late ? DFLate.merge(late.timing || [], late.observed || []) : [] }, frames) };
}

registerTab('sources', 'Sources', async (v) => {
  const list = h('div', { id: 'src-list' });
  const count = h('div', { id: 'src-count', class: 'sev-info', role: 'status' });
  const shown = {}; // rows drawn per folder, by its key
  const text = h('input', { id: 'src-filter', type: 'search', placeholder: 'Filter files', 'aria-label': 'Filter files by name or address', value: srcS.text, on: { input: (e) => { srcS.text = e.target.value; srcS.found.clear(); draw(); } } });
  const kind = h('select', { id: 'src-kind', 'aria-label': 'Type of file', on: { change: (e) => { srcS.kind = e.target.value; srcS.found.clear(); draw(); } } });
  const again = h('button', { id: 'src-read', on: { click: () => read() } }, icon('retry', 13), ' Read again');

  let rows = []; // what the tree shows, one entry per row

  // Open rows are the ones the user opened, and at first the way to the page itself. A filter opens all it
  // finds, unless that is so much that a slow PC would stop at every letter.
  const narrowed = () => !!(srcS.text.trim() || srcS.kind);
  let few = true;
  const isOpen = (n) => {
    const own = narrowed() ? srcS.found : srcS.open;
    return own.has(n.key) ? own.get(n.key) : (narrowed() && few) || n.open;
  };
  const row = (x) =>
    h(
      'div',
      {
        class: 'src-row src-' + x.type,
        role: 'treeitem',
        tabindex: -1,
        'aria-level': x.level,
        'aria-posinset': x.pos,
        'aria-setsize': x.set,
        'aria-expanded': x.open === null ? null : String(x.open),
        style: { paddingInlineStart: 12 * Math.min(x.level, 12) - 8 + 'px' },
      },
      h('span', { class: 'src-tw', 'aria-hidden': 'true' }),
      h('span', { class: 'mono src-name', title: x.title }, x.more ? 'Show ' + Math.min(x.rest, SRC_ROWS) + ' more of ' + x.rest : x.label),
      h('span', { class: 'src-facts' }, x.file ? facts(x.file) : x.kids ? h('span', null, plural(x.count, 'file')) : x.type === 'maps' ? h('span', null, 'not read yet') : '')
    );
  const facts = (f) => [
    h('span', null, DFSources.TYPES[f.kind]),
    h('span', null, f.size !== null ? fmtBytes(f.size) : f.truncated ? 'over 2 MB' : 'size unknown'),
    f.status === null ? '' : h('span', f.status >= 400 ? { class: 'sev-error' } : null, String(f.status)),
  ];
  const flat = (nodes) => DFSources.rows(nodes, isOpen, (key) => shown[key] || SRC_ROWS);
  const el = (i) => tree.children[i];
  const indexOf = (node) => [...tree.children].indexOf(node);
  // One row of the tree is in the Tab order: the one the keyboard was on last.
  function mark(i, focus) {
    const old = $('[tabindex="0"]', tree);
    if (old) old.tabIndex = -1;
    if (!el(i)) return;
    el(i).tabIndex = 0;
    if (focus) el(i).focus();
  }
  // Opens, closes or continues row i. The other rows stay as they are, so the keyboard keeps its place.
  function toggle(i) {
    const x = rows[i];
    if (x.open === null && !x.more) return;
    if (x.more) shown[x.parent] = (shown[x.parent] || SRC_ROWS) + SRC_ROWS;
    else (narrowed() ? srcS.found : srcS.open).set(x.key, !x.open);
    const from = x.more ? i : i + 1;
    let end = i + 1;
    while (end < rows.length && rows[end].level > x.level) end++;
    const after = rows.length - end;
    const next = flat(nodes);
    for (let n = from; n < end; n++) el(from).remove();
    const fresh = next.slice(from, next.length - after).map(row);
    if (el(from)) el(from).before(...fresh);
    else tree.append(...fresh);
    rows = next;
    if (!x.more) el(i).setAttribute('aria-expanded', String(!x.open));
    mark(i, true);
  }
  function key(e) {
    const i = indexOf(document.activeElement);
    const x = rows[i];
    if (!x || e.ctrlKey || e.altKey || e.metaKey) return;
    const go = (n) => el(n) && mark(n, true);
    const to = {
      ArrowDown: () => go(i + 1),
      ArrowUp: () => go(i - 1),
      Home: () => go(0),
      End: () => go(rows.length - 1),
      ArrowRight: () => (x.open ? go(i + 1) : toggle(i)),
      ArrowLeft: () => (x.open ? toggle(i) : go(rows.findIndex((r) => r.key === x.parent))),
      Enter: () => toggle(i),
      ' ': () => toggle(i),
      // Every closed row beside this one.
      '*': () => {
        for (let n = rows.length - 1; n >= 0; n--) if (rows[n].parent === x.parent && rows[n].open === false) toggle(n);
        go(rows.findIndex((r) => r.key === x.key));
      },
    }[e.key];
    if (to) to();
    else {
      // A letter goes to the next row that starts with it.
      if (e.key.length !== 1) return;
      const starts = (r) => r.label.toLowerCase().startsWith(e.key.toLowerCase());
      const n = [...rows.keys()].slice(i + 1).find((k) => starts(rows[k])) ?? rows.findIndex(starts);
      if (n < 0) return;
      go(n);
    }
    e.preventDefault();
    e.stopPropagation(); // the panel's own shortcuts can be single keys too
  }
  const HINT = 'Click a folder to open it, or use the arrow keys.';
  const at = h('div', { id: 'src-at', class: 'mono' }, HINT);
  const say = (address) => (at.textContent = at.title = address || HINT);
  const tree = h('div', {
    id: 'src-tree',
    role: 'tree',
    'aria-label': 'Files of this page',
    on: {
      keydown: key,
      click: (e) => {
        const i = indexOf(e.target.closest('.src-row'));
        if (i < 0) return;
        mark(i, true);
        toggle(i);
      },
      focusin: (e) => {
        const x = rows[indexOf(e.target)];
        srcS.at = x.key;
        say(x.title);
      },
    },
  });
  let nodes = [];
  let back = false;
  function kinds(files) {
    const n = {};
    for (const f of files) n[f.kind] = (n[f.kind] || 0) + 1;
    // A type the user chose stays in the list even when this page has none of it.
    if (srcS.kind && !n[srcS.kind]) n[srcS.kind] = 0;
    clear(kind).append(
      h('option', { value: '' }, 'All types'),
      ...Object.keys(DFSources.TYPES).filter((k) => k in n).map((k) => h('option', { value: k }, DFSources.TYPES[k] + ' (' + n[k] + ')'))
    );
    kind.value = srcS.kind;
  }
  function draw() {
    const s = srcS.scan;
    if (!s) return;
    const files = DFSources.filter(s.files, srcS.text, srcS.kind);
    const all = files.length === s.files.length;
    count.textContent =
      (all ? plural(files.length, 'file') : files.length + ' of ' + plural(s.files.length, 'file')) +
      (s.requests ? '. ' + plural(s.requests, 'data request') + ' not listed here: see the Network tab.' : '.');
    few = files.length <= SRC_OPEN;
    // The keyboard goes back into the tree when the page changed under it.
    const had = tree.contains(document.activeElement) || (back && document.activeElement === document.body);
    back = false;
    nodes = DFSources.tree(s, narrowed() ? files : s.files);
    rows = flat(nodes);
    clear(tree).append(...rows.map(row));
    clear(list).append(files.length ? tree : emptyState('No file matches', 'Change the filter or the type.'), ...notes(s).map((t) => h('div', { class: 'sev-info src-note' }, t)));
    const i = rows.findIndex((x) => x.key === srcS.at);
    if (i < 0) say('');
    mark(Math.max(0, i), had);
  }
  const notes = ({ limits: l, unread }) =>
    [
      l.files && 'This page names more than 5,000 files. The first 5,000 are listed.',
      l.inline && 'This page has 500 or more inline scripts. The first 500 are listed.',
      l.records && 'The browser kept load records for the first 250 files only. Later files can be missing here, or have no size and status.',
      l.frames && 'This page has more than 100 frames with files. The first 100 are listed.',
      unread.access && plural(unread.access, 'frame was', 'frames were') + ' not read: Settings → Site access does not allow the site.',
      unread.browser && plural(unread.browser, 'frame was', 'frames were') + ' not read: the browser did not let DevForge in, or it was still loading.',
      unread.empty && plural(unread.empty, 'frame has', 'frames have') + ' no files.',
    ].filter(Boolean);

  // One reading at a time. A page that changes meanwhile is read once more at the end.
  let busyNow = false,
    next = false,
    left = false;
  async function read() {
    if (busyNow) {
      next = true;
      return;
    }
    busyNow = true;
    do {
      next = false;
      // The list of the same address stays until the new one is there.
      if (!srcS.scan || srcS.scan.tab !== DF.state.tabId || srcS.scan.page !== DFSite.norm(DF.state.url)) {
        srcS.scan = null;
        srcS.open.clear();
        srcS.found.clear();
        srcS.at = '';
        say('');
        back = back || tree.contains(document.activeElement);
        count.textContent = '';
        clear(list).append(loading('Reading the page'));
      }
      try {
        srcS.scan = await scanSources();
        kinds(srcS.scan.files);
        if (!next) draw();
      } catch (e) {
        srcS.scan = null;
        count.textContent = '';
        if (!next) clear(list).append(h('div', { class: 'card sev-error', role: 'alert' }, e.message));
      }
    } while (next && !left);
    busyNow = false;
  }

  v.append(
    h('div', { class: 'sev-info' }, 'The files this page is made of, as the page and the browser report them. Nothing is downloaded for this list.'),
    h('div', { class: 'row src-bar' }, text, kind, again),
    count,
    at,
    list
  );
  onLeave(() => (left = true));
  onPage(read);
  if (srcS.scan && srcS.scan.of === pageKey()) {
    kinds(srcS.scan.files);
    draw();
  } else {
    kinds([]);
    await read();
  }
});
