// Sources tab: the files the page in front is made of. The list is read from the page and from the
// browser's own load records; nothing is downloaded for it.
// open and found: what the user opened or closed in the tree, and in the list a filter leaves. at: the row
// the keyboard is on. view: the one file that is open: got (what was read), print (the same pretty printed)
// and the character at the top. Both texts get their colours in `marks`.
const srcS = { scan: null, text: '', kind: '', open: new Map(), found: new Map(), at: '', view: null, wrap: true, pretty: false };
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
    charset: document.characterSet,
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

// The text of inline code number i, read in its frame. Runs there too, and only on the site it was on.
function readInline(sel, i, site) {
  if (site && location.origin !== site) return null;
  const el = document.querySelectorAll(sel)[i];
  return { url: location.href, text: el ? el.textContent : null };
}

// What is in one file: { text, charset, type, size, own }, or { type, size, width, height } when it is not text.
async function readSource(f, scan) {
  if (f.inline) {
    if (f.frame === 'f') return { text: f.text, size: f.size };
    const [, what, i] = /inline:(\w+):(\d+)$/.exec(f.id);
    const frame = scan.frames.find((x) => x.key === f.frame);
    const r = await exec(readInline, [what === 'style' ? 'style' : 'script:not([src])', +i, frame.page && new URL(frame.page).origin], 'ISOLATED', null, frame.id).catch(() => null);
    if (!r || r.text === null || (frame.page && DFSite.norm(r.url) !== frame.page) || new TextEncoder().encode(r.text).length !== f.size)
      throw new Error('The frame changed since the list was read. Go back and click "Read again".');
    return { text: r.text, size: f.size };
  }
  if (f.kind === 'media') return { size: f.size };
  const big = 'This file is over ' + fmtBytes(DFCode.MAX.bytes) + ', too big to show here. The Site tab downloads files up to 25 MB.';
  if (f.size > DFCode.MAX.bytes) throw new Error(big);
  const off = new URL(f.url).origin !== new URL(scan.page).origin;
  // Must stay the first await, or Chrome does not ask.
  if (off) await ensureOrigins([f.url]);
  let r;
  try {
    r = await fetchPageFile(f.url, scan.page, DFCode.MAX.bytes, DFCode.MAX.bytes, 20000);
  } catch (e) {
    if (/too large/.test(e.message)) throw new Error(big);
    throw new Error('The file could not be read: ' + e.message + (off && !/HTTP|blocked|redirect|timed out/.test(e.message) ? '. DevForge may have no access to ' + new URL(f.url).host + '.' : ''));
  }
  const got = { type: r.type.split(';')[0].trim(), size: r.bytes.length, own: r.own, ...DFCode.decode(r.bytes, r.type, (scan.frames.find((x) => x.key === f.frame) || {}).charset) };
  if (got.text === undefined && /^image\//.test(got.type)) {
    const pic = await createImageBitmap(new Blob([r.bytes], { type: got.type })).catch(() => null);
    if (pic) Object.assign(got, { width: pic.width, height: pic.height });
    if (pic) pic.close();
  }
  return got;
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
  const act = (i) => (rows[i].file ? openFile(rows[i]) : toggle(i));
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
      Enter: () => act(i),
      ' ': () => act(i),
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
  const HINT = 'Click a folder or a file to open it, or use the arrow keys.';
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
        act(i);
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

  // One file, in place of the list.
  const name = h('span', { id: 'src-open-name', class: 'mono' });
  const about = h('div', { id: 'src-open-facts', class: 'sev-info', role: 'status' });
  const where = h('div', { id: 'src-open-at', class: 'mono' });
  // Keeps its room while its words are hidden: if the code moved, the row it speaks of could leave the screen.
  const pieces = h('div', { id: 'src-pieces', class: 'sev-info off' });
  const code = codeBox((at) => srcS.view && (srcS.view.at = at), (on) => pieces.classList.toggle('off', !on));
  code.el.id = 'src-code';
  code.el.setAttribute('aria-describedby', 'src-pieces');
  const body = h('div', { id: 'src-body', tabindex: -1 });
  const wrap = h('input', { id: 'src-wrap', type: 'checkbox', checked: srcS.wrap, on: { change: (e) => { srcS.wrap = e.target.checked; if (srcS.view && srcS.view.got) tell(srcS.view, code.wrap(srcS.wrap)); } } });
  const pretty = h('input', { id: 'src-pretty', type: 'checkbox', checked: srcS.pretty, on: { change: (e) => turn(e.target.checked) } });
  const switches = h('span', { id: 'src-switches' }, h('label', { id: 'src-pretty-label' }, pretty, ' Pretty print'), h('label', null, wrap, ' Wrap'));
  const fresh = h('button', { id: 'src-reload', on: { click: () => load(srcS.view) } }, icon('retry', 13), ' Read again');
  const viewer = h(
    'div',
    { id: 'src-view', hidden: true, on: { keydown: (e) => { if (e.key !== 'Escape' || pageMode || e.ctrlKey || e.altKey || e.metaKey) return; e.preventDefault(); e.stopPropagation(); closeFile(); } } },
    h('div', { class: 'row' }, h('button', { id: 'src-back', on: { click: () => closeFile() } }, '← Files'), name, fresh),
    h('div', { id: 'src-open-bar' }, where, switches),
    about,
    pieces,
    body
  );
  // Puts something in the place of the code. The keyboard stays there.
  function fill(node) {
    const had = body.contains(document.activeElement);
    clear(body).append(node);
    if (node !== code.el) {
      code.empty();
      pieces.textContent = '';
    }
    if (had) (node === code.el ? node : body).focus();
  }
  // The text on show: as the server sent it, or pretty printed once that is ready.
  const formOf = (view) => (srcS.pretty && view.print) || view.got;
  let stop = () => {};
  // What is still missing for the text on show comes from the worker. The text can be read meanwhile.
  function work(view) {
    stop();
    const { got } = view;
    const print = srcS.pretty && !view.print && !view.unprinted;
    if (!got.lang || (!print && formOf(view).marks)) return;
    view.printing = print;
    let form = print ? null : formOf(view);
    stop = codeWork({ text: form ? form.text : got.text, lang: got.lang, print }, (answer) => {
      view.printing = false;
      if (answer.marks) {
        form.marks = answer.marks;
        code.color(form.marks);
      } else if (answer.text !== undefined) {
        view.at = DFCode.moveTo(got.text, answer.text, view.at);
        form = view.print = { text: answer.text, marks: null };
        tell(view, code.show(form.text, view.at, srcS.wrap, null));
      } else if (print && !form) {
        view.unprinted = answer.slow ? 'Pretty printing took too long, so this is the file as it came.' : 'This file cannot be pretty-printed without changing its code, so it is shown as it came.';
        tell(view, code.wrap(srcS.wrap));
        work(view);
      }
    });
  }
  // Pretty print on or off, at the same place in the code.
  function turn(on) {
    const view = srcS.view;
    const old = formOf(view);
    srcS.pretty = on;
    const now = formOf(view);
    view.printing = false;
    if (now !== old) view.at = DFCode.moveTo(old.text, now.text, view.at);
    work(view);
    tell(view, now === old ? code.wrap(srcS.wrap) : code.show(now.text, view.at, srcS.wrap, now.marks));
  }
  // Facts and what to know about the text. l: its layout.
  function tell(view, l) {
    const { file: f, got } = view;
    const text = got.text !== undefined;
    const facts = [
      DFSources.TYPES[f.kind],
      got.width && got.width + ' × ' + got.height + ' px',
      text && plural(l.lineCount, 'line'),
      f.truncated ? 'over 2 MB' : got.size === null ? 'size unknown' : fmtBytes(got.size),
      got.type,
      text && got.charset && got.charset !== 'utf-8' && got.charset,
    ];
    const notes = [
      f.truncated && 'Only the first 2 MB are shown.',
      l && l.cut && 'Only the first ' + DFCode.MAX.rows.toLocaleString('en-US') + ' rows are shown.',
      text && (f.kind === 'page' || f.kind === 'frame') && 'This is what the server sends now. Scripts may have changed the page since.',
      srcS.pretty && got.lang && (view.printing ? 'Pretty printing…' : view.unprinted || 'Pretty-printed. Line numbers and copied text are not the file’s own.'),
      got.own === false && 'Read without your cookies, so it can differ from what the page got.',
    ];
    pieces.textContent = l && l.pieces ? 'Long lines are shown in pieces of ' + DFCode.MAX.chars.toLocaleString('en-US') + ' characters. Copy gives the real line.' : '';
    clear(about).append(facts.filter(Boolean).join(' · '), ...notes.filter(Boolean).map((t) => h('div', null, t)));
  }
  function showFile(view) {
    const { file: f, label, got } = view;
    name.textContent = name.title = label;
    where.textContent = where.title = f.url || 'In the page itself, not a file of its own';
    fresh.hidden = !!f.inline;
    const text = got && got.text !== undefined;
    switches.hidden = !text;
    pretty.parentElement.hidden = !text || !got.lang;
    if (!got) return;
    if (text) {
      code.el.setAttribute('aria-label', 'Code of ' + label);
      if (!code.el.isConnected) fill(code.el);
      const form = formOf(view);
      const l = code.show(form.text, view.at, srcS.wrap, form.marks);
      work(view);
      tell(view, l);
    } else {
      fill(emptyState('Nothing to read here', f.kind === 'media' ? 'Sound and video are not downloaded.' : 'This file is not text.'));
      tell(view);
    }
  }
  // Reads the file of a view. The text that is there stays until the new one comes.
  async function load(view) {
    const { file } = view;
    const mine = (view.turn = {});
    if (!view.got) {
      about.textContent = '';
      fill(loading('Reading the file'));
    }
    let got, error;
    try {
      got = await readSource(file, srcS.scan);
    } catch (e) {
      error = e;
    }
    // Closed, another file, another page, or asked again meanwhile.
    if (srcS.view !== view || view.turn !== mine) return;
    stop();
    // The place in the new text: the old one can have been pretty printed.
    if (view.print && srcS.pretty) view.at = DFCode.moveTo(view.print.text, view.got.text, view.at);
    view.got = got;
    view.print = view.unprinted = null;
    if (got && got.text !== undefined) got.lang = DFCode.langOf(file, got.type, got.text);
    if (left) return;
    if (!error) return showFile(view);
    about.textContent = '';
    switches.hidden = true;
    fill(h('div', { class: 'card sev-error', role: 'alert' }, error.message));
  }
  const swap = (open) => {
    all.hidden = open;
    viewer.hidden = !open;
  };
  function openFile({ file, label }) {
    const view = (srcS.view = { file, label, got: null, at: 0 });
    const done = load(view);
    showFile(view);
    swap(true);
    body.focus();
    return done;
  }
  function closeFile() {
    const had = viewer.contains(document.activeElement) || document.activeElement === document.body;
    srcS.view = null;
    stop();
    code.empty();
    clear(body);
    swap(false);
    const i = rows.findIndex((x) => x.key === srcS.at);
    if (had) mark(Math.max(0, i), true);
  }
  // The list was read again. The file is too when the page was loaded again, if it is still there.
  function follow(same) {
    const view = srcS.view;
    if (!view) return;
    const file = srcS.scan.files.find((f) => f.id === view.file.id);
    if (file) {
      view.file = file;
      return same || load(view);
    }
    closeFile();
    toast('That file is not on this page any more.');
  }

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
        if (srcS.view) closeFile();
        back = back || tree.contains(document.activeElement);
        count.textContent = '';
        clear(list).append(loading('Reading the page'));
      }
      const of = srcS.scan && srcS.scan.of;
      try {
        srcS.scan = await scanSources();
        kinds(srcS.scan.files);
        if (!next) {
          draw();
          follow(of === srcS.scan.of);
        }
      } catch (e) {
        srcS.scan = null;
        if (srcS.view) closeFile();
        count.textContent = '';
        if (!next) clear(list).append(h('div', { class: 'card sev-error', role: 'alert' }, e.message));
      }
    } while (next && !left);
    busyNow = false;
  }

  const all = h(
    'div',
    null,
    h('div', { class: 'sev-info' }, 'The files this page is made of, as the page and the browser report them. Nothing is downloaded until you open a file.'),
    h('div', { class: 'row src-bar' }, text, kind, again),
    count,
    at,
    list
  );
  v.append(all, viewer);
  onLeave(() => {
    left = true;
    stop();
  });
  onPage(read);
  if (srcS.scan && srcS.scan.of === pageKey()) {
    kinds(srcS.scan.files);
    draw();
    const view = srcS.view;
    if (view) {
      swap(true);
      showFile(view);
      if (!view.got) await load(view);
    }
  } else {
    kinds([]);
    await read();
  }
});
