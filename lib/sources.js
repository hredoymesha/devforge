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
  const MAX = { files: 5000, inline: 500, records: 250 };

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
      else if (via.some((v) => /^i?frame\[/.test(v))) add(r.url, 'frame');
      else addLoaded(r.url, r.kind);
    }
    for (const r of list(raw.late)) addLoaded(r.url, LATE[r.kind]);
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
    const inline = (what, kind, i, text, truncated) =>
      files.push({ id: 'inline:' + (kind === 'css' ? 'style' : 'script') + ':' + i, inline: true, name: what, path: what, origin: '', url: '', kind, text, truncated: !!truncated, size: truncated ? null : bytes(text), status: null });
    list(raw.inlineScripts).forEach((s, i) => {
      const type = String(s.type || 'classic').trim().toLowerCase();
      const plain = type === 'classic' || /^(text|application)\/(x-)?(java|ecma)script$/.test(type);
      const kind = plain || type === 'module' ? 'js' : /json|^importmap$|^speculationrules$/.test(type) ? 'json' : 'other';
      inline('Inline script ' + (i + 1) + (plain ? '' : ' (' + cut(readable(type), 40) + ')'), kind, i, String(s.code || ''), s.truncated);
    });
    list(raw.inlineStyles).forEach((s, i) => inline('Inline style ' + (i + 1), 'css', i, String(s.css || '')));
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

  // By origin: the page's own first, then by host, inline code last.
  const order = new Intl.Collator('en', { numeric: true });
  function groups(files) {
    const by = new Map();
    for (const f of files) {
      if (!by.has(f.origin)) by.set(f.origin, []);
      by.get(f.origin).push(f);
    }
    const home = (files.find((f) => f.kind === 'page') || {}).origin;
    const host = (o) => o.replace(/^https?:\/\//, '');
    const hosts = new Set([...by.keys()].filter((o) => o.startsWith('https:')).map(host));
    // http and https of one host are two origins, so the plain one says which it is.
    const label = (o) => (!o ? 'Inline' : o.startsWith('http:') && hosts.has(host(o)) ? o : host(o));
    const rank = (o) => (!o ? 2 : o === home ? 0 : 1);
    return [...by]
      .map(([origin, own]) => ({ origin, label: label(origin), files: origin ? own.sort((a, b) => (b.kind === 'page') - (a.kind === 'page') || order.compare(a.path, b.path)) : own }))
      .sort((a, b) => rank(a.origin) - rank(b.origin) || order.compare(a.label, b.label));
  }

  return { TYPES, build, filter, groups, nameOf };
})();
if (typeof module !== 'undefined') module.exports = DFSources;
