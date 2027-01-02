// The file list of the Sources tab: what the page agent and the browser's load records found, as one
// list with a type, a size and a status per file. Pure, so a Node test can check it.
const DFSources = (() => {
  const Site = typeof DFSite !== 'undefined' ? DFSite : require('./site.js');
  const TYPES = {
    page: 'Document',
    frame: 'Frame',
    html: 'Document',
    js: 'Script',
    css: 'Stylesheet',
    json: 'JSON',
    image: 'Image',
    font: 'Font',
    media: 'Media',
    wasm: 'WebAssembly',
    manifest: 'Manifest',
    sw: 'Service worker',
    map: 'Source map',
    source: 'Original source',
    data: 'Data',
    other: 'Other',
    failed: 'Error response',
  };
  const LATE = { script: 'js', stylesheet: 'css', image: 'image', media: 'media', data: 'api' };
  // A script can fetch() its own code, fonts or pictures. Those are files of the page; the rest of
  // what it fetches is data, which the Network tab shows.
  const FETCHED = ['js', 'css', 'wasm', 'font', 'image', 'media', 'map'];
  // siteResources stops at 5,000 addresses and 500 inline scripts. A browser keeps 250 load records
  // unless the page asks for more, so exactly 250 means that more were probably dropped.
  const MAX = { files: 5000, inline: 500, records: 250, frames: 100 };

  // A direction mark in a name could show another ending than the real one.
  // eslint-disable-next-line no-control-regex
  const UNSEEN = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  const readable = (s) => {
    let t = s;
    try {
      t = decodeURIComponent(s);
    } catch (_) {
      /* not valid UTF-8: shown as it is */
    }
    return t.replace(UNSEEN, '\ufffd');
  };
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  function nameOf(url) {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    const last = segs.length ? readable(segs[segs.length - 1]) + (u.pathname.endsWith('/') ? '/' : '') : '(index)';
    return cut(last + readable(u.search), 80);
  }
  const web = (url) => {
    const n = typeof url === 'string' ? Site.norm(url) : null;
    return n && /^https?:/i.test(n) ? n : null;
  };
  const list = (x) => (Array.isArray(x) ? x.filter((e) => e && typeof e === 'object') : []);
  const count = (n) => (Number.isFinite(n) && n > 0 ? n : null);

  function build(raw) {
    const page = web(raw.page);
    const seen = new Map();
    const requests = new Set();
    const add = (address, kind) => {
      const url = web(address);
      if (!url) return;
      const old = seen.get(url);
      if (old) {
        if (old.kind === 'other' || (kind === 'sw' && old.kind !== 'page')) old.kind = kind;
        return;
      }
      const u = new URL(url);
      seen.set(url, { id: url, url, origin: u.origin, name: nameOf(url), path: readable(u.pathname + u.search), kind, size: null, status: null });
    };
    const addLoaded = (url, kind) => {
      if (kind !== 'api') return add(url, TYPES[kind] ? kind : 'other');
      const file = web(url) && Site.kindFromUrl(url);
      if (FETCHED.includes(file)) add(url, file);
      else if (web(url)) requests.add(web(url));
    };
    if (page) add(page, 'page');
    for (const r of list(raw.resources)) {
      const via = Array.isArray(r.via) ? r.via : [];
      if (via.some((v) => /^link\[.*\bmanifest\b/.test(v))) add(r.url, 'manifest');
      else if (via.some((v) => /^(i?frame\[|perf:i?frame$)/.test(v))) add(r.url, 'frame');
      else addLoaded(r.url, r.kind);
    }
    // A load record calls all that a <link> or CSS asked for a stylesheet: preloaded data, pictures, fonts. Only an
    // element that was seen (via) is sure to be one.
    const lateKind = (r) => (r.kind === 'stylesheet' && !r.via ? Site.kindFromUrl(r.url) : LATE[r.kind]);
    for (const r of list(raw.late)) addLoaded(r.url, lateKind(r));
    for (const u of Array.isArray(raw.workers) ? raw.workers : []) add(u, 'sw');

    const nav = raw.nav || {};
    for (const t of [{ url: page, size: nav.size, status: nav.status }, ...list(raw.timing)]) {
      const f = seen.get(web(t.url));
      if (!f) continue;
      // 0 says nothing: other sites hide both, and a file the server says has not changed (304) has size 0
      // as well as an empty one.
      if (count(t.size)) f.size = t.size;
      if (count(t.status)) f.status = t.status;
    }
    // What came is the server's error page, whatever the address ends in. The page and a frame do show it.
    for (const f of seen.values()) if (f.status >= 400 && f.kind !== 'page' && f.kind !== 'frame') f.kind = 'failed';

    const files = [...seen.values()];
    const bytes = (s) => new TextEncoder().encode(s).length;
    // The page's own inline code comes with its text, the code of a frame with its size only.
    const inline = (what, kind, i, from, code) => {
      const text = String(code || '');
      const size = from.truncated ? null : Number.isFinite(from.size) ? from.size : bytes(text);
      files.push({ id: 'inline:' + (kind === 'css' ? 'style' : 'script') + ':' + i, inline: true, name: what, path: what, origin: '', url: '', kind, text, truncated: !!from.truncated, size, status: null });
    };
    list(raw.inlineScripts).forEach((s, i) => {
      const type = String(s.type || 'classic').trim().toLowerCase();
      const plain = type === 'classic' || /^(text|application)\/(x-)?(java|ecma)script$/.test(type);
      const kind = plain || type === 'module' ? 'js' : /json|^importmap$|^speculationrules$/.test(type) ? 'json' : 'other';
      inline('Inline script ' + (i + 1) + (plain ? '' : ' (' + cut(readable(type), 40) + ')'), kind, i, s, s.code);
    });
    list(raw.inlineStyles).forEach((s, i) => inline('Inline style ' + (i + 1), 'css', i, s, s.css));
    return {
      page,
      files,
      requests: requests.size,
      limits: {
        files: list(raw.resources).length >= MAX.files,
        records: list(raw.timing).length === MAX.records,
        inline: list(raw.inlineScripts).length >= MAX.inline,
      },
    };
  }

  // Every word has to be in the address or the name.
  function filter(files, text, kind) {
    const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
    return files.filter((f) => {
      if (kind && f.kind !== kind) return false;
      const hay = (f.url + ' ' + f.path + ' ' + f.name).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  // What the load records say about the address of a file: its type is not always in its name.
  const BY = { script: 'js', img: 'image', fetch: 'api', xmlhttprequest: 'api', beacon: 'api' };
  const fromRecord = (t) => (/^i?frame$/.test(t.by) ? { url: t.url, via: ['perf:iframe'] } : { url: t.url, kind: BY[t.by] || (web(t.url) && Site.kindFromUrl(t.url)) });

  // The page and the frames in it, as one list. A frame says where it is by path: [1, 0] is the first
  // frame in the second frame of the page. -1 is one in a shadow root, which its parent does not list. kids
  // is how many frames it lists, so one that did not answer is counted. Its document moves from the page
  // around it to the frame itself.
  function join(raw, answers) {
    const top = build(raw);
    const key = (path) => 'f' + path.join('.');
    const known = list(answers).map((a) => ({ ...a, path: Array.isArray(a.path) ? a.path : [-1] }));
    const charset = (a) => (a && typeof a.charset === 'string' ? a.charset : null);
    const frames = [{ key: 'f', id: 0, page: top.page, charset: charset(known.find((a) => !a.path.length)), files: top.files }];
    const unread = { access: 0, browser: 0, empty: 0 };
    const limits = { ...top.limits, frames: false };
    let requests = top.requests;
    const placed = new Set(['f']);
    const silent = new Set(); // frames that said only where they are
    let kids = 0;
    const order = (a, b) => {
      const at = (n) => (n < 0 ? 1e9 : n);
      for (let i = 0; i < a.path.length && i < b.path.length; i++) if (a.path[i] !== b.path[i]) return at(a.path[i]) - at(b.path[i]);
      return a.path.length - b.path.length;
    };
    for (const a of known.sort(order)) {
      kids += count(a.kids) || 0;
      if (!a.path.length) continue;
      const around = key(a.path.slice(0, -1));
      const own = !a.path.includes(-1) && !placed.has(key(a.path)) ? key(a.path) : 'f?' + frames.length;
      if (a.path[a.path.length - 1] >= 0 && !silent.has(around)) kids--;
      if (a.denied) {
        silent.add(key(a.path));
        unread.access++;
        continue;
      }
      if (frames.length > MAX.frames) {
        limits.frames = true;
        continue;
      }
      const got = build({ page: a.url, nav: a.nav, timing: a.timing, resources: [...list(a.refs), ...list(a.timing).map(fromRecord)], inlineScripts: a.inlineScripts, inlineStyles: a.inlineStyles });
      if (!got.files.length) {
        unread.empty++;
        continue;
      }
      placed.add(own);
      requests += got.requests;
      for (const k of ['files', 'records', 'inline']) limits[k] = limits[k] || got.limits[k];
      if (got.page) {
        got.files[0].kind = 'frame';
        for (const x of a.path.includes(-1) ? frames : frames.filter((f) => f.key === around)) x.files = x.files.filter((f, i) => f.kind !== 'frame' || f.url !== got.page || (i === 0 && f.url === x.page));
      }
      for (const f of got.files) f.id = own + ' ' + f.id;
      frames.push({ key: own, id: a.id, page: got.page, charset: charset(a), files: got.files });
    }
    unread.browser = Math.max(0, kids);
    for (const f of frames) for (const x of f.files) x.frame = f.key;
    return { page: top.page, frames: frames.map((f) => ({ key: f.key, id: f.id, page: f.page, charset: f.charset })), files: frames.flatMap((f) => f.files), requests, limits, unread };
  }

  // The files that can name a source map, each address once. An inline script of a frame comes without its text.
  function lookIn(all) {
    const seen = new Set();
    return all.files.filter((f) => ['js', 'css', 'sw'].includes(f.kind) && (f.inline || (!seen.has(f.url) && seen.add(f.url))));
  }
  const originals = (all) => (all.maps ? all.maps.list.flatMap((m) => m.files) : []);
  const every = (all) => all.files.concat(originals(all));

  // The group for the original files. all.maps is what panel/sources.js keeps: { of, busy, done, all, list },
  // with list: [{ id, name, title, state: 'read' | 'waiting' | 'busy' | 'failed', why, files }].
  function askLabel(all) {
    const { maps } = all;
    const n = lookIn(all).length;
    if (!maps) return 'Look in ' + n + (n === 1 ? ' script or stylesheet' : ' scripts and stylesheets');
    if (maps.busy) return 'Reading ' + maps.done + ' of ' + maps.all + '. Click to stop.';
    return 'Look again' + (maps.of === all.of ? '' : ' (the page was reloaded)');
  }
  // files: what a filter found, or null.
  function mapsNode(all, files) {
    const { maps } = all;
    const node = { key: 'f maps', type: 'maps', label: 'Original sources (maps)', open: false };
    const found = files && new Set(files);
    const list = (maps ? maps.list : []).map((m) => (found ? { ...m, files: m.files.filter((f) => found.has(f)) } : m)).filter((m) => !found || m.files.length);
    const kids = list.map((m) => {
      const key = 'f maps ' + m.id;
      const own = { key, type: 'map', label: m.name, title: m.why ? m.why + ': ' + m.title : m.title, map: m };
      return m.files.length ? { ...own, count: m.files.length, open: list.length === 1, kids: folders(key, m.files) } : own;
    });
    if (found) return kids.length ? { ...node, count: found.size, kids } : null;
    if (!maps && !lookIn(all).length) return node;
    kids.unshift({ key: 'f maps ask', type: 'ask', label: askLabel(all), title: 'Reads these files again to see which ones name a source map' });
    return { ...node, count: maps ? originals(all).length : null, kids };
  }

  const names = new Intl.Collator('en', { numeric: true });
  const host = (o) => o.replace(/^https?:\/\//, '');

  // The list as a tree: frame, site, folders, files. A row that holds others has kids; open is how it
  // starts: open on the way to the document of the page, closed elsewhere.
  function tree(all, files = all.files) {
    const by = new Map(all.frames.map((f) => [f.key, []]));
    for (const f of files) if (f.kind !== 'source') by.get(f.frame).push(f);
    const home = all.page && new URL(all.page).origin;
    const nodes = [];
    all.frames.forEach((f, i) => {
      const own = by.get(f.key);
      const some = files !== all.files;
      const maps = i ? null : mapsNode(all, some ? files.filter((x) => x.kind === 'source') : null);
      if (!own.length && !maps) return;
      const away = f.page && new URL(f.page).origin !== home ? ' (' + host(new URL(f.page).origin) + ')' : '';
      const label = !i ? 'This page' : f.page ? 'Frame: ' + nameOf(f.page.split('?')[0]) + away : 'Frame without an address';
      const kids = sites(f, own);
      if (maps) kids.push(maps);
      nodes.push({ key: f.key, type: 'frame', label, title: f.page || null, count: own.length + (some && maps ? maps.count : 0), open: !i, kids });
    });
    return nodes;
  }

  // Of one frame: its own site first, then by host, inline code last.
  function sites(frame, files) {
    const by = new Map();
    for (const f of files) {
      if (!by.has(f.origin)) by.set(f.origin, []);
      by.get(f.origin).push(f);
    }
    const home = frame.page && new URL(frame.page).origin;
    const secure = new Set([...by.keys()].filter((o) => o.startsWith('https:')).map(host));
    // http and https of one host are two origins, so the plain one says which it is.
    const label = (o) => (!o ? 'Inline' : o.startsWith('http:') && secure.has(host(o)) ? o : host(o));
    const rank = (o) => (!o ? 2 : o === home ? 0 : 1);
    return [...by]
      .map(([origin, own]) => {
        const key = frame.key + ' ' + (origin || 'inline');
        const kids = origin ? folders(key, own, frame.page) : own.map((f) => leaf(key, f, f.name));
        return { key, type: origin ? 'site' : 'inline', label: label(origin), title: origin || null, count: own.length, open: origin === home, kids, rank: rank(origin) };
      })
      .sort((a, b) => a.rank - b.rank || names.compare(a.label, b.label));
  }
  const leaf = (key, file, label) => ({ key: key + ' ' + file.id, type: 'file', label, title: (file.dirs ? file.path : file.url) || null, file });

  // page: the address of the document in them. Original files have folders by name only, so no address.
  function folders(key, files, page) {
    const site = files[0].dirs ? '' : key.split(' ')[1];
    const root = { dirs: new Map(), files: [] };
    for (const f of files) {
      const segs = f.dirs || new URL(f.url).pathname.split('/').slice(1, -1);
      let at = root;
      for (const s of segs) {
        if (!at.dirs.has(s)) at.dirs.set(s, { dirs: new Map(), files: [] });
        at = at.dirs.get(s);
      }
      at.files.push(f);
    }
    const name = (f) => {
      if (f.dirs) return f.name;
      const u = new URL(f.url);
      return u.pathname.endsWith('/') ? cut('(index)' + readable(u.search), 80) : f.name;
    };
    const shown = site ? readable : (seg) => cut(seg, 80);
    const list = (dir, path) => {
      const inside = [...dir.dirs].map(([seg, d]) => {
        let label = shown(seg) + '/';
        let own = path + seg + '/';
        // A folder that holds one folder and nothing else shares its row.
        while (!d.files.length && d.dirs.size === 1) {
          const [[next, deeper]] = d.dirs;
          label += shown(next) + '/';
          own += next + '/';
          d = deeper;
        }
        const kids = list(d, own);
        return { key: key + own, type: 'folder', label, title: site ? site + own : own.slice(1), depth: own.split('/').filter(Boolean).length, count: kids.reduce((n, k) => n + (k.kids ? k.count : 1), 0), open: !!page && page.startsWith(site + own), kids };
      });
      const own = dir.files.map((f) => leaf(key, f, name(f)));
      const first = (n) => n.file.url === page;
      return [...inside.sort((a, b) => names.compare(a.label, b.label)), ...own.sort((a, b) => first(b) - first(a) || names.compare(a.label, b.label))];
    };
    return list(root, '/');
  }

  // The rows to draw, from the top down: what is in a closed row is left out, and of a long list the first
  // max(key) with one row for the rest. pos and set are the place among its siblings, for a screen reader.
  function rows(nodes, isOpen, max = () => Infinity) {
    const out = [];
    const walk = (own, level, parent) => {
      const top = max(parent);
      own.slice(0, top).forEach((n, i) => {
        const open = n.kids ? isOpen(n) : null;
        out.push({ ...n, level, parent, open, pos: i + 1, set: own.length });
        if (open) walk(n.kids, level + 1, n.key);
      });
      if (own.length > top) out.push({ key: parent + ' more', type: 'more', more: true, rest: own.length - top, label: '', level, parent, open: null, pos: top + 1, set: own.length });
    };
    walk(nodes, 1, '');
    return out;
  }

  return { TYPES, build, join, lookIn, askLabel, every, filter, tree, rows, nameOf };
})();
if (typeof module !== 'undefined') module.exports = DFSources;
