/*
 * Site mirror: the rules for copying up to 50 pages of one site. Which links count as pages of the
 * site, what robots.txt allows, where each page goes in the ZIP, and the index page and README that
 * come with it. The fetching and the ZIP itself are in panel/mirror.js.
 *
 * Pure functions, no extension APIs, testable in Node.
 */
const DFMirror = (() => {
  const LIMITS = {
    pages: 50, // the most pages one mirror copies
    defaultPages: 20,
    pageBytes: 5 * 1024 * 1024,
    fileBytes: 25 * 1024 * 1024,
    totalBytes: 150 * 1024 * 1024,
    files: 1500,
    queue: 500, // links waiting to be visited; more are counted, not kept
    pageTimeout: 20000,
    totalTime: 15 * 60 * 1000,
    delay: 1000, // between two page requests
    maxDelay: 10000, // the longest Crawl-delay that is honoured
  };
  // Endings that name a page. Any other ending (.pdf, .png, .zip...) is a file, not a page.
  const PAGE_EXT = new Set(['html', 'htm', 'xhtml', 'shtml', 'php', 'asp', 'aspx', 'jsp', 'cfm']);

  function clampPages(n) {
    const v = Math.floor(Number(n));
    if (!Number.isFinite(v) || v < 1) return LIMITS.defaultPages;
    return Math.min(v, LIMITS.pages);
  }

  // The page the mirror starts from: an http or https address, without the #part.
  function startOf(url) {
    let u;
    try {
      u = new URL(url);
    } catch (_) {
      return { error: 'Open a web page first.' };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Only http and https pages can be mirrored.' };
    u.hash = '';
    return { url: u.href, origin: u.origin };
  }

  // A link from a page, as the address of another page of the same site, or null. Same site means
  // the same scheme, host and port. Files such as images or PDFs are not pages.
  function pageLink(raw, base, origin) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s || s.length > 2048 || s.startsWith('#') || /^(javascript|mailto|tel|data|blob|about):/i.test(s)) return null;
    let u;
    try {
      u = new URL(s, base);
    } catch (_) {
      return null;
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== origin) return null;
    u.hash = '';
    const m = u.pathname.match(/\.([a-z0-9]{1,6})$/i);
    if (m && !PAGE_EXT.has(m[1].toLowerCase())) return null;
    return u.href;
  }

  // A file a page uses (stylesheet, script, image...) on the same site, or null.
  function sameSiteFile(raw, base, origin) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s || s.length > 2048 || /^(javascript|mailto|tel|data|blob|about):/i.test(s)) return null;
    let u;
    try {
      u = new URL(s, base);
    } catch (_) {
      return null;
    }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== origin) return null;
    u.hash = '';
    return u.href;
  }

  // robots.txt: the rules of the group for DevForge, or of the "*" group when there is none.
  // Returns { allow: [...], disallow: [...], delay } with paths as written in the file.
  function robotsRules(text) {
    const groups = [];
    let cur = null;
    let lastWasAgent = false;
    const lines = String(text || '')
      .slice(0, 512 * 1024)
      .split(/\r\n|\r|\n/)
      .slice(0, 5000);
    for (const line of lines) {
      const clean = line.replace(/#.*$/, '').trim();
      const m = clean.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim();
      if (key === 'user-agent') {
        if (!lastWasAgent) {
          cur = { agents: [], allow: [], disallow: [], delay: null };
          groups.push(cur);
        }
        cur.agents.push(value.toLowerCase());
        lastWasAgent = true;
        continue;
      }
      lastWasAgent = false;
      if (!cur) continue;
      if (key === 'allow' && value) cur.allow.push(value.slice(0, 512));
      else if (key === 'disallow' && value) cur.disallow.push(value.slice(0, 512));
      else if (key === 'crawl-delay') {
        const d = Number(value);
        if (Number.isFinite(d) && d >= 0) cur.delay = d;
      }
    }
    const pick = (test) => groups.filter((g) => g.agents.some(test));
    let chosen = pick((a) => a.includes('devforge'));
    if (!chosen.length) chosen = pick((a) => a === '*');
    const out = { allow: [], disallow: [], delay: null };
    for (const g of chosen) {
      out.allow.push(...g.allow);
      out.disallow.push(...g.disallow);
      if (g.delay != null) out.delay = Math.max(out.delay || 0, g.delay);
    }
    return out;
  }

  // Does a robots.txt path pattern match the start of this path? "*" is any run of characters and a
  // final "$" ties the pattern to the end. Matched without regular expressions, so a pattern full of
  // stars cannot make the matcher crawl.
  function robotsMatch(pattern, path) {
    let p = pattern;
    const anchored = p.endsWith('$');
    if (anchored) p = p.slice(0, -1);
    let pi = 0;
    let si = 0;
    let star = -1;
    let mark = 0;
    while (si < path.length) {
      if (pi < p.length && p[pi] !== '*' && p[pi] === path[si]) {
        pi++;
        si++;
      } else if (pi < p.length && p[pi] === '*') {
        star = pi++;
        mark = si;
      } else if (pi === p.length && !anchored) {
        return true; // the pattern is a prefix of the path
      } else if (star >= 0) {
        pi = star + 1;
        si = ++mark;
      } else {
        return false;
      }
    }
    while (pi < p.length && p[pi] === '*') pi++;
    return pi === p.length;
  }

  // Whether robots.txt lets a crawler read this address. The longest matching rule wins; on a tie
  // Allow wins, as in RFC 9309.
  function robotsAllows(rules, url) {
    if (!rules) return true;
    let path;
    try {
      const u = new URL(url);
      path = u.pathname + u.search;
    } catch (_) {
      return false;
    }
    let best = -1;
    let allowed = true;
    for (const r of rules.disallow || [])
      if (robotsMatch(r, path) && r.length > best) {
        best = r.length;
        allowed = false;
      }
    for (const r of rules.allow || [])
      if (robotsMatch(r, path) && r.length >= best) {
        best = r.length;
        allowed = true;
      }
    return allowed;
  }

  // Milliseconds to wait between two page requests: one second, or longer when robots.txt asks.
  function delayFor(rules, base = LIMITS.delay) {
    const d = rules && rules.delay != null ? rules.delay * 1000 : 0;
    return Math.min(Math.max(base, d), Math.max(base, LIMITS.maxDelay));
  }

  // The address the ZIP path is made from. A page without a page ending gets ".html", so the copy
  // opens in a browser: /about becomes about.html, /docs/ stays docs/index.html.
  function pageFileUrl(url) {
    const u = new URL(url);
    const last = u.pathname.split('/').pop();
    if (last && !/\.(html?|xhtml)$/i.test(last)) u.pathname += '.html';
    return u.href;
  }

  // Browsers opening a copy from disk go by the file ending, not by what the server said. A
  // stylesheet saved as load.php is ignored there, so a file whose ending does not match its type
  // gets the right one: /w/load.php?modules=site (text/css) becomes load.php.css.
  const TYPE_EXT = [
    [/^text\/css$/, 'css', /\.css$/],
    [/^(text|application)\/(x-)?(javascript|ecmascript)$/, 'js', /\.(js|mjs|cjs)$/],
    // Source maps and web app manifests are JSON with an ending of their own; it is kept.
    [/^application\/json$/, 'json', /\.(json|map|webmanifest)$/],
    [/^image\/svg\+xml$/, 'svg', /\.svgz?$/],
    [/^image\/png$/, 'png', /\.(png|apng)$/],
    [/^image\/jpeg$/, 'jpg', /\.(jpe?g|jfif|pjpeg|pjp)$/],
    [/^image\/gif$/, 'gif', /\.gif$/],
    [/^image\/webp$/, 'webp', /\.webp$/],
    [/^image\/avif$/, 'avif', /\.avif$/],
    [/^image\/(x-icon|vnd\.microsoft\.icon)$/, 'ico', /\.ico$/],
    [/^font\/woff2$/, 'woff2', /\.woff2$/],
    [/^(font\/woff|application\/font-woff)$/, 'woff', /\.woff$/],
  ];
  function fileUrlFor(url, type) {
    const mime = String(type || '').split(';')[0].trim().toLowerCase();
    const hit = TYPE_EXT.find(([re]) => re.test(mime));
    if (!hit) return url;
    const u = new URL(url);
    const last = u.pathname.split('/').pop();
    if (hit[2].test(last.toLowerCase())) return url;
    u.pathname += last ? '.' + hit[1] : 'index.' + hit[1];
    return u.href;
  }

  // A page opened from disk may not load a mask image or a web font from another file: Chrome
  // treats each file as its own origin and refuses both. So small SVG images and fonts that a
  // stylesheet names are written into the stylesheet as data: addresses instead.
  const INLINE = [
    [/^image\/svg\+xml$/, 64 * 1024],
    [/^(font\/(woff2?|ttf|otf|sfnt)|application\/(font-woff2?|x-font-ttf|x-font-otf|vnd\.ms-opentype))$/, 512 * 1024],
  ];
  function inlineType(type, bytes) {
    const mime = String(type || '').split(';')[0].trim().toLowerCase();
    const hit = INLINE.find(([re]) => re.test(mime));
    return hit && bytes <= hit[1] ? mime : null;
  }
  function dataUrl(mime, bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return 'data:' + mime + ';base64,' + btoa(bin);
  }
  // lookup(absoluteUrl) gives the data: address for a file, or nothing to leave the reference alone.
  function inlineCss(text, base, lookup) {
    const S = typeof DFSite !== 'undefined' ? DFSite : require('./site.js');
    let out = '';
    let at = 0;
    for (const tok of S.cssUrlTokens(text)) {
      if (!tok.value || /^(data:|blob:|#)/i.test(tok.value)) continue;
      let abs;
      try {
        abs = new URL(tok.value, base);
      } catch (_) {
        continue;
      }
      abs.hash = '';
      const data = lookup(abs.href);
      if (!data) continue;
      out += text.slice(at, tok.start) + 'url("' + data + '")';
      at = tok.end;
    }
    return out + text.slice(at);
  }

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const hrefOf = (path) => path.split('/').map(encodeURIComponent).join('/');

  // index.html at the top of the ZIP: a plain list of the copied pages, linking to each copy.
  function indexHtml(start, pages) {
    const items = pages.map((p) => '      <li><a href="' + esc(hrefOf(p.path)) + '">' + esc(p.title || p.url) + '</a> <small>' + esc(p.url) + '</small></li>').join('\n');
    return [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="utf-8">',
      '    <title>Copy of ' + esc(start) + '</title>',
      '  </head>',
      '  <body>',
      '    <h1>Copy of ' + esc(start) + '</h1>',
      '    <p>' + pages.length + (pages.length === 1 ? ' page' : ' pages') + ' in this copy.</p>',
      '    <ul>',
      items,
      '    </ul>',
      '  </body>',
      '</html>',
      '',
    ].join('\n');
  }

  return { LIMITS, clampPages, startOf, pageLink, sameSiteFile, robotsRules, robotsMatch, robotsAllows, delayFor, pageFileUrl, fileUrlFor, inlineType, inlineCss, dataUrl, indexHtml };
})();
if (typeof module !== 'undefined') module.exports = DFMirror;
