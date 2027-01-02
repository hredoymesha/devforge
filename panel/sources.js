// Sources tab: the files the page in front is made of. The list is read from the page and from the
// browser's own load records; nothing is downloaded for it.
// open and found: what the user opened or closed in the tree, and in the list a filter leaves. at: the row
// the keyboard is on. view: the one file that is open: got (what was read), print (the same pretty printed)
// and the character at the top. Both texts get their colours in `marks`.
// kept: the original files of tabs behind the one in front, by tab id, the newest last: see putAway().
// Of a file that two loads have, view.pair is both, and view.changes what changed: see panel/sourcediff.js.
// notes: whether the notes on the open file are open: see panel/sourcenotes.js.
// look is what the search field holds. A search itself is scan.find: see panel/sourcesearch.js. wish: Inspect asked
// for the classes of its element: see panel/sourceclasses.js.
// a is the load that was kept to compare with, reading the one that is to take its place, loadSaid a line about them: see panel/sourceloads.js.
// save is the ZIP or the set that is being made and said how the last one ended; set: whether to save to the
// Workspace: see panel/sourcesave.js.
// tell draws what changed in the maps, tellSave what changed in save and said, tellFind what a search found, tellLoad
// what became of A; they do nothing while another tab of the panel is open.
const srcS = { kept: new Map(), save: null, said: '', set: false, tellSave: () => {}, tellFind: () => {}, look: { text: '', regex: false, word: false, match: false }, wish: false, a: null, reading: null, loadSaid: { text: '', next: false }, tellLoad: () => {}, scan: null, text: '', kind: '', open: new Map(), found: new Map(), at: '', view: null, wrap: true, pretty: false, notes: false, tell: () => {} };
const SRC_ROWS = 200; // drawn at once in one folder
const SRC_OPEN = 500; // files a filter may find and still open every folder
const MAP_MAX = 25 * 1024 * 1024; // one script or map, as in the Site tab
const MAP_ALL = 50 * 1024 * 1024; // of maps read in one go; each one after that waits for a click. Also of what is kept for tabs behind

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
  const all = DFSources.join({ ...found, nav, timing, workers, late: late ? DFLate.merge(late.timing || [], late.observed || []) : [] }, frames);
  // The first answer can still be from the tab before.
  if (of !== pageKey() || all.page !== DFSite.norm(DF.state.url)) throw new Error('The page changed while it was being read. Click "Read again".');
  return { of, tab: DF.state.tabId, ...all };
}

// The text of inline code number i, read in its frame. Runs there too, and only on the site it was on.
function readInline(sel, i, site) {
  if (site && location.origin !== site) return null;
  const el = document.querySelectorAll(sel)[i];
  return { url: location.href, text: el ? el.textContent : null };
}

// Why a file was not read. off: it is not on the site of the page.
const notRead = (e, url, off) => e.message + (off && !/HTTP|blocked|redirect|timed out|too large/.test(e.message) ? '. DevForge may have no access to ' + new URL(url).host + '.' : '');
const offPage = (url, scan) => new URL(url).origin !== new URL(scan.page).origin;

// The encoding of the page around a file.
const charsetOf = (f, scan) => (scan.frames.find((x) => x.key === f.frame) || {}).charset;

// What is in one file: { text, charset, type, size, own }, or { type, size, width, height } when it is not text.
async function readSource(f, scan) {
  if (f.old) {
    if (f.failed || f.why) throw new Error('A does not hold this file: ' + (f.failed || f.why) + '.');
    return f.bytes ? { bytes: f.bytes, type: f.type.split(';')[0].trim(), size: f.len, own: f.own, ...DFCode.decode(f.bytes, f.type, charsetOf(f, scan)) } : { size: f.size };
  }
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
  if (f.kind === 'source' && f.text === undefined && !f.url) throw new Error('The source map names this file, but it does not hold its text or a web address for it.');
  const big = 'This file is over ' + fmtBytes(DFCode.MAX.bytes) + ', too big to show here. Save it to read it in another program, up to ' + fmtBytes(MAP_MAX) + '.';
  if (f.size > DFCode.MAX.bytes) throw new Error(big);
  if (f.kind === 'source' && f.text !== undefined) return { text: f.text, size: f.size };
  const off = offPage(f.url, scan);
  // Must stay the first await, or Chrome does not ask.
  if (off) await ensureOrigins([f.url]);
  let r;
  try {
    r = await fetchPageFile(f.url, scan.page, DFCode.MAX.bytes, DFCode.MAX.bytes, 20000);
  } catch (e) {
    if (/too large/.test(e.message)) throw new Error(big);
    throw new Error('The file could not be read: ' + notRead(e, f.url, off));
  }
  const got = { bytes: r.bytes, type: r.type.split(';')[0].trim(), size: r.bytes.length, own: r.own, map: r.map, ...DFCode.decode(r.bytes, r.type, charsetOf(f, scan)) };
  if (got.text === undefined && /^image\//.test(got.type)) {
    const pic = await createImageBitmap(new Blob([r.bytes], { type: got.type })).catch(() => null);
    if (pic) Object.assign(got, { width: pic.width, height: pic.height });
    if (pic) pic.close();
  }
  return got;
}

// The original files. Only the end of a script or stylesheet, or its server, says that it has a source map, so
// each one is read again to look, and then the maps. scan.maps holds what came of it: see lib/sources.js.
const inFront = (scan) => DF.state.tabId === scan.tab && DFSite.norm(DF.state.url) === scan.page;
const mapsHere = (maps) => !!srcS.scan && srcS.scan.maps === maps && inFront(srcS.scan);
// inPage: up to this size the page itself reads its own files, with its cookies.
async function fetchWhole(url, scan, wait = 20000, inPage = DFCode.MAX.bytes, max = MAP_MAX) {
  try {
    return await fetchPageFile(url, scan.page, inPage, max, wait);
  } catch (e) {
    throw new Error(/too large/.test(e.message) ? 'over ' + fmtBytes(max) : notRead(e, url, offPage(url, scan)));
  }
}

// Another tab came to the front, or the page could not be read. The list costs nothing to read again, but the
// original files were downloaded, so they stay with their tab, with the results of a search and the rows the user
// opened: until it closes, goes to another page, or newer ones need the room (takeBack).
// The places of classes do not: the element may not be the selected one when its tab is back. Nor does a comparison,
// which is made again with one click.
function putAway() {
  if (srcS.scan && srcS.scan.find && (srcS.scan.find.classes || srcS.scan.find.a)) dropOld();
  const { scan, open, at } = srcS;
  srcS.scan = null;
  if (scan && scan.find) endFind(scan.find);
  if (!scan || !(scan.maps || scan.find)) return;
  srcS.kept.set(scan.tab, { page: scan.page, maps: scan.maps, find: scan.find, open: new Map(open), at });
  // The page can be gone already, by a click in it, or the next tab came to the front because this one was closed.
  chrome.tabs.get(scan.tab).then((t) => checkKept(scan.tab, t), () => checkKept(scan.tab));
}
function checkKept(id, tab) {
  const own = srcS.kept.get(id);
  if (own && (!tab || DFSite.norm(tab.url || '') !== own.page)) srcS.kept.delete(id);
}
chrome.tabs.onUpdated.addListener((id, ch, tab) => checkKept(id, tab));
chrome.tabs.onRemoved.addListener((id) => checkKept(id));
// Chrome put a tab behind to sleep to save memory: the same page, under a new id.
chrome.tabs.onReplaced.addListener((id, was) => {
  const own = srcS.kept.get(was);
  if (own) srcS.kept.set(id, own);
  srcS.kept.delete(was);
  if (srcS.scan && srcS.scan.tab === was) srcS.scan.tab = id;
});
function takeBack(scan) {
  const own = srcS.kept.get(scan.tab);
  srcS.kept.delete(scan.tab);
  // Of those that stay behind, only the newest may be over MAP_ALL.
  let room = MAP_ALL;
  [...srcS.kept].reverse().forEach(([id, { maps, find }], i) => {
    if (find) room -= find.size;
    for (const m of maps ? maps.list : []) for (const f of m.files) room -= f.size || 0;
    if (i && room < 0) srcS.kept.delete(id);
  });
  if (!own || own.page !== scan.page) return;
  scan.maps = own.maps;
  scan.find = own.find;
  srcS.open = own.open;
  srcS.at = own.at;
}

// texts: one map, or those of all modules in a bundle that has one for each.
function fillMap(map, texts, base) {
  const got = texts.map((t) => DFOriginals.read(t, base));
  map.files = got.flatMap((g) => g.files).map((f, i) => ({ ...f, id: 'map:' + map.id + ':' + i, kind: 'source', by: map.name, status: null }));
  map.cut = got.some((g) => g.more);
  map.why = map.files.length ? '' : got[0].error;
  map.state = map.files.length ? 'read' : 'failed';
}

// The map that file number id names, or null. One inside the file is read here, one at an address waits.
async function mapOf(f, id, scan) {
  if (f.truncated) throw new Error('over 2 MB');
  const r = f.inline ? await readSource(f, scan) : await fetchWhole(f.url, scan);
  const refs = DFOriginals.refs(f.inline ? r.text : new TextDecoder().decode(r.bytes), r.map);
  if (!refs.length) return null;
  const base = f.url || (scan.frames.find((x) => x.key === f.frame) || {}).page || scan.page;
  const map = { id, name: f.name, kind: f.kind, from: [f.url || f.id], title: 'Map inside ' + (f.url || f.name + ' of ' + base), url: '', state: 'waiting', why: '', files: [] };
  if (/^data:/i.test(refs[0])) fillMap(map, refs.map(DFSite.inlineMapText), base);
  else {
    map.url = DFOriginals.address(refs[0], base);
    map.title = map.url || refs[0].slice(0, 500);
    if (!map.url) Object.assign(map, { state: 'failed', why: 'its address is not a web address' });
  }
  return map;
}

async function readMap(map, maps, scan) {
  const was = map.state;
  map.state = 'busy';
  let bytes, error;
  try {
    ({ bytes } = await fetchWhole(map.url, scan));
  } catch (e) {
    error = e.message.replace(/\.$/, '');
  }
  // With another tab in front, what came can be that page's answer.
  if (!mapsHere(maps)) map.state = was;
  else if (error) Object.assign(map, { state: 'failed', why: error });
  else {
    maps.bytes += bytes.length;
    fillMap(map, [new TextDecoder().decode(bytes)], map.url);
  }
}

async function lookForMaps() {
  const scan = srcS.scan;
  const files = DFSources.lookIn(scan);
  const maps = (scan.maps = { of: scan.of, busy: true, done: 0, all: files.length, list: [], missed: [], bytes: 0 });
  const live = () => maps.busy && mapsHere(maps);
  // In the order of the list, `lanes` at a time.
  const each = async (list, lanes, work) => {
    let next = 0;
    const one = async () => {
      while (next < list.length && live()) {
        const n = next++;
        await work(list[n], n);
        if (!mapsHere(maps)) return;
        maps.done++;
        srcS.tell(true);
      }
    };
    await Promise.all(Array.from({ length: lanes }, one));
  };
  srcS.tell();
  const off = files.filter((f) => f.url && offPage(f.url, scan)).map((f) => f.url);
  // Must stay the first await, or Chrome does not ask.
  if (off.length) await ensureOrigins(off);
  const found = [];
  await each(files, 4, async (f, n) => {
    const { map, error } = await mapOf(f, n, scan).then((m) => ({ map: m }), (e) => ({ error: e }));
    if (!mapsHere(maps)) return;
    if (error) maps.missed.push(f.name + ' (' + error.message.replace(/\.$/, '') + ')');
    else found[n] = map;
  });
  // Two files can name one map.
  const seen = new Map();
  maps.list = found.filter((m) => {
    if (!m || !m.url || !seen.has(m.url)) return m && seen.set(m.url, m);
    seen.get(m.url).from.push(...m.from);
    return false;
  });
  const waiting = maps.list.filter((m) => m.state === 'waiting');
  maps.all += waiting.length;
  if (live()) srcS.tell();
  // Maps can be big, so only two are in memory as they came.
  await each(waiting, 2, async (m) => {
    if (m.state === 'waiting' && maps.bytes < MAP_ALL) await readMap(m, maps, scan);
  });
  maps.stopped = maps.done < maps.all;
  maps.busy = false;
  if (mapsHere(maps)) srcS.tell();
}

// One map the user clicked: it waited, or it could not be read.
async function askForMap(map) {
  const scan = srcS.scan;
  const { maps } = scan;
  if (!map.url || map.state === 'busy') return;
  const was = map.state;
  map.state = 'busy';
  srcS.tell();
  if (offPage(map.url, scan)) await ensureOrigins([map.url]);
  map.state = was;
  if (mapsHere(maps)) await readMap(map, maps, scan);
  if (mapsHere(maps)) srcS.tell();
}

registerTab('sources', 'Sources', async (v) => {
  const list = h('div', { id: 'src-list' });
  const count = h('div', { id: 'src-count', class: 'sev-info', role: 'status' });
  const shown = {}; // rows drawn per folder, by its key
  const text = h('input', { id: 'src-filter', type: 'search', placeholder: 'Filter files', 'aria-label': 'Filter files by name or address', value: srcS.text, on: { input: (e) => { srcS.text = e.target.value; srcS.found.clear(); draw(); } } });
  const kind = h('select', { id: 'src-kind', 'aria-label': 'Type of file', on: { change: (e) => { srcS.kind = e.target.value; srcS.found.clear(); draw(); } } });
  const again = h('button', { id: 'src-read', on: { click: () => read() } }, icon('retry', 13), ' Read again');

  // What the two save buttons under this row do.
  const saveTo = h('select', { id: 'src-save-to', on: { change: (e) => { srcS.set = e.target.value === 'set'; saves(); } } }, h('option', { value: 'zip', selected: !srcS.set }, 'ZIP file'), h('option', { value: 'set', selected: srcS.set }, 'Workspace'));
  const bar = h('div', { class: 'row src-bar' }, text, kind, again, h('label', null, 'Save to ', saveTo));

  let rows = []; // what the tree shows, one entry per row

  // Open rows are the ones the user opened, and at first the way to the page itself. A filter opens all it
  // finds, unless that is so much that a slow PC would stop at every letter.
  const narrowed = () => !!(srcS.text.trim() || srcS.kind);
  let few = true;
  const finding = () => (srcS.scan && srcS.scan.find) || null;
  const opened = () => (finding() ? finding().opened : narrowed() ? srcS.found : srcS.open);
  const isOpen = (n) => (opened().has(n.key) ? opened().get(n.key) : (!finding() && narrowed() && few) || n.open);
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
      x.hit && h('span', { class: 'src-line' }, String(x.hit.line)),
      h('span', { class: 'mono src-name', title: x.title }, x.more ? 'Show ' + Math.min(x.rest, SRC_ROWS) + ' more of ' + x.rest : x.hit ? [x.hit.before, h('mark', null, x.hit.hit), x.hit.after] : x.label),
      !x.hit && h('span', { class: 'src-facts' }, x.found ? h('span', null, x.found.count.toLocaleString('en-US')) : x.said ? h('span', null, x.said) : x.file ? facts(x.file) : x.count || x.type === 'group' ? h('span', null, plural(x.count, 'file')) : x.map ? mapFacts(x.map) : x.type === 'maps' ? h('span', null, mapsSay()) : '')
    );
  const mapFacts = (m) => (m.state === 'failed' ? h('span', { class: 'sev-error' }, 'not read: ' + m.why) : h('span', null, m.state === 'busy' ? 'reading…' : 'click to read'));
  function mapsSay() {
    const { maps } = srcS.scan;
    if (maps && maps.busy) return 'reading…';
    if (maps && !maps.list.some((m) => m.state === 'waiting')) return maps.list.length ? 'could not be read' : 'none';
    return DFSources.lookIn(srcS.scan).length ? 'not read yet' : 'nothing to look in';
  }
  const facts = (f) => [
    f.kind === 'source' ? '' : h('span', null, DFSources.TYPES[f.kind]),
    h('span', null, f.size !== null ? fmtBytes(f.size) : f.kind === 'source' ? 'not in the map' : f.truncated ? 'over 2 MB' : 'size unknown'),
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
    else opened().set(x.key, !x.open);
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
  function act(i) {
    const x = rows[i];
    const maps = srcS.scan.maps;
    if (x.file) openFile(x);
    else if (x.hit) openHit(x);
    else if (x.map && !x.kids) askForMap(x.map);
    else if (x.type !== 'ask') toggle(i);
    else if (!maps || !maps.busy) lookForMaps();
    else stopMaps();
  }
  function stopMaps() {
    const { maps } = srcS.scan;
    maps.busy = false;
    maps.stopped = true;
    srcS.tell();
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
  const FOUND_HINT = 'Click a result to open the file there, or use the arrow keys.';
  const LOAD_HINT = 'Click a file to open it, or use the arrow keys.';
  const at = h('div', { id: 'src-at', class: 'mono' }, HINT);
  const say = (address) => (at.textContent = at.title = address || (!finding() ? HINT : finding().a ? LOAD_HINT : FOUND_HINT));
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
        saves();
        // Not after a click: a row that moves under the mouse loses it.
        if (e.target.matches(':focus-visible')) requestAnimationFrame(() => uncover(e.target));
      },
    },
  });
  // The browser takes a row under the save buttons for one that is in sight.
  function uncover(row) {
    const over = saveTop.getBoundingClientRect().bottom - row.getBoundingClientRect().top;
    if (row === document.activeElement && over > 0) $('main').scrollTop -= over;
  }
  // The folder the keyboard is on, or the one around its file. Nothing on a row that has no files yet.
  function folderHere() {
    const x = rows.find((r) => r.key === srcS.at);
    if (!x || x.count) return x || null;
    return x.file || x.more ? rows.find((r) => r.key === x.parent) : null;
  }
  let listed = []; // the files a filter leaves
  const saveFolder = h('button', { id: 'src-save-folder', on: { click: () => { const x = folderHere(); saveAll.focus(); saveFiles(DFSave.inside(x), { cut: DFSave.cutOf(x), what: x.label, set: srcS.set }); } } });
  // The second click of a double click would stop what the first one started.
  const saveAll = h('button', { id: 'src-save-all', on: { click: (e) => (!srcS.save ? saveFiles(listed, { cut: 0, what: '', set: srcS.set }) : e.detail < 2 && !srcS.save.last && stopSave('Stopped. Nothing was saved.')) } });
  const saveBar = h('div', { id: 'src-save-bar', class: 'row', hidden: true }, saveFolder, saveAll);
  const said = h('div', { id: 'src-said', class: 'sev-info', role: 'status' });
  const saveTop = h('div', { id: 'src-saves' }, saveBar, said);
  function saves() {
    const x = finding() ? null : folderHere();
    saveBar.hidden = !srcS.scan;
    at.hidden = !srcS.scan || !rows.length;
    bar.hidden = count.hidden = !!finding();
    saveTop.hidden = !!finding() && !srcS.save;
    foundTop.hidden = !finding();
    lookReady();
    srcS.tellLoad();
    saveFolder.disabled = !x || !!srcS.save;
    const to = srcS.set ? ' to Workspace' : ' as ZIP';
    saveFolder.textContent = 'Save ' + (!x ? 'a folder' : x.label === 'This page' ? 'this page' : x.label) + to;
    saveFolder.title = x ? x.title || x.label : 'Click a folder in the list first';
    saveAll.disabled = !srcS.save && !listed.length;
    saveAll.textContent = srcS.save ? (srcS.save.last ? 'Saving…' : 'Stop') : narrowed() ? 'Save the ' + listed.length + ' found' + to : srcS.set ? 'Save all to Workspace' : 'Save all as ZIP';
    saveTo.disabled = !!srcS.save;
    said.textContent = srcS.save ? srcS.save.text : srcS.said;
  }
  srcS.tellSave = saves;

  // Search in all files: the field, and in place of the list its results.
  const { look } = srcS;
  const field = h('input', { id: 'src-find', type: 'search', maxlength: DFSearch.MAX.chars, 'aria-label': 'Search in files', 'aria-describedby': 'src-find-wrong', value: look.text, on: { input: (e) => { look.text = e.target.value; lookReady(); } } });
  const how = (id, label, key) => h('label', null, h('input', { id, type: 'checkbox', checked: look[key], on: { change: (e) => { look[key] = e.target.checked; lookReady(); } } }), ' ' + label);
  const go = h('button', { id: 'src-find-go', type: 'submit' }, 'Search');
  const wrong = h('div', { id: 'src-find-wrong', class: 'sev-error', role: 'status' });
  const classSaid = h('div', { id: 'src-class-said', class: 'sev-info', role: 'status' });
  const form = h(
    'form',
    { id: 'src-find-form', on: { submit: (e) => { e.preventDefault(); search(); } } },
    h('div', { class: 'row src-bar' }, field, go),
    h('div', { class: 'row' }, how('src-find-case', 'Match case', 'match'), how('src-find-word', 'Whole word', 'word'), how('src-find-regex', 'Regex', 'regex')),
    wrong,
    h('div', { class: 'row' }, h('button', { id: 'src-class-go', type: 'button', on: { click: () => classes() } }, 'Classes of the selected element')),
    classSaid
  );
  let places = []; // the files a search would look in
  let bare = 0; // original files without their text
  function lookReady() {
    const { error } = DFSearch.compile(look.text, look);
    wrong.textContent = error ? 'This pattern is not valid: ' + error + '.' : '';
    field.setAttribute('aria-invalid', String(!!error));
    field.placeholder = narrowed() ? 'Search in the ' + plural(places.length, 'file') + ' found' : 'Search in all files';
    go.disabled = !look.text || !!error || !srcS.scan || !places.length;
    earlier();
  }
  function search() {
    if (go.disabled) return;
    for (const key of Object.keys(shown)) delete shown[key];
    startFind(places, look, bare);
    draw();
  }
  function classes() {
    srcS.wish = false;
    classSaid.textContent = DFClasses.cannot(DF.state.info);
    if (classSaid.textContent || !srcS.scan) return;
    for (const key of Object.keys(shown)) delete shown[key];
    startClasses();
    draw();
  }

  // Two loads of the page. The second click of a double click would stop what the first one started.
  const keep = h('button', { id: 'src-keep', on: { click: (e) => { if (!srcS.reading) keepLoad(); else if (e.detail < 2) endReading('stop'); } } });
  const compare = h('button', { id: 'src-compare', on: { click: () => { for (const key of Object.keys(shown)) delete shown[key]; compareLoads(); } } }, 'Compare with A');
  const aSaid = h('div', { id: 'src-a-said', class: 'sev-info', role: 'status' });
  const loadBar = h('div', { id: 'src-loads' }, h('div', { class: 'row' }, keep, compare), aSaid);
  srcS.tellLoad = () => {
    const { a, reading, scan, loadSaid } = srcS;
    const job = finding();
    const comparing = !!job && !!job.a && job.state === 'busy';
    keep.textContent = reading ? 'Stop' : 'Keep this load as A';
    keep.disabled = !scan || comparing;
    compare.hidden = !scan || !DFLoads.belongs(a, loadHere());
    compare.disabled = !!reading || comparing;
    const lines = [...(scan && (reading || a) ? DFLoads.about(reading || a, loadHere(), fmtBytes, a) : []), loadSaid.text].filter(Boolean);
    if (lines.join() !== [...aSaid.children].map((x) => x.textContent).join()) clear(aSaid).append(...lines.map((t) => h('div', null, t)));
  };
  const more = h('button', { id: 'src-find-more', on: { click: () => { const job = finding(); if (job.a) return stopCompare(); if (job.state !== 'busy') return goOnFind(job); endFind(job); srcS.tellFind(); } } });
  const toAll = h('button', { id: 'src-find-back', on: { click: () => leaveFind() } }, '← All files');
  const classOf = h('div', { id: 'src-class-of' });
  const foundSaid = h('div', { id: 'src-find-said', class: 'sev-info', role: 'status' });
  const foundNotes = h('div', { id: 'src-find-notes' });
  // The fields ask for something else than the results answer.
  const foundOld = h('div', { id: 'src-find-old', class: 'sev-warn', role: 'status' });
  function earlier() {
    const job = finding();
    foundOld.textContent = !job || job.classes || job.a || DFSearch.same(job.look, look) ? '' : 'These are the results of the earlier search.' + (go.disabled ? '' : ' Press Search to search again.');
  }
  // The original files: what looks for them, or, when they came after this search, takes them in.
  const foundMaps = h('button', { id: 'src-find-maps', on: { click: () => takeMaps() } });
  const foundMapsSaid = h('span', { class: 'sev-info' });
  const foundMapsBar = h('div', { class: 'row', hidden: true }, foundMaps, foundMapsSaid);
  const classFiles = () => DFClasses.files(DFSources.every(srcS.scan));
  const newer = (job) => {
    const ids = new Set(job.ids);
    return (job.classes ? classFiles().files : places).filter((f) => f.kind === 'source' && !ids.has(f.id));
  };
  function mapsBar() {
    const job = finding();
    if (job.a) return (foundMapsBar.hidden = true);
    const { maps } = srcS.scan;
    const late = maps && !maps.busy && !['busy', 'bad'].includes(job.state) ? newer(job).length : 0;
    const ask = !maps && DFSources.lookIn(srcS.scan).length;
    const wait = maps && !maps.busy ? maps.list.filter((m) => m.state === 'waiting').length : 0;
    const idle = !(ask || late || (maps && maps.busy));
    if (idle && document.activeElement === foundMaps) toAll.focus();
    foundMaps.hidden = idle;
    foundMapsBar.hidden = idle && !wait;
    foundMaps.textContent = late ? (job.classes ? 'Look in ' : 'Search ') + plural(late, 'original file') + ' too' : DFSources.askLabel(srcS.scan);
    foundMapsSaid.textContent = ask ? 'Original sources are not in this search yet.' : wait ? plural(wait, 'source map was', 'source maps were') + ' not read yet, so not searched. Read them under Original sources in All files.' : '';
  }
  async function takeMaps() {
    const job = finding();
    const { maps } = srcS.scan;
    if (maps && maps.busy) return stopMaps();
    if (!maps) await lookForMaps();
    // Another search or another page came meanwhile.
    if (!srcS.scan || finding() !== job || !inFront(srcS.scan)) return;
    const files = newer(job);
    if (files.length) addToFind(job, files, job.classes ? classFiles().bare : bare);
  }
  const saveMd = h('button', { id: 'src-find-md', on: { click: () => saveFound(finding(), 'md') } }, 'Save as Markdown');
  const saveJson = h('button', { id: 'src-find-json', on: { click: () => saveFound(finding(), 'json') } }, 'Save as JSON');
  const foundSave = h('div', { class: 'row' }, saveMd, saveJson);
  const foundTop = h('div', { id: 'src-find-top', hidden: true }, h('div', { class: 'row' }, toAll, more), classOf, foundOld, foundSaid, foundNotes, foundMapsBar, foundSave);
  const note = (t) => h('div', { class: 'sev-info src-note' }, t);
  // What the search says about itself, and the button that stops it or goes on.
  function found() {
    const job = finding();
    const label = { busy: 'Stop', slow: 'Go on anyway', stopped: 'Go on', full: 'Go on' }[job.state];
    if (!label && document.activeElement === more) toAll.focus();
    more.hidden = !label;
    more.textContent = label || '';
    classOf.textContent = job.classes ? 'Classes of ' + job.who : job.a ? 'A of ' + job.a.at + ' and this load, read at ' + job.at : '';
    foundSaid.textContent = job.a ? (job.state === 'busy' ? 'Comparing ' + job.done + ' of ' + plural(job.all, 'file') + '.' : DFLoads.say(job.list)) : (job.classes ? DFClasses : DFSearch).say(job);
    foundSaid.className = job.state === 'bad' || job.state === 'slow' ? 'sev-error' : 'sev-info';
    clear(foundNotes).append(...(job.state === 'busy' ? [] : job.a ? DFLoads.notes(job, job.a, job) : [...DFSearch.notes({ ...job, reloaded: job.of !== srcS.scan.of }), ...(job.classes ? DFClasses.notes(job) : [])]).map(note));
    foundSave.hidden = !!(job.classes || job.a);
    saveMd.disabled = saveJson.disabled = job.state === 'busy' || !job.kept;
    mapsBar();
  }
  function leaveFind() {
    const job = finding();
    endFind(job);
    srcS.scan.find = null;
    srcS.at = job.was;
    for (const key of Object.keys(shown)) delete shown[key];
    draw();
    mark(Math.max(0, rows.findIndex((x) => x.key === srcS.at)), true);
  }
  // The results of one more file come after the others, and those stay as they are, also when the search ends: the
  // user may be reading them. Those of classes are listed by class, so at the end.
  srcS.tellFind = () => {
    const job = finding();
    if (!job) return;
    if (drawn !== job || (job.classes || job.a ? job.state !== 'busy' : !tree.isConnected)) return draw();
    found();
    if (job.classes || job.a) return;
    nodes = nodes.concat(DFSearch.tree(job.list.slice(nodes.length)));
    const next = flat(nodes);
    tree.append(...next.slice(rows.length).map(row));
    rows = next;
    if (job.state === 'busy') return;
    for (const el of tree.querySelectorAll('.src-found')) el.setAttribute('aria-setsize', nodes.length);
  };
  function openHit({ hit, found: { id } }) {
    const file = DFSources.every(srcS.scan).find((f) => f.id === id);
    if (file) openFile({ file, label: file.name }, hit);
    else toast('That file is not on this page any more.');
  }
  let nodes = [];
  let drawn = null; // the search the tree shows the results of
  let back = false;
  function kinds() {
    const files = srcS.scan ? DFSources.every(srcS.scan) : [];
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
  // What the filter leaves, and what of it a search can look in.
  function pickFiles() {
    const every = DFSources.every(srcS.scan);
    const files = DFSources.filter(every, srcS.text, srcS.kind);
    listed = files;
    places = DFSearch.files(files);
    bare = files.filter((f) => f.kind === 'source' && f.text === undefined).length;
    return { every, files };
  }
  function draw() {
    const s = srcS.scan;
    if (!s) return saves();
    if (s.find && isOld(s.find)) dropOld();
    const job = s.find;
    const { every, files } = pickFiles();
    const all = files.length === every.length;
    const more = every.length - s.files.length;
    count.textContent =
      (all ? plural(s.files.length, 'file') + (more ? ' and ' + plural(more, 'original source') : '') : files.length + ' of ' + plural(every.length, 'file')) +
      (s.requests ? '. ' + plural(s.requests, 'data request') + ' not listed here: see the Network tab.' : '.');
    few = files.length <= SRC_OPEN;
    // The keyboard goes back into the tree when the page changed under it.
    const had = tree.contains(document.activeElement) || (back && document.activeElement === document.body);
    back = false;
    nodes = job && job.a ? (job.state === 'busy' ? [] : DFLoads.tree(job.list, fmtBytes)) : job && job.classes ? (job.state === 'busy' ? [] : DFClasses.tree(job)) : job ? DFSearch.tree(job.list) : DFSources.tree(s, narrowed() ? files : s.files);
    rows = flat(nodes);
    clear(tree).append(...rows.map(row));
    tree.setAttribute('aria-label', !job ? 'Files of this page' : job.classes ? 'Places of the classes' : job.a ? 'Files of the two loads' : 'Search results');
    drawn = job;
    clear(list).append(rows.length ? tree : job ? '' : emptyState('No file matches', 'Change the filter or the type.'), ...(job ? [] : notes(s)).map(note));
    const i = rows.findIndex((x) => x.key === srcS.at);
    if (i < 0) say('');
    mark(Math.max(0, i), had);
    if (job) found();
    saves();
  }
  const mapNotes = (m) => {
    const wait = m.list.filter((x) => x.state === 'waiting').length;
    const some = m.missed.slice(0, 3).join(', ') + (m.missed.length > 3 ? ' and ' + (m.missed.length - 3) + ' more' : '');
    return [
      m.stopped && 'Stopped before every file was looked at.',
      !m.stopped && !m.list.length && !m.missed.length && 'None of these files names a source map.',
      m.missed.length && plural(m.missed.length, 'file') + ' could not be looked at for a source map: ' + some + '.',
      !m.stopped && wait && plural(wait, 'source map is', 'source maps are') + ' not read yet, because the others are over ' + fmtBytes(MAP_ALL) + ' together. Click one to read it.',
      m.list.some((x) => x.cut) && 'Of a source map with more than 20,000 files the first 20,000 are listed.',
    ];
  };
  const notes = ({ limits: l, unread, maps }) =>
    [
      ...(maps && !maps.busy ? mapNotes(maps) : []),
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
  const code = codeBox((at, byUser) => { if (!srcS.view) return; srcS.view.at = at; if (byUser) srcS.view.follows = false; }, (on) => pieces.classList.toggle('off', !on));
  code.el.id = 'src-code';
  code.el.setAttribute('aria-describedby', 'src-pieces');
  const body = h('div', { id: 'src-body', tabindex: -1 });
  const wrap = h('input', { id: 'src-wrap', type: 'checkbox', checked: srcS.wrap, on: { change: (e) => { srcS.wrap = e.target.checked; const view = srcS.view; if (view && view.got) tell(view, code.wrap(srcS.wrap)); if (view && view.follows) code.reveal(); } } });
  const pretty = h('input', { id: 'src-pretty', type: 'checkbox', checked: srcS.pretty, on: { change: (e) => turn(e.target.checked) } });
  const switches = h('span', { id: 'src-switches' }, h('label', { id: 'src-pretty-label' }, pretty, ' Pretty print'), h('label', null, wrap, ' Wrap'));
  // Find in this file. The browser's own search does not see the panel, and only the rows on screen are in the page.
  // view.seek: what the field holds. view.seen: { what, list, more, n, at }: the places of `what` in the text on
  // show, which of them is pointed at, or -1, and where that is.
  const seekFor = h('input', { id: 'src-seek', type: 'search', maxlength: DFSearch.MAX.chars, placeholder: 'Find in this file', 'aria-label': 'Find in this file', on: {
    input: (e) => { srcS.view.seek = e.target.value; seekSoon(srcS.view); },
    keydown: (e) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
      else if (e.key === 'Escape' && seekFor.value && !pageMode) { seekFor.value = srcS.view.seek = ''; seek(srcS.view); }
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
  } });
  const seekPrev = h('button', { id: 'src-seek-prev', 'aria-label': 'Previous result', title: 'Previous result (Shift+Enter)', on: { click: () => step(-1) } }, '↑');
  const seekNext = h('button', { id: 'src-seek-next', 'aria-label': 'Next result', title: 'Next result (Enter)', on: { click: () => step(1) } }, '↓');
  const seekSaid = h('span', { id: 'src-seek-said', class: 'sev-info', role: 'status' });
  const seekBar = h('div', { id: 'src-seek-bar', class: 'row', hidden: true }, seekFor, seekPrev, seekNext, seekSaid);
  // Finds the places in the text on show, and points at the first one from `from` on.
  function lookIn(view, from) {
    if (!view.seek) return (view.seen = null);
    const { list, more } = DFSearch.places(formOf(view).text, view.seek);
    const n = list.length ? Math.max(0, list.findIndex((at) => at >= from)) : -1;
    view.seen = { what: view.seek, list, more, n, at: n < 0 ? from : list[n] };
  }
  // More letters go on from the place that is pointed at. After the user scrolled, from the top of the window.
  function seek(view) {
    lookIn(view, view.seen && view.follows ? view.seen.at : view.at);
    seekAim(view);
  }
  const seekSoon = debounce((view) => { if (srcS.view === view && view.got && !left) seek(view); }, 150);
  function seekAim(view) {
    const seen = view.seen;
    if (view.spot) {
      view.spot = null;
      noted.show(view);
    }
    if (seen && seen.n >= 0) view.follows = true;
    const shown = code.aim(spotOf(view, formOf(view)));
    if (seen) code.reveal();
    seekSay(view, shown);
  }
  function seekSay({ seen }, shown) {
    const none = !seen || seen.n < 0;
    seekPrev.disabled = seekNext.disabled = none;
    seekSaid.textContent = !seen ? '' : none ? 'Nothing found' : (seen.n + 1).toLocaleString('en-US') + ' of ' + seen.list.length.toLocaleString('en-US') + (seen.more ? '+' : '') + (shown ? '' : ', after the rows that are shown');
  }
  // To the next place, or back. After the last comes the first.
  function step(by) {
    const view = srcS.view;
    if (!view.got || view.got.text === undefined) return;
    // Enter can come before the pause after typing is over.
    if (!view.seen || view.seen.what !== view.seek) return seek(view);
    const { seen } = view;
    if (seen.n < 0) return;
    seen.n = (seen.n + by + seen.list.length) % seen.list.length;
    seen.at = seen.list[seen.n];
    seekAim(view);
  }

  // What can be done with the file. Each waits for the one before it.
  const does = (id, label, title, run) =>
    h('button', { id, title, on: { click: async (e) => {
      const view = srcS.view;
      const button = e.currentTarget;
      if (view.saving) return;
      view.saving = true;
      fileSaid.textContent = '';
      button.setAttribute('aria-busy', 'true');
      let error = '';
      try {
        await run(view);
      } catch (x) {
        error = x.message;
      }
      view.saving = false;
      button.removeAttribute('aria-busy');
      if (srcS.view === view) fileSaid.textContent = error;
    } } }, label);
  const saveOwn = does('src-save', 'Save as served', 'The file exactly as the server sends it', (view) => saveOne(view, false));
  const savePretty = does('src-save-pretty', 'Save pretty-printed', 'The same code with line breaks and spaces', (view) => saveOne(view, true));
  const copyText = does('src-copy', 'Copy file', 'The whole text, as it is shown', async (view) => {
    const text = await (view.changes ? guardChanges(view, view.label) : guardText(formOf(view).text, view.label));
    if (text !== null) await copy(text);
  });
  const copyUrl = does('src-copy-url', 'Copy URL', '', async ({ file }) => {
    const url = await guardText(file.url, 'address');
    if (url !== null) await copy(url);
  });
  const saveDiff = does('src-diff-save', 'Save changes', 'The changed lines as a .diff file', async (view) => {
    const name = DFSave.nameOf(view.file, view.got && view.got.type) + '.diff';
    const text = await guardChanges(view, name);
    if (text !== null) download(name, text, 'text/plain');
  });
  // The second click of a double click would go back at once.
  const diffGo = h('button', { id: 'src-diff', on: { click: (e) => { const view = srcS.view; if (!view.changes) openChanges(view); else if (e.detail < 2) closeChanges(view); } } });
  const diffNo = h('div', { id: 'src-diff-no', class: 'sev-info' });
  const fileBar = h('div', { id: 'src-file-bar', class: 'row' }, diffGo, saveOwn, savePretty, saveDiff, copyText, copyUrl);
  const fileSaid = h('div', { id: 'src-file-said', class: 'sev-error', role: 'alert' });
  // What the file can do now: a text that is not there yet, or never comes, can still be saved from its address.
  function offer(view) {
    const { file: f, got, changes, pair } = view;
    const text = !!got && got.text !== undefined;
    const no = pair ? DFLoads.cannot(pair) : null;
    diffGo.hidden = no !== '';
    diffGo.textContent = changes ? 'Show the file' : 'Show changes';
    diffNo.hidden = !no;
    diffNo.textContent = no || '';
    saveDiff.hidden = !changes || !changes.text;
    saveDiff.disabled = !!changes && !changes.safe && !changes.slow && !changes.failed;
    saveOwn.textContent = f.kind === 'source' || f.inline ? 'Save file' : 'Save as served';
    saveOwn.hidden = !!changes || (!f.url && !text);
    savePretty.hidden = !!changes || !text || !got.prints;
    copyText.textContent = changes ? 'Copy changes' : 'Copy file';
    copyText.hidden = changes ? !changes.text : !text;
    copyText.disabled = saveDiff.disabled;
    copyUrl.hidden = !f.url;
  }
  const noted = fileNotes((secret) => {
    const view = srcS.view;
    view.spot = secret;
    view.follows = true;
    const shown = code.aim(spotOf(view, formOf(view)));
    code.reveal();
    return shown;
  });
  const toList = h('button', { id: 'src-back', on: { click: () => closeFile() } });
  const fresh = h('button', { id: 'src-reload', on: { click: () => (srcS.view.changes ? openChanges : load)(srcS.view) } }, icon('retry', 13), ' Read again');
  const viewer = h(
    'div',
    { id: 'src-view', hidden: true, on: { keydown: (e) => fileKey(e) } },
    h('div', { class: 'row' }, toList, name, fresh),
    h('div', { id: 'src-open-bar' }, where, switches),
    fileBar,
    diffNo,
    fileSaid,
    about,
    noted.el,
    seekBar,
    pieces,
    body
  );
  function fileKey(e) {
    const find = e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && !seekBar.hidden;
    if (!find && (e.key !== 'Escape' || pageMode || e.ctrlKey || e.altKey || e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    if (find) seekFor.select();
    else closeFile();
  }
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
  // Where the place to point at is in a form of the text, or null: the secret that was clicked in the notes, the
  // result of the field over the code, or the one that was clicked in the list.
  function spotOf(view, form) {
    const { hit, got, seen, spot } = view;
    if (!spot && seen) return seen.n < 0 ? null : [seen.at, seen.at + seen.what.length];
    if (!spot && (!hit || !DFSearch.still(got.text, hit))) return null;
    const [from, to] = spot ? [spot.start, spot.end] : [hit.at, hit.end];
    if (form === got) return [from, to];
    return [DFCode.moveTo(got.text, form.text, from), DFCode.moveTo(got.text, form.text, to - 1) + 1];
  }
  // Puts a form of the text on show. Until the user scrolls, the search result stays in sight.
  function put(view, form) {
    lookIn(view, view.seen ? view.seen.at : view.at);
    const l = code.show(form.text, view.at, srcS.wrap, form.marks, spotOf(view, form), form.what && form);
    if (view.follows) code.reveal();
    return l;
  }
  // The same places in another form of the text.
  function move(view, from, to) {
    view.at = DFCode.moveTo(from, to, view.at);
    if (view.seen) view.seen.at = DFCode.moveTo(from, to, view.seen.at);
  }
  // The text on show: as the server sent it, or pretty printed once that is ready.
  const formOf = (view) => view.changes || (srcS.pretty && view.print) || view.got;
  let stop = () => {};
  // What is still missing for the text on show comes from the worker. The text can be read meanwhile.
  function work(view) {
    stop();
    const { got } = view;
    const print = srcS.pretty && got.prints && !view.print && !view.unprinted;
    if (!got.lang || (!print && formOf(view).marks)) return;
    view.printing = print;
    let form = print ? null : formOf(view);
    stop = codeWork({ text: form ? form.text : got.text, lang: got.lang, print }, (answer) => {
      view.printing = false;
      if (answer.marks) {
        form.marks = answer.marks;
        code.color(form.marks);
      } else if (answer.text !== undefined) {
        move(view, got.text, answer.text);
        form = view.print = { text: answer.text, marks: null };
        tell(view, put(view, form));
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
    if (now !== old) move(view, old.text, now.text);
    work(view);
    tell(view, now === old ? code.wrap(srcS.wrap) : put(view, now));
  }
  // The changes of the open file since A, in the place of its code.
  function openChanges(view) {
    view.turn = {}; // what is being read of the file itself is not needed now
    view.seen = view.spot = null;
    stop();
    stop = compareLines(view, srcS.scan, () => showChanges(view));
    view.at = 0;
    showFile(view);
  }
  function closeChanges(view) {
    stop();
    view.at = view.changes.at;
    view.changes = view.seen = null;
    showFile(view);
    if (!view.got) load(view);
  }
  function showChanges(view) {
    const { changes } = view;
    offer(view);
    noted.show(null);
    const text = !!changes.text;
    switches.hidden = seekBar.hidden = !text;
    pretty.parentElement.hidden = true;
    seekFor.value = view.seek;
    if (!changes.said) {
      about.textContent = '';
      return fill(loading('Comparing line by line'));
    }
    if (!text) {
      about.textContent = '';
      return fill(h('div', { class: 'card', role: 'status' }, changes.said, ...changes.notes.map((t) => h('div', { class: 'sev-info' }, t))));
    }
    // The places of secrets came after the lines: those stay as they are.
    if (code.el.isConnected && changes.drawn) return;
    code.el.setAttribute('aria-label', 'Changes of ' + view.label);
    if (!code.el.isConnected) fill(code.el);
    tell(view, put(view, changes));
    changes.drawn = true;
  }
  // Facts and what to know about the text. l: its layout.
  function tell(view, l) {
    if (view.changes) return tellChanges(view, l);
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
      l && l.cut && CUT,
      text && f.kind === 'source' && 'An original file, as its source map gives it. The page runs ' + f.by + ' instead.',
      f.old && (f.bytes ? 'This is the file as A kept it.' : 'A kept only the address and the size of this file.') + ' The page does not name it any more.',
      text && !f.old && (f.kind === 'page' || f.kind === 'frame') && 'This is what the server sends now. Scripts may have changed the page since.',
      srcS.pretty && got.prints && (view.printing ? 'Pretty printing…' : view.unprinted || 'Pretty-printed. Line numbers and copied text are not the file’s own.'),
      got.own === false && 'Read without your cookies, so it can differ from what the page got.',
      view.hit && text && !DFSearch.still(got.text, view.hit) && 'The file changed since the search, so the result is not where it was.',
      view.hit && l && l.cut && view.hit.at >= l.end && 'The search result is after the rows that are shown.',
    ];
    under(view, l);
    noted.show(view);
    clear(about).append(facts.filter(Boolean).join(' · '), ...notes.filter(Boolean).map((t) => h('div', null, t)));
    // The lines over the code can have taken some of its room.
    if (view.follows && text) code.reveal();
  }
  const CUT = 'Only the first ' + DFCode.MAX.rows.toLocaleString('en-US') + ' rows are shown.';
  function tellChanges(view, l) {
    const { said, notes } = view.changes;
    under(view, l);
    clear(about).append(said, ...[...notes, l.cut && CUT + ' Save changes has all of them.'].filter(Boolean).map((t) => h('div', null, t)));
  }
  function under(view, l) {
    if (l) seekSay(view, !view.seen || view.seen.at < l.end);
    pieces.textContent = l && l.pieces ? 'Long lines are shown in pieces of ' + DFCode.MAX.chars.toLocaleString('en-US') + ' characters. Copy gives the real line.' : '';
  }
  function showFile(view) {
    const { file: f, label, got } = view;
    name.textContent = name.title = label;
    where.textContent = where.title = f.url || (f.by ? 'From the source map of ' + f.by + ': ' + f.path : 'In the page itself, not a file of its own');
    toList.textContent = finding() ? '← Results' : '← Files';
    fresh.hidden = !f.url || !!f.old;
    if (view.changes) return showChanges(view);
    offer(view);
    const text = got && got.text !== undefined;
    switches.hidden = seekBar.hidden = !text;
    seekFor.value = view.seek;
    pretty.parentElement.hidden = !text || !got.prints;
    if (!got) return;
    if (text) {
      code.el.setAttribute('aria-label', 'Code of ' + label);
      if (!code.el.isConnected) fill(code.el);
      const form = formOf(view);
      const l = put(view, form);
      work(view);
      tell(view, l);
    } else {
      fill(emptyState('Nothing to read here', f.kind === 'media' ? 'Sound and video are not downloaded to show them. You can save the file.' : 'This file is not text.'));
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
    if (view.print && srcS.pretty) move(view, view.print.text, view.got.text);
    view.got = got;
    view.print = view.unprinted = view.spot = null;
    if (got && got.text !== undefined) {
      got.lang = DFCode.langOf(file, got.type, got.text);
      got.named = DFOriginals.refs(got.text, got.map).length > 0;
      // An original file is as its author wrote it, and pretty print does not know TypeScript, JSX or SCSS.
      got.prints = !!got.lang && got.lang !== 'scss' && file.kind !== 'source';
    }
    if (left) return;
    if (!error) return showFile(view);
    noted.show(view);
    about.textContent = '';
    offer(view);
    switches.hidden = seekBar.hidden = true;
    fill(h('div', { class: 'card sev-error', role: 'alert' }, error.message));
  }
  const swap = (open) => {
    all.hidden = open;
    viewer.hidden = !open;
  };
  // hit: the search result to show, or nothing.
  function openFile({ file, label, pair }, hit) {
    noted.show(null);
    const job = pair && finding();
    const view = (srcS.view = { file, label, got: null, at: 0, hit, follows: !!hit, seek: '', seen: null, spot: null, pair: pair && { ...pair, was: job.a.at, now: job.at }, changes: null });
    const done = load(view);
    fileSaid.textContent = '';
    showFile(view);
    swap(true);
    body.focus();
    return done;
  }
  function closeFile() {
    const had = viewer.contains(document.activeElement) || document.activeElement === document.body;
    srcS.view = null;
    stop();
    noted.stop();
    code.empty();
    clear(body);
    swap(false);
    const i = rows.findIndex((x) => x.key === srcS.at);
    if (had) mark(Math.max(0, i), true);
  }
  // The list was read again. The file is too when the page was loaded again, if it is still there.
  function follow(same) {
    const view = srcS.view;
    if (!view || (same && view.file.old)) return;
    const file = DFSources.every(srcS.scan).find((f) => f.id === view.file.id);
    if (file) {
      view.file = file;
      // The comparison was of the load before.
      if (!same && view.pair) {
        view.pair = null;
        if (view.changes) closeChanges(view);
        else offer(view);
      }
      return same || file.kind === 'source' || load(view);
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
      classSaid.textContent = '';
      checkLoad();
      // The list of the same address stays until the new one is there.
      if (!srcS.scan || srcS.scan.tab !== DF.state.tabId || srcS.scan.page !== DFSite.norm(DF.state.url)) {
        putAway();
        srcS.open.clear();
        srcS.found.clear();
        srcS.at = '';
        say('');
        if (srcS.view) closeFile();
        back = back || tree.contains(document.activeElement);
        count.textContent = '';
        clear(list).append(loading('Reading the page'));
        srcS.said = '';
        if (srcS.save && !srcS.save.last) stopSave(SAVE_AWAY);
        saves();
      } else if (finding() && isOld(finding())) draw();
      const of = srcS.scan && srcS.scan.of;
      try {
        const scan = await scanSources();
        // The maps stay with the address, also when the page was loaded again: the user asks for new ones.
        if (srcS.scan && srcS.scan.page === scan.page) Object.assign(scan, { maps: srcS.scan.maps, find: srcS.scan.find });
        else takeBack(scan);
        srcS.scan = scan;
        if (of !== scan.of) loadListed();
        kinds();
        if (!next) {
          draw();
          follow(of === srcS.scan.of);
        }
      } catch (e) {
        putAway();
        if (srcS.view) closeFile();
        count.textContent = '';
        if (!next) clear(list).append(h('div', { class: 'card sev-error', role: 'alert' }, e.message));
        saves();
      }
    } while (next && !left);
    busyNow = false;
  }

  const all = h(
    'div',
    null,
    h('div', { class: 'sev-info' }, 'The files this page is made of, as the page and the browser report them. Nothing is downloaded until you open or save a file, search in files, look for classes, look for source maps, or keep a load to compare with.'),
    form,
    loadBar,
    bar,
    saveTop,
    count,
    foundTop,
    at,
    list
  );
  v.append(all, viewer);
  onLeave(() => {
    left = true;
    srcS.wish = false;
    srcS.tell = srcS.tellSave = srcS.tellFind = srcS.tellLoad = () => {};
    stop();
    noted.stop();
  });
  onPage(read);
  srcS.tell = (step) => {
    const i = rows.findIndex((x) => x.type === 'ask');
    if (!srcS.scan) return;
    if (srcS.view && srcS.view.got && !srcS.view.changes) noted.show(srcS.view);
    if (step && i >= 0) $('.src-name', el(i)).textContent = DFSources.askLabel(srcS.scan);
    if (step) return finding() && mapsBar();
    kinds();
    if (!finding() || drawn !== finding()) return draw();
    // The results stay as they are: the user may be reading them.
    pickFiles();
    found();
    saves();
  };
  if (srcS.scan && srcS.scan.of === pageKey()) {
    kinds();
    draw();
    const view = srcS.view;
    if (view) {
      swap(true);
      // Leaving the tab ended the work on them.
      if (view.changes && !view.changes.said) openChanges(view);
      else showFile(view);
      if (!view.got && !view.changes) await load(view);
    }
  } else {
    kinds();
    await read();
  }
  if (srcS.wish) classes();
});

// The palette's ways into the tab. They open the list and put the keyboard there; the click stays with the user.
async function goInSources(find) {
  srcS.view = null;
  if (srcS.scan && srcS.scan.find) endFind(srcS.scan.find);
  if (srcS.scan) srcS.scan.find = null;
  show('sources');
  for (let i = 0; i < 100 && DF.state.tab === 'sources' && !$('#src-list .card.sev-error'); i++) {
    const el = find();
    if (el) return el.focus();
    await new Promise((r) => setTimeout(r, 100));
  }
}
registerCommand('sources-find', 'Sources: find a file of this page', () => goInSources(() => $('#src-filter')), '', 'script stylesheet css js image font code viewer search filter');
registerCommand('sources-maps', 'Sources: original files from source maps', () => {
  srcS.text = srcS.kind = '';
  return goInSources(() => {
    const row = $('#src-tree .src-maps');
    if (row && row.getAttribute('aria-expanded') === 'false') row.click();
    return $('#src-tree .src-ask') || row;
  });
}, '', 'typescript scss vue svelte jsx webpack sourcemap unminify');
registerCommand('sources-zip', 'Sources: save the files of this page as a ZIP', () => {
  srcS.set = false;
  return goInSources(() => $('#src-save-all:enabled'));
}, '', 'download folder code');
