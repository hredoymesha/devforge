// Helpers for the site download: safe paths, URL rewriting, source-map extraction.
// Pure functions, except rewriteHtml which needs DOMParser.
const DFSite = (() => {
  // Bidirectional overrides are replaced too: "photo<RLO>gpj.exe" would be drawn as "photoexe.jpg".
  // eslint-disable-next-line no-control-regex
  const RESERVED = /[<>:"|?*\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;
  const WIN_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
  const hash = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36).padStart(6, '0').slice(0, 6);
  };
  const dec = (s) => {
    try {
      return decodeURIComponent(s);
    } catch (_) {
      return s;
    }
  };
  function safeSeg(raw) {
    let s = dec(raw)
      .replace(/\//g, '_')
      .replace(RESERVED, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');
    if (!s || /^\.+$/.test(s)) s = '_';
    if (WIN_NAMES.test(s)) s = '_' + s;
    if (s.length > 100) {
      const i = s.lastIndexOf('.');
      const ext = i > 0 && s.length - i <= 10 ? s.slice(i) : '';
      s = s.slice(0, 80) + '~' + hash(s) + ext;
    }
    return s;
  }
  // Turns an untrusted path (e.g. from a source map) into a relative path with no '..',
  // no leading slash and no drive letter.
  function sanitizePath(p) {
    p = String(p == null ? '' : p)
      .replace(/^[a-z][a-z0-9+.-]*:\/*/i, '')
      .replace(/\\/g, '/')
      .replace(/\?.*$/, '');
    const segs = [];
    for (const part of p.split('/')) {
      if (!part || part === '.' || part === '..') continue;
      segs.push(safeSeg(part));
    }
    return segs.join('/') || '_unnamed';
  }
  // A free path for a file. `used` maps lowercase path -> id, and has every folder of those paths with a "/"
  // at its end. id says whether a path that is taken is its own.
  function placeIn(folder, file, used, id) {
    // "/a" can be a file and "/a/b" too. The folder then gets another name.
    let base = '';
    for (const seg of folder.split('/')) {
      let own = base + seg;
      for (let n = 2; used.has(own.toLowerCase()); n++) own = base + seg + '~' + n;
      base = own + '/';
    }
    base = base.slice(0, -1);
    let path = base + '/' + file,
      n = 1;
    const taken = (lp) => (used.has(lp) && used.get(lp) !== id) || used.has(lp + '/');
    while (taken(path.toLowerCase())) {
      n++;
      const i = file.lastIndexOf('.');
      path = base + '/' + (i > 0 ? file.slice(0, i) + '~' + n + file.slice(i) : file + '~' + n);
      if (n > 50) {
        path = base + '/' + hash(id) + '_' + file;
        break;
      }
    }
    const lp = path.toLowerCase();
    used.set(lp, id);
    for (let i = lp.lastIndexOf('/'); i > 0 && !used.has(lp.slice(0, i + 1)); i = lp.lastIndexOf('/', i - 1)) used.set(lp.slice(0, i + 1), true);
    return path;
  }
  // "app.js" with the query "?v=2" is "app~1a2b3c.js", so two versions of a file do not get one name.
  function withQuery(file, query) {
    if (!query) return file;
    const i = file.lastIndexOf('.');
    const tag = '~' + hash(query);
    return i > 0 ? file.slice(0, i) + tag + file.slice(i) : file + tag;
  }
  // Unique, safe path inside the ZIP for a URL.
  function urlToPath(url, used, prefix = 'site') {
    const u = new URL(url);
    const host = safeSeg(u.host.replace(/:/g, '_'));
    const segs = u.pathname.split('/').filter((x) => x !== '');
    const file = u.pathname.endsWith('/') || segs.length === 0 ? 'index.html' : segs.pop();
    const dirs = segs.filter((x) => x !== '.' && x !== '..').map(safeSeg);
    return placeIn([prefix, host, ...dirs].filter(Boolean).join('/'), withQuery(safeSeg(file), u.search), used, url);
  }
  function relPath(from, to) {
    const f = from.split('/');
    f.pop();
    const t = to.split('/');
    let i = 0;
    while (i < f.length && i < t.length - 1 && f[i] === t[i]) i++;
    return [...f.slice(i).map(() => '..'), ...t.slice(i)].join('/') || t[t.length - 1];
  }
  const norm = (u) => {
    try {
      const x = new URL(u);
      x.hash = '';
      return x.href;
    } catch (_) {
      return null;
    }
  };
  function mapped(raw, base, fromPath, map) {
    if (!raw || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(raw)) return null;
    let abs;
    try {
      abs = new URL(raw, base);
    } catch (_) {
      return null;
    }
    const frag = abs.hash;
    const key = norm(abs.href);
    const to = key && map.get(key);
    return to
      ? relPath(fromPath, to)
          .split('/')
          .map((s) => (s === '..' ? s : encodeURIComponent(s)))
          .join('/') + frag
      : null;
  }
  // Every url(...) token in a CSS text, found in one pass. A regular expression backtracks badly on
  // text with many unclosed "url(" (8 KB of "url(" and spaces runs for over eight seconds), so a
  // hostile stylesheet could freeze the panel. Each token here reads at most about
  // 2,200 characters, so the cost stays linear in the size of the text.
  const CSS_SPACE = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
  function cssUrlTokens(text, max = 20000) {
    const src = String(text);
    const out = [];
    const re = /url\(/gi;
    let m;
    while (out.length < max && (m = re.exec(src))) {
      let j = m.index + 4;
      for (let k = 0; k < 64 && j < src.length && CSS_SPACE(src.charCodeAt(j)); k++) j++;
      const quote = src[j] === '"' || src[j] === "'" ? src[j] : '';
      if (quote) j++;
      const from = j;
      const limit = Math.min(src.length, j + 2048);
      while (j < limit && (quote ? src[j] !== quote && src[j] !== '\n' : src[j] !== ')' && src[j] !== '"' && src[j] !== "'")) j++;
      if (quote ? src[j] !== quote : false) continue;
      const value = src.slice(from, j);
      if (quote) j++;
      for (let k = 0; k < 64 && j < src.length && CSS_SPACE(src.charCodeAt(j)); k++) j++;
      if (src[j] !== ')' || !value.trim()) continue;
      out.push({ start: m.index, end: j + 1, value: value.trim() });
      re.lastIndex = j + 1;
    }
    return out;
  }
  // @import "file.css" and @import url("file.css"). Bounded for the same reason.
  const IMPORT = /@import\s{1,64}(url\(\s{0,64})?(['"])([^'"]{1,2048})\2/gi;
  function rewriteCss(text, base, fromPath, map) {
    text = text.replace(IMPORT, (m, u, q, v) => {
      const r = mapped(v, base, fromPath, map);
      return r ? m.replace(v, r) : m;
    });
    let out = '';
    let at = 0;
    for (const tok of cssUrlTokens(text)) {
      const r = mapped(tok.value, base, fromPath, map);
      if (!r) continue;
      out += text.slice(at, tok.start) + 'url("' + r + '")';
      at = tok.end;
    }
    return out + text.slice(at);
  }
  // The pictures of a srcset, read the way browsers read it: an address runs to the next space, so it
  // can hold commas (image CDNs write w_40,h_40), and a comma right after a size ("1x,b.png 2x") starts
  // the next picture.
  function srcsetList(v) {
    const s = String(v || '');
    const out = [];
    let i = 0;
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i])) i++;
      let j = i;
      while (j < s.length && !/\s/.test(s[j])) j++;
      let url = s.slice(i, j);
      let desc = '';
      if (url.endsWith(',')) url = url.replace(/,+$/, '');
      else {
        let depth = 0;
        let k = j;
        for (; k < s.length && (s[k] !== ',' || depth); k++) depth = s[k] === '(' ? depth + 1 : s[k] === ')' ? Math.max(0, depth - 1) : depth;
        desc = s.slice(j, k).trim();
        j = k;
      }
      if (url) out.push({ url, desc });
      i = j;
    }
    return out;
  }
  function mapSrcset(v, fn) {
    return srcsetList(v)
      .map((c) => (c.desc ? fn(c.url) + ' ' + c.desc : fn(c.url)))
      .join(', ');
  }
  function discoverCssUrls(text, base) {
    const out = new Set();
    for (const m of text.matchAll(IMPORT)) out.add(m[3]);
    for (const tok of cssUrlTokens(text)) out.add(tok.value);
    const res = [];
    for (const v of out) {
      if (!v || /^(data:|blob:|#)/i.test(v)) continue;
      try {
        const a = new URL(v, base);
        if (/^https?:$/.test(a.protocol)) {
          a.hash = '';
          res.push(a.href);
        }
      } catch (_) {
        /* an unparseable address is not listed */
      }
    }
    return res;
  }
  // The address in the last sourceMappingURL comment. The comment sits at the end of a file, so only the
  // last 2,000 characters count; an inline map (a data: address) can start far earlier but ends there too.
  // It stops at a space, a quote or the end of a CSS comment.
  const MAP_TAIL = 2000;
  function sourceMapUrlOf(jsOrCssText) {
    const text = String(jsOrCssText);
    const m = text.slice(-MAP_TAIL).match(/[#@]\s*sourceMappingURL=((?:[^\s*'"]|\*(?!\/))+)/g);
    if (m) return m[m.length - 1].replace(/^[#@]\s*sourceMappingURL=/, '');
    const at = text.lastIndexOf('sourceMappingURL=data:');
    if (at < 0 || !/[#@]\s*$/.test(text.slice(Math.max(0, at - 10), at))) return null;
    const from = at + 'sourceMappingURL='.length;
    const stop = /[\s'"]|\*\//g;
    stop.lastIndex = from;
    const hit = stop.exec(text);
    const end = hit ? hit.index : text.length;
    return text.length - end <= MAP_TAIL ? text.slice(from, end) : null;
  }
  // The JSON inside an inline map (a data: address), or null when it is not one or cannot be read.
  function inlineMapText(ref) {
    const m = /^data:([^,]*),/i.exec(String(ref == null ? '' : ref).slice(0, 200));
    if (!m) return null;
    const body = String(ref).slice(m[0].length);
    try {
      if (!/;\s*base64\s*$/i.test(m[1])) return decodeURIComponent(body);
      const bin = atob(decodeURIComponent(body));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) {
      return null;
    }
  }
  // Returns [{path, content}] for sources that embed their content, with cleaned-up unique paths.
  function mapSources(mapText, mapUrl, limits = {}) {
    const maxFiles = limits.maxFiles || 3000,
      maxBytes = limits.maxBytes || 60e6;
    let j;
    try {
      j = JSON.parse(mapText.replace(/^\)\]\}'/, ''));
    } catch (e) {
      return { files: [], error: 'invalid source map JSON' };
    }
    const maps = j.sections ? j.sections.map((s) => s.map).filter(Boolean) : [j];
    const files = [];
    const seen = new Set();
    let bytes = 0,
      skippedNoContent = 0;
    for (const m of maps) {
      const root = m.sourceRoot || '';
      (m.sources || []).forEach((src, i) => {
        const content = m.sourcesContent && m.sourcesContent[i];
        if (typeof content !== 'string') {
          skippedNoContent++;
          return;
        }
        if (files.length >= maxFiles || bytes + content.length > maxBytes) return;
        let p = sanitizePath((root ? root.replace(/\/?$/, '/') : '') + src);
        let q = p,
          n = 1;
        while (seen.has(q.toLowerCase())) {
          n++;
          const i2 = p.lastIndexOf('.');
          q = i2 > 0 ? p.slice(0, i2) + '~' + n + p.slice(i2) : p + '~' + n;
        }
        seen.add(q.toLowerCase());
        bytes += content.length;
        files.push({ path: q, content });
      });
    }
    return {
      files,
      skippedNoContent,
      total: maps.reduce((a, m) => a + (m.sources || []).length, 0),
    };
  }
  // opts.pageLinks: links to pages that are in the map point at their copies too (the site mirror).
  // opts.absolute: an address that is not in the map becomes the full live address, so it still works
  // when the copy is opened from disk.
  function rewriteHtml(html, base, fromPath, map, opts = {}) {
    // Handler attributes (onclick and the rest) are renamed while the page is parsed here, so the
    // browser does not report each one as a blocked inline script, and get their names back in the copy.
    // The prefix is new for every page and not in it, so taking it out changes nothing else.
    let mute = '';
    if (typeof DFBuildTree !== 'undefined') {
      do mute = 'df-muted-' + Math.random().toString(36).slice(2, 10) + '-';
      while (String(html).includes(mute));
      html = DFBuildTree.muteHandlers(html, mute);
    }
    const trusted = typeof DFTrusted !== 'undefined' ? DFTrusted.html(html) : html;
    const doc = new DOMParser().parseFromString(trusted, 'text/html');
    const A = ['src', 'href', 'poster', 'data', 'data-src'];
    doc.querySelectorAll('base').forEach((b) => b.remove());
    let rewritten = 0;
    const live = (v) => {
      if (!opts.absolute || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(v.trim())) return null;
      try {
        const u = new URL(v.trim(), base);
        return /^https?:$/.test(u.protocol) && u.href !== v ? u.href : null;
      } catch (_) {
        return null;
      }
    };
    doc.querySelectorAll('*').forEach((el) => {
      const tag = el.tagName.toLowerCase();
      for (const a of A) {
        const v = el.getAttribute(a);
        if (!v) continue;
        const link = (tag === 'a' || tag === 'area') && a === 'href';
        // Navigation links stay pointing at the live site, unless the page they open was copied too.
        if (link && !opts.pageLinks) {
          const abs = live(v);
          if (abs) el.setAttribute(a, abs);
          continue;
        }
        const r = mapped(v, base, fromPath, map);
        if (!r) {
          // A <script src> only takes a local path here (lib/trusted.js), so one that was not
          // copied keeps the address it had.
          const abs = tag === 'script' && a === 'src' ? null : live(v);
          if (abs) el.setAttribute(a, abs);
          continue;
        }
        // <script src> is a Trusted Types sink even in this inert document.
        el.setAttribute(a, tag === 'script' && a === 'src' && typeof DFTrusted !== 'undefined' ? DFTrusted.scriptUrl(r) : r);
        rewritten++;
        if (el.hasAttribute('integrity')) el.removeAttribute('integrity');
        if (el.hasAttribute('crossorigin')) el.removeAttribute('crossorigin');
      }
      for (const a of ['srcset', 'data-srcset']) {
        const v = el.getAttribute(a);
        if (v)
          el.setAttribute(
            a,
            mapSrcset(v, (u) => {
              const r = mapped(u, base, fromPath, map);
              if (r) rewritten++;
              return r || live(u) || u;
            })
          );
      }
      // opts.css, when given, changes the CSS in style attributes and <style> first (the mirror and
      // the snapshot write small images and fonts into it).
      const st = el.getAttribute('style');
      if (st && st.includes('url(')) el.setAttribute('style', rewriteCss(opts.css ? opts.css(st) : st, base, fromPath, map));
      // Only a style element that holds nothing but text. A <style> inside <math> is parsed as
      // markup, and assigning textContent would flatten the elements inside it.
      if (tag === 'style' && [...el.childNodes].every((n) => n.nodeType === 3)) el.textContent = rewriteCss(opts.css ? opts.css(el.textContent) : el.textContent, base, fromPath, map);
    });
    const out = '<!DOCTYPE html>\n' + doc.documentElement.outerHTML;
    return { html: mute ? out.split(mute).join('') : out, rewritten };
  }
  const EXT_KIND = {
    js: 'js',
    mjs: 'js',
    cjs: 'js',
    css: 'css',
    html: 'html',
    htm: 'html',
    xhtml: 'html',
    json: 'json',
    webmanifest: 'json',
    map: 'map',
    wasm: 'wasm',
    xml: 'data',
    txt: 'data',
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    webp: 'image',
    avif: 'image',
    svg: 'image',
    ico: 'image',
    bmp: 'image',
    woff: 'font',
    woff2: 'font',
    ttf: 'font',
    otf: 'font',
    eot: 'font',
    mp4: 'media',
    webm: 'media',
    mp3: 'media',
    ogg: 'media',
    wav: 'media',
    m4a: 'media',
    m3u8: 'media',
    mov: 'media',
  };
  function kindFromUrl(u) {
    try {
      const m = new URL(u).pathname.match(/\.([a-z0-9]{1,6})$/i);
      return (m && EXT_KIND[m[1].toLowerCase()]) || null;
    } catch (_) {
      return null;
    }
  }
  function baseDomain(host) {
    const p = host.split('.');
    if (p.length <= 2 || /^\d+(\.\d+){3}$/.test(host)) return host;
    const sl = p[p.length - 2];
    return (
      p[p.length - 1].length === 2 && ['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'].includes(sl)
        ? p.slice(-3)
        : p.slice(-2)
    ).join('.');
  }
  function isThirdParty(url, pageHost) {
    try {
      const h = new URL(url).hostname;
      return !(h === pageHost || baseDomain(h) === baseDomain(pageHost));
    } catch (_) {
      return true;
    }
  }
  return {
    kindFromUrl,
    baseDomain,
    isThirdParty,
    hash,
    safeSeg,
    sanitizePath,
    placeIn,
    withQuery,
    urlToPath,
    relPath,
    rewriteCss,
    rewriteHtml,
    discoverCssUrls,
    srcsetList,
    mapSrcset,
    cssUrlTokens,
    sourceMapUrlOf,
    inlineMapText,
    mapSources,
    norm,
  };
})();
if (typeof module !== 'undefined') module.exports = DFSite;
